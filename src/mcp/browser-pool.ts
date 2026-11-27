import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import os from 'node:os';
import type { Browser, BrowserContext, CDPSession, Page } from 'playwright';
import { assertChromiumExecutableAvailable, createChromiumDependencyError } from '../prototype/browser-preflight';
import { createBlueprintResponseHeaders, evaluateLoopbackHost, LOOPBACK_HOSTNAME, PROTOTYPE_ASSET_PATH_PREFIX } from '../prototype/host-policy';
import { isAllowedPrototypeDocumentUrl, type PrototypeServedResponse } from '../prototype/network-guard';
import { throwIfAborted, withAbort } from './operation-support';

export const CAPTURE_BROWSER_ARGS: readonly string[] = [
  '--force-prefers-reduced-motion',
  '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4,imageAnimationPolicy=2',
  '--disable-gpu',
  '--disable-partial-raster',
  '--disable-skia-runtime-opts',
  '--font-render-hinting=none',
  '--force-color-profile=srgb'
];

const DEFAULT_IDLE_TTL_MS = 60_000;
const MAX_POOL_PAGES = 4;

export interface PooledPageHandle {
  page: Page;
  cdp: CDPSession;
  serverOrigin: string;
  bearerPrefix: string;
  registerDocument: (html: string) => { url: string; release: () => void };
  registerAssets: (assets: ReadonlyMap<string, PrototypeServedResponse>) => void;
  resetNetworkViolations: () => void;
  assertCleanNetwork: (documentUrl: string) => void;
}

interface PageSlot {
  page: Page;
  cdp: CDPSession;
  blockedUrls: Set<string>;
  allowedDocumentUrl?: string;
}

function defaultMaxPages(): number {
  const cpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  return Math.max(1, Math.min(MAX_POOL_PAGES, cpus || 1));
}

async function importChromium(): Promise<(typeof import('playwright'))['chromium']> {
  let chromium: (typeof import('playwright'))['chromium'];
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    throw createChromiumDependencyError();
  }
  assertChromiumExecutableAvailable(chromium.executablePath());
  return chromium;
}

/**
 * Lazy-launched shared headless Chromium pool backed by an in-memory loopback HTTP
 * document/asset server with a random bearer path prefix and fail-closed routing.
 */
export class SharedBrowserPool {
  private readonly maxPages: number;
  private readonly idleTtlMs: number;
  private browser: Browser | undefined;
  private context: BrowserContext | undefined;
  private server: Server | undefined;
  private port = 0;
  private bearer = '';
  private launchPromise: Promise<void> | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;

  private readonly documents = new Map<string, string>();
  private readonly assets = new Map<string, PrototypeServedResponse>();
  private docCounter = 0;

  private readonly allSlots: PageSlot[] = [];
  private readonly idleSlots: PageSlot[] = [];
  private readonly pageToSlot = new Map<Page, PageSlot>();
  private readonly waiters: Array<{ resolve: (slot: PageSlot) => void; reject: (error: Error) => void }> = [];
  private activeCount = 0;
  private signalHandler: (() => void) | undefined;

  constructor(options: { maxPages?: number; idleTtlMs?: number } = {}) {
    this.maxPages = Math.max(1, options.maxPages ?? defaultMaxPages());
    this.idleTtlMs = options.idleTtlMs ?? DEFAULT_IDLE_TTL_MS;
  }

  get serverOrigin(): string {
    return `http://${LOOPBACK_HOSTNAME}:${this.port}`;
  }

  get bearerPrefix(): string {
    return `/${this.bearer}`;
  }

  async withPage<T>(
    viewport: { width: number; height: number },
    fn: (handle: PooledPageHandle) => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    throwIfAborted(signal);
    this.closed = false;
    this.clearIdleTimer();
    const slot = await withAbort(this.acquireSlot(), signal);
    let broken = false;
    let docIdToClean: string | undefined;

    try {
      await withAbort(slot.page.setViewportSize(viewport), signal);
      slot.blockedUrls.clear();
      slot.allowedDocumentUrl = undefined;

      const handle: PooledPageHandle = {
        page: slot.page,
        cdp: slot.cdp,
        serverOrigin: this.serverOrigin,
        bearerPrefix: this.bearerPrefix,
        registerDocument: html => {
          this.docCounter += 1;
          const id = `${this.docCounter}.html`;
          const docPath = `${this.bearerPrefix}/doc/${id}`;
          this.documents.set(docPath, html);
          docIdToClean = docPath;
          const url = `${this.serverOrigin}${docPath}`;
          slot.allowedDocumentUrl = url;
          return {
            url,
            release: () => {
              this.documents.delete(docPath);
              if (docIdToClean === docPath) docIdToClean = undefined;
            }
          };
        },
        registerAssets: entries => {
          for (const [assetPath, response] of entries) {
            this.assets.set(assetPath, response);
          }
        },
        resetNetworkViolations: () => {
          slot.blockedUrls.clear();
        },
        assertCleanNetwork: documentUrl => {
          const current = slot.page.url();
          if (!this.isAllowedUrl(current, documentUrl)) {
            slot.blockedUrls.add(current);
          }
          if (slot.blockedUrls.size > 0) {
            throw new Error(
              `Rendered audit blocked undeclared network or navigation access: ${[...slot.blockedUrls].sort().join(', ')}. Fix: remove external URLs from the prototype source and declare local files in prototype.assetRefs.`
            );
          }
        }
      };

      return await fn(handle);
    } catch (error) {
      broken = true;
      throw error;
    } finally {
      if (docIdToClean) this.documents.delete(docIdToClean);
      await this.releaseSlot(slot, broken);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.clearIdleTimer();
    this.uninstallSignalHandlers();

    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter?.reject(new Error('Browser pool was closed before a page became available. Fix: call getSharedAuditBrowserPool() again or construct a new AuditBrowserPool after close() finishes.'));
    }

    const slots = [...this.allSlots];
    this.allSlots.length = 0;
    this.idleSlots.length = 0;
    this.pageToSlot.clear();
    this.documents.clear();
    this.assets.clear();
    this.activeCount = 0;

    for (const slot of slots) {
      await slot.cdp.detach().catch(() => undefined);
      await slot.page.close().catch(() => undefined);
    }

    const context = this.context;
    const browser = this.browser;
    const server = this.server;
    this.context = undefined;
    this.browser = undefined;
    this.server = undefined;
    this.launchPromise = undefined;
    this.port = 0;

    await context?.close().catch(() => undefined);
    await browser?.close().catch(() => undefined);
    if (server) {
      await new Promise<void>(resolve => {
        server.close(() => resolve());
      });
    }
  }

  private async ensureLaunched(): Promise<void> {
    if (this.browser && this.context && this.server) return;
    if (!this.launchPromise) {
      this.launchPromise = this.launch().catch(async error => {
        await this.close();
        throw error;
      });
    }
    await this.launchPromise;
  }

  private async launch(): Promise<void> {
    const chromium = await importChromium();
    this.bearer = randomBytes(24).toString('hex');
    const server = createServer((req, res) => this.handleHttpRequest(req, res));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, LOOPBACK_HOSTNAME, () => {
        server.off('error', reject);
        resolve();
      });
    });
    const address = server.address();
    if (!address || typeof address === 'string') {
      server.close();
      throw new Error('Loopback audit server failed to bind an IPv4 port. Fix: ensure 127.0.0.1 loopback networking is available.');
    }
    this.server = server;
    this.port = address.port;

    const browser = await chromium.launch({ args: [...CAPTURE_BROWSER_ARGS] });
    this.browser = browser;
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 1,
      reducedMotion: 'reduce'
    });
    this.context = context;

    await context.route('**/*', async route => {
      const request = route.request();
      const url = request.url();
      let ownerSlot: PageSlot | undefined;
      try {
        ownerSlot = this.pageToSlot.get(request.frame().page());
      } catch {
        ownerSlot = undefined;
      }
      if (this.isAllowedUrl(url, ownerSlot?.allowedDocumentUrl)) {
        await route.continue().catch(() => undefined);
        return;
      }
      ownerSlot?.blockedUrls.add(url);
      await route.abort('blockedbyclient').catch(() => undefined);
    });

    this.installSignalHandlers();
  }

  private isAllowedUrl(url: string, allowedDocumentUrl?: string): boolean {
    if (isAllowedPrototypeDocumentUrl(url)) return true;
    if (allowedDocumentUrl && url === allowedDocumentUrl) return true;
    return url.startsWith(`${this.serverOrigin}${this.bearerPrefix}/`);
  }

  private handleHttpRequest(req: IncomingMessage, res: ServerResponse): void {
    const hostDecision = evaluateLoopbackHost(req.headers.host, this.port);
    if (!hostDecision.allowed) {
      res.writeHead(hostDecision.status, hostDecision.headers);
      res.end(hostDecision.body);
      return;
    }

    const requestPath = (req.url ?? '').split('?')[0];
    if (!requestPath.startsWith(`${this.bearerPrefix}/`)) {
      res.writeHead(404, createBlueprintResponseHeaders({ contentType: 'text/plain; charset=utf-8' }));
      res.end('Not Found\n');
      return;
    }

    const html = this.documents.get(requestPath);
    if (html !== undefined) {
      res.writeHead(200, createBlueprintResponseHeaders({ contentType: 'text/html; charset=utf-8' }));
      res.end(html);
      return;
    }

    const assetPrefix = `${this.bearerPrefix}${PROTOTYPE_ASSET_PATH_PREFIX}`;
    if (requestPath.startsWith(assetPrefix)) {
      const sha256 = requestPath.slice(assetPrefix.length);
      const asset = this.assets.get(sha256);
      if (asset) {
        res.writeHead(200, asset.headers);
        res.end(asset.body);
        return;
      }
    }

    res.writeHead(404, createBlueprintResponseHeaders({ contentType: 'text/plain; charset=utf-8' }));
    res.end('Not Found\n');
  }

  private async acquireSlot(): Promise<PageSlot> {
    await this.ensureLaunched();
    this.activeCount += 1;
    try {
      const idle = this.idleSlots.pop();
      if (idle) return idle;
      if (this.allSlots.length < this.maxPages) {
        return await this.createSlot();
      }
      return await new Promise<PageSlot>((resolve, reject) => {
        this.waiters.push({ resolve, reject });
      });
    } catch (error) {
      this.activeCount = Math.max(0, this.activeCount - 1);
      this.scheduleIdleClose();
      throw error;
    }
  }

  private async createSlot(): Promise<PageSlot> {
    if (!this.context) {
      throw new Error('Browser context is not initialized. Fix: call withPage on an open SharedBrowserPool.');
    }
    const page = await this.context.newPage();
    const cdp = await this.context.newCDPSession(page);
    await cdp.send('Animation.setPlaybackRate', { playbackRate: 0 });
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');

    const slot: PageSlot = { page, cdp, blockedUrls: new Set() };
    this.allSlots.push(slot);
    this.pageToSlot.set(page, slot);
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) {
        const url = frame.url();
        if (!this.isAllowedUrl(url, slot.allowedDocumentUrl)) {
          slot.blockedUrls.add(url);
        }
      }
    });
    return slot;
  }

  private async releaseSlot(slot: PageSlot, broken: boolean): Promise<void> {
    this.activeCount = Math.max(0, this.activeCount - 1);
    if (this.closed) {
      await slot.cdp.detach().catch(() => undefined);
      await slot.page.close().catch(() => undefined);
      return;
    }

    if (broken) {
      this.removeSlot(slot);
      await slot.cdp.detach().catch(() => undefined);
      await slot.page.close().catch(() => undefined);
      if (this.waiters.length > 0) {
        try {
          const replacement = await this.createSlot();
          const waiter = this.waiters.shift();
          waiter?.resolve(replacement);
          return;
        } catch (error) {
          const waiter = this.waiters.shift();
          waiter?.reject(
            error instanceof Error
              ? error
              : new Error(
                  `Failed to create replacement Chromium audit page: ${String(error)}. Fix: install Chromium via "npx playwright install chromium" and retry the rendered audit.`
                )
          );
        }
      }
      this.scheduleIdleClose();
      return;
    }

    slot.allowedDocumentUrl = undefined;
    slot.blockedUrls.clear();
    await slot.page.goto('about:blank', { waitUntil: 'domcontentloaded' }).catch(() => undefined);

    const waiter = this.waiters.shift();
    if (waiter) {
      waiter.resolve(slot);
      return;
    }

    this.idleSlots.push(slot);
    this.scheduleIdleClose();
  }

  private removeSlot(slot: PageSlot): void {
    const idx = this.allSlots.indexOf(slot);
    if (idx !== -1) this.allSlots.splice(idx, 1);
    this.pageToSlot.delete(slot.page);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }

  private scheduleIdleClose(): void {
    this.clearIdleTimer();
    if (this.activeCount > 0 || this.idleTtlMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      if (this.activeCount === 0) {
        void this.close();
      }
    }, this.idleTtlMs);
    this.idleTimer.unref();
  }

  private installSignalHandlers(): void {
    if (this.signalHandler) return;
    const handler = (): void => {
      void this.close();
    };
    this.signalHandler = handler;
    process.on('SIGINT', handler);
    process.on('SIGTERM', handler);
  }

  private uninstallSignalHandlers(): void {
    if (!this.signalHandler) return;
    process.off('SIGINT', this.signalHandler);
    process.off('SIGTERM', this.signalHandler);
    this.signalHandler = undefined;
  }
}

export const sharedBrowserPool = new SharedBrowserPool();

export async function closeSharedBrowserPool(): Promise<void> {
  await sharedBrowserPool.close();
}
