import {
  chromium,
  type Browser,
  type BrowserContext,
  type BrowserTypeLaunchOptions,
  type Page
} from 'playwright-core';
import type {
  AutomationPlatform,
  AutomationStatus,
  InitAutomationSessionInput,
  PortalSessionStatus
} from '../../../shared/types';

export interface AutomationConfig {
  headless: boolean;
  reuseSession: boolean;
  cdpEndpoint?: string;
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
let cdpEndpointInUse: string | undefined;
const inFlight = new Map<string, number>();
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
  if (browser && context) {
    return;
  }

  try {
    if (config.cdpEndpoint?.trim()) {
      browser = await chromium.connectOverCDP(config.cdpEndpoint.trim());
      const contexts = browser.contexts();
      context = contexts[0] ?? (await browser.newContext({ viewport: { width: 1440, height: 960 } }));
      sessionType = 'cdp';
      cdpEndpointInUse = config.cdpEndpoint.trim();
    } else {
      browser = await chromium.launch(launchOptions(config));
      context = await browser.newContext({
        viewport: { width: 1440, height: 960 }
      });
      sessionType = 'embedded';
      cdpEndpointInUse = undefined;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to launch browser';
    throw new Error(
      `${message}. Set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH or install Chrome and use PLAYWRIGHT_CHANNEL=chrome.`
    );
  }
}

export async function initAutomationSession(
  input: InitAutomationSessionInput = {}
): Promise<AutomationStatus> {
  await launchBrowser({
    headless: input.headless ?? false,
    reuseSession: true,
    cdpEndpoint: input.cdpEndpoint
  });
  return getAutomationStatus();
}

export async function closeBrowser(): Promise<void> {
  if (context) {
    await context.close();
  }
  context = null;

  if (browser) {
    await browser.close();
  }
  browser = null;
  sessionType = 'none';
  cdpEndpointInUse = undefined;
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
  const initialized = Boolean(browser && context);
  return {
    running,
    mode: 'review',
    message: initialized
      ? 'Browser initialized; ready for simulation.'
      : 'Browser idle; launch occurs when simulation starts.',
    sessionType,
    cdpEndpoint: cdpEndpointInUse,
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

export async function getPortalSessionStatuses(): Promise<PortalSessionStatus[]> {
  if (!context) {
    return PORTAL_DOMAIN_RULES.map((rule) => ({
      platform: rule.platform,
      requiresLogin: rule.requiresLogin,
      signedIn: false,
      cookieCount: 0,
      note: 'Browser session not initialized.'
    }));
  }

  const cookies = await (
    context as unknown as {
      cookies: () => Promise<Array<{ name: string; domain: string }>>;
    }
  ).cookies();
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
