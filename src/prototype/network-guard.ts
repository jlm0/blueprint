export interface PrototypeServedResponse {
  headers: Record<string, string>;
  body: Buffer;
}

export interface PrototypeNetworkGuardRoute {
  url: string;
  continue: () => Promise<void>;
  abort: () => Promise<void>;
  fulfill: (response: PrototypeServedResponse) => Promise<void>;
}

export interface PrototypeNetworkGuardPage {
  route: (handler: (route: PrototypeNetworkGuardRoute) => Promise<void>) => Promise<void>;
  onFrameNavigated: (handler: (url: string, isMainFrame: boolean) => void) => void;
  currentUrl: () => string;
  /** The file that holds the document, because a document over 100 MiB cannot pass through the DevTools protocol. */
  documentUrl?: string;
  /** The response for each URL that the caller serves from the loaded project. */
  serve?: (url: string) => PrototypeServedResponse | undefined;
}

/** URLs that a self-contained prototype document may use without leaving its isolated document. */
export function isAllowedPrototypeDocumentUrl(url: string): boolean {
  return url === 'about:blank' || url.startsWith('data:');
}

/** Installs a fail-closed request/navigation guard for top-level prototype capture. */
export async function installPrototypeNetworkGuard(page: PrototypeNetworkGuardPage): Promise<{ assertClean: () => void }> {
  const blocked = new Set<string>();
  const isAllowed = (url: string): boolean => url === page.documentUrl || isAllowedPrototypeDocumentUrl(url);
  await page.route(async route => {
    const url = route.url;
    const served = page.serve?.(url);
    if (served) {
      await route.fulfill(served);
      return;
    }
    if (isAllowed(url)) {
      await route.continue();
      return;
    }
    blocked.add(url);
    await route.abort();
  });
  page.onFrameNavigated((url, isMainFrame) => {
    if (isMainFrame && !isAllowed(url)) {
      blocked.add(url);
    }
  });

  return {
    assertClean: () => {
      const currentUrl = page.currentUrl();
      if (!isAllowed(currentUrl)) {
        blocked.add(currentUrl);
      }
      if (blocked.size > 0) {
        throw new Error(
          `Canonical prototype capture blocked undeclared network or navigation access: ${[...blocked].sort().join(', ')}. Fix: remove these URLs from the source, and link only to files inside a prototypeHost.assetRoots directory.`
        );
      }
    }
  };
}
