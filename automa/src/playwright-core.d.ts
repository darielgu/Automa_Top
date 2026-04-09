declare module 'playwright-core' {
  export interface BrowserTypeLaunchOptions {
    headless?: boolean;
    channel?: string;
    executablePath?: string;
    args?: string[];
  }

  export interface BrowserContextOptions {
    viewport?: {
      width: number;
      height: number;
    };
  }

  export interface Locator {
    first(): Locator;
    nth(index: number): Locator;
    locator(selector: string): Locator;
    count(): Promise<number>;
    isVisible(): Promise<boolean>;
    isEnabled(): Promise<boolean>;
    click(): Promise<void>;
    fill(value: string): Promise<void>;
    setInputFiles(path: string): Promise<void>;
    selectOption(
      value:
        | { label?: string; value?: string; index?: number }
        | Array<{ label?: string; value?: string; index?: number }>
    ): Promise<void>;
    inputValue(): Promise<string>;
    getAttribute(name: string): Promise<string | null>;
    innerText(): Promise<string>;
    textContent(): Promise<string | null>;
  }

  export interface Page {
    goto(
      url: string,
      options?: { waitUntil?: 'domcontentloaded' | 'load' | 'networkidle'; timeout?: number }
    ): Promise<void>;
    title(): Promise<string>;
    waitForTimeout(timeoutMs: number): Promise<void>;
    locator(selector: string): Locator;
    close(): Promise<void>;
  }

  export interface BrowserContext {
    newPage(): Promise<Page>;
    close(): Promise<void>;
  }

  export interface Browser {
    newContext(options?: BrowserContextOptions): Promise<BrowserContext>;
    contexts(): BrowserContext[];
    close(): Promise<void>;
  }

  export interface BrowserType {
    launch(options?: BrowserTypeLaunchOptions): Promise<Browser>;
    connectOverCDP(endpointURL: string): Promise<Browser>;
  }

  export const chromium: BrowserType;
}
