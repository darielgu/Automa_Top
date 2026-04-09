import {
  chromium,
  type Browser,
  type BrowserContext,
  type BrowserTypeLaunchOptions,
  type Page
} from 'playwright-core';
import { app } from 'electron';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import type {
  AutomationPlatform,
  AutomationStatus,
  InitAutomationSessionInput,
  PortalSessionStatus
} from '../../../shared/types';
import { getSettings } from '../settingsService';

export interface AutomationConfig {
  headless: boolean;
  reuseSession: boolean;
  cdpEndpoint?: string;
  autoDetectCdp?: boolean;
  requireCdp?: boolean;
  allowEmbeddedFallback?: boolean;
  launchBrowserIfMissing?: boolean;
  launchUrl?: string;
}

const CONCURRENCY_CAPS: Record<AutomationPlatform | 'default', number> = {
  linkedin: 2,
  greenhouse: 3,
  ashby: 3,
  lever: 3,
  workday: 1,
  other: 2,
  default: 2
};

let browser: Browser | null = null;
let context: BrowserContext | null = null;
let running = false;
let sessionType: 'embedded' | 'cdp' | 'none' = 'none';
let sessionSource: 'embedded' | 'explicit_cdp' | 'auto_cdp' | undefined;
let cdpEndpointInUse: string | undefined;
let lastSessionAttachError: string | null = null;
const inFlight = new Map<string, number>();
const AUTO_CDP_ENDPOINTS = ['http://127.0.0.1:9222', 'http://localhost:9222'] as const;
const PORTAL_DOMAIN_RULES: Array<{
  platform: AutomationPlatform;
  requiresLogin: boolean;
  domainPatterns: string[];
  authCookieNames: string[];
}> = [
  {
    platform: 'linkedin',
    requiresLogin: true,
    domainPatterns: ['linkedin.com'],
    authCookieNames: ['li_at', 'JSESSIONID']
  },
  {
    platform: 'greenhouse',
    requiresLogin: false,
    domainPatterns: ['greenhouse.io'],
    authCookieNames: []
  },
  {
    platform: 'ashby',
    requiresLogin: false,
    domainPatterns: ['ashbyhq.com'],
    authCookieNames: []
  },
  {
    platform: 'lever',
    requiresLogin: false,
    domainPatterns: ['lever.co'],
    authCookieNames: []
  },
  {
    platform: 'workday',
    requiresLogin: true,
    domainPatterns: ['myworkdayjobs.com'],
    authCookieNames: ['JSESSIONID', 'PLAY_SESSION']
  },
  {
    platform: 'other',
    requiresLogin: false,
    domainPatterns: [],
    authCookieNames: []
  }
];

function launchOptions(config: AutomationConfig): BrowserTypeLaunchOptions {
  return {
    headless: config.headless,
    channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome',
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ['--disable-blink-features=AutomationControlled']
  };
}

function defaultSystemChromeUserDataDir(): string {
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome');
  }
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    return join(localAppData, 'Google', 'Chrome', 'User Data');
  }
  return join(homedir(), '.config', 'google-chrome');
}

async function launchChromeForCdp(input: {
  endpoint: string;
  profileMode: 'managed' | 'system';
  profileDirectory: string;
  launchUrl?: string;
}): Promise<void> {
  const url = new URL(input.endpoint);
  const port = Number.parseInt(url.port || '9222', 10);
  const commonArgs = [`--remote-debugging-port=${port}`, '--no-first-run', '--no-default-browser-check'];

  let userDataDir = '';
  if (input.profileMode === 'managed') {
    userDataDir = join(app.getPath('userData'), 'automation-chrome-profile');
    await mkdir(userDataDir, { recursive: true });
  } else {
    userDataDir = defaultSystemChromeUserDataDir();
  }

  const chromeArgs = [...commonArgs, `--user-data-dir=${userDataDir}`];
  if (input.profileMode === 'system' && input.profileDirectory.trim()) {
    chromeArgs.push(`--profile-directory=${input.profileDirectory.trim()}`);
  }
  if (input.launchUrl?.trim()) {
    chromeArgs.push(input.launchUrl.trim());
  }

  if (process.platform === 'darwin') {
    const args = ['-na', 'Google Chrome', '--args', ...chromeArgs];
    spawn('open', args, {
      detached: true,
      stdio: 'ignore'
    }).unref();
    return;
  }

  if (process.platform === 'win32') {
    spawn('cmd', ['/c', 'start', '', 'chrome', ...chromeArgs], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    }).unref();
    return;
  }

  spawn('google-chrome', chromeArgs, {
    detached: true,
    stdio: 'ignore'
  }).unref();
}

async function probeCdpEndpoint(endpoint: string): Promise<boolean> {
  const normalized = endpoint.replace(/\/$/, '');
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 1500);
  try {
    const response = await fetch(`${normalized}/json/version`, {
      method: 'GET',
      signal: controller.signal
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function waitForCdpEndpoint(endpoint: string, timeoutMs = 15_000): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await probeCdpEndpoint(endpoint)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

async function resolveAutoCdpEndpoint(config: AutomationConfig): Promise<string | undefined> {
  if (config.autoDetectCdp === false) {
    return undefined;
  }

  const settings = await getSettings();
  if (!settings.automationSession.autoAttachCdp) {
    return undefined;
  }

  const configuredPort = Math.max(1, settings.automationSession.chromeRemoteDebuggingPort || 9222);
  const configuredLoopback = `http://127.0.0.1:${configuredPort}`;
  const configuredLocalhost = `http://localhost:${configuredPort}`;
  const candidates = [
    settings.automationSession.defaultCdpEndpoint?.trim() || '',
    configuredLoopback,
    configuredLocalhost,
    ...AUTO_CDP_ENDPOINTS
  ]
    .filter(Boolean)
    .filter((value, index, all) => all.indexOf(value) === index);

  for (const endpoint of candidates) {
    if (await probeCdpEndpoint(endpoint)) {
      return endpoint;
    }
  }

  if (config.launchBrowserIfMissing && settings.automationSession.autoLaunchChromeForCdp) {
    const launchEndpoint = settings.automationSession.defaultCdpEndpoint?.trim() || configuredLoopback;
    await launchChromeForCdp({
      endpoint: launchEndpoint,
      profileMode: settings.automationSession.chromeProfileMode,
      profileDirectory: settings.automationSession.chromeProfileDirectory,
      launchUrl: config.launchUrl
    });
    if (await waitForCdpEndpoint(launchEndpoint)) {
      return launchEndpoint;
    }
  }

  return undefined;
}

async function closeCurrentSession(): Promise<void> {
  if (context) {
    await context.close();
  }
  context = null;

  if (browser) {
    await browser.close();
  }
  browser = null;
  sessionType = 'none';
  sessionSource = undefined;
  cdpEndpointInUse = undefined;
}

async function acquireSlot(platform: AutomationPlatform): Promise<void> {
  const key = platform;
  const cap = CONCURRENCY_CAPS[key] ?? CONCURRENCY_CAPS.default;

  while ((inFlight.get(key) ?? 0) >= cap) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  inFlight.set(key, (inFlight.get(key) ?? 0) + 1);
}

function releaseSlot(platform: AutomationPlatform): void {
  const key = platform;
  const next = (inFlight.get(key) ?? 1) - 1;
  if (next <= 0) {
    inFlight.delete(key);
    return;
  }
  inFlight.set(key, next);
}

export async function launchBrowser(config: AutomationConfig): Promise<void> {
  const explicitCdpEndpoint = config.cdpEndpoint?.trim() || undefined;
  const settings = await getSettings();
  const allowEmbeddedFallback =
    config.allowEmbeddedFallback ?? settings.automationSession.fallbackToEmbeddedForNonLinkedIn;
  const requireCdp = config.requireCdp ?? false;

  if (browser && context) {
    const alreadyUsingRequestedCdp =
      explicitCdpEndpoint && sessionType === 'cdp' && cdpEndpointInUse === explicitCdpEndpoint;
    const satisfiesRequireCdp = !requireCdp || sessionType === 'cdp';
    const canReuseExisting = alreadyUsingRequestedCdp || (!explicitCdpEndpoint && satisfiesRequireCdp);
    if (canReuseExisting) {
      return;
    }
    await closeCurrentSession();
  }

  try {
    let resolvedCdpEndpoint = explicitCdpEndpoint;
    let resolvedSessionSource: 'explicit_cdp' | 'auto_cdp' | undefined;

    if (resolvedCdpEndpoint) {
      resolvedSessionSource = 'explicit_cdp';
    } else {
      const autoDetected = await resolveAutoCdpEndpoint(config);
      if (autoDetected) {
        resolvedCdpEndpoint = autoDetected;
        resolvedSessionSource = 'auto_cdp';
      }
    }

    if (resolvedCdpEndpoint) {
      browser = await chromium.connectOverCDP(resolvedCdpEndpoint);
      const contexts = browser.contexts();
      context = contexts[0] ?? (await browser.newContext({ viewport: { width: 1440, height: 960 } }));
      sessionType = 'cdp';
      sessionSource = resolvedSessionSource;
      cdpEndpointInUse = resolvedCdpEndpoint;
      lastSessionAttachError = null;
      return;
    }

    if (requireCdp && !allowEmbeddedFallback) {
      throw new Error('Reusable CDP browser session is required but no CDP endpoint is available.');
    }

    if (requireCdp) {
      throw new Error('Reusable CDP browser session is required for this operation.');
    }

    browser = await chromium.launch(launchOptions(config));
    context = await browser.newContext({
      viewport: { width: 1440, height: 960 }
    });
    sessionType = 'embedded';
    sessionSource = 'embedded';
    cdpEndpointInUse = undefined;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to launch browser';
    lastSessionAttachError = message;
    if (requireCdp || !allowEmbeddedFallback) {
      throw new Error(message);
    }

    try {
      browser = await chromium.launch(launchOptions(config));
      context = await browser.newContext({
        viewport: { width: 1440, height: 960 }
      });
      sessionType = 'embedded';
      sessionSource = 'embedded';
      cdpEndpointInUse = undefined;
    } catch (embeddedError) {
      const embeddedMessage =
        embeddedError instanceof Error ? embeddedError.message : 'Unable to launch embedded browser';
      throw new Error(
        `${embeddedMessage}. Set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH or install Chrome and use PLAYWRIGHT_CHANNEL=chrome.`
      );
    }
  }
}

export async function initAutomationSession(
  input: InitAutomationSessionInput = {}
): Promise<AutomationStatus> {
  await launchBrowser({
    headless: input.headless ?? false,
    reuseSession: true,
    cdpEndpoint: input.cdpEndpoint,
    autoDetectCdp: input.autoDetectCdp,
    requireCdp: input.requireCdp,
    allowEmbeddedFallback: !input.requireCdp,
    launchBrowserIfMissing: input.launchBrowserIfMissing,
    launchUrl: input.launchUrl
  });
  return getAutomationStatus();
}

export async function closeBrowser(): Promise<void> {
  await closeCurrentSession();
  lastSessionAttachError = null;
  inFlight.clear();
}

export async function withPage<T>(
  platform: AutomationPlatform,
  fn: (page: Page) => Promise<T>
): Promise<T> {
  if (!context) {
    throw new Error('Browser context is not initialized.');
  }

  await acquireSlot(platform);
  const page = await context.newPage();
  try {
    return await fn(page);
  } finally {
    await page.close();
    releaseSlot(platform);
  }
}

export function setRunning(value: boolean): void {
  running = value;
}

export function getAutomationStatus(): AutomationStatus {
  const browserMaybe = browser as unknown as { isConnected?: () => boolean } | null;
  const browserConnected = browserMaybe
    ? typeof browserMaybe.isConnected === 'function'
      ? browserMaybe.isConnected()
      : true
    : false;
  if (browser && !browserConnected) {
    browser = null;
    context = null;
    sessionType = 'none';
    sessionSource = undefined;
    cdpEndpointInUse = undefined;
  }

  const initialized = Boolean(browser && context && browserConnected);
  return {
    running,
    mode: 'review',
    message: initialized
      ? 'Browser initialized; ready for simulation.'
      : 'Browser idle; launch occurs when simulation starts.',
    sessionType,
    sessionSource,
    cdpEndpoint: cdpEndpointInUse,
    lastSessionAttachError,
    concurrencyCaps: {
      linkedin: CONCURRENCY_CAPS.linkedin,
      greenhouse: CONCURRENCY_CAPS.greenhouse,
      ashby: CONCURRENCY_CAPS.ashby,
      lever: CONCURRENCY_CAPS.lever,
      workday: CONCURRENCY_CAPS.workday,
      other: CONCURRENCY_CAPS.other
    }
  };
}

function buildDisconnectedPortalStatuses(note: string): PortalSessionStatus[] {
  return PORTAL_DOMAIN_RULES.map((rule) => ({
    platform: rule.platform,
    requiresLogin: rule.requiresLogin,
    signedIn: false,
    cookieCount: 0,
    note
  }));
}

export async function getPortalSessionStatuses(): Promise<PortalSessionStatus[]> {
  if (!context) {
    return buildDisconnectedPortalStatuses('Browser session not initialized.');
  }

  let cookies: Array<{ name: string; domain: string }> = [];
  try {
    cookies = await (
      context as unknown as {
        cookies: () => Promise<Array<{ name: string; domain: string }>>;
      }
    ).cookies();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const isClosedSessionError =
      /Target page, context or browser has been closed/i.test(message) ||
      /Browser has been closed/i.test(message) ||
      /has been closed/i.test(message);

    if (isClosedSessionError) {
      await closeCurrentSession();
      return buildDisconnectedPortalStatuses('Browser session closed. Reconnect browser session.');
    }

    throw error;
  }

  return PORTAL_DOMAIN_RULES.map((rule) => {
    const portalCookies = cookies.filter((cookie: { name: string; domain: string }) =>
      rule.domainPatterns.length === 0
        ? false
        : rule.domainPatterns.some((pattern) => cookie.domain.includes(pattern))
    );

    const hasAuthCookie =
      rule.authCookieNames.length === 0
        ? portalCookies.length > 0
        : portalCookies.some((cookie: { name: string; domain: string }) =>
            rule.authCookieNames.includes(cookie.name)
          );

    const signedIn = rule.requiresLogin ? hasAuthCookie : true;
    const note = rule.requiresLogin
      ? signedIn
        ? 'Authentication cookie detected.'
        : 'No authentication cookie detected.'
      : portalCookies.length > 0
        ? 'Portal cookies present.'
        : 'Public portal, auth not required.';

    return {
      platform: rule.platform,
      requiresLogin: rule.requiresLogin,
      signedIn,
      cookieCount: portalCookies.length,
      note
    };
  });
}
