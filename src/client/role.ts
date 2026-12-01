import { api } from './api';

/** What the context the code runs in is for the extension. */
export type ContextRole = 'background' | 'content' | 'page';

const GENERATED_BACKGROUND_PAGE = '/_generated_background_page.html';

function isServiceWorker(): boolean {
  const { ServiceWorkerGlobalScope } = globalThis as unknown as { ServiceWorkerGlobalScope?: new () => object };

  return typeof ServiceWorkerGlobalScope === 'function' && globalThis instanceof ServiceWorkerGlobalScope;
}

function isBackgroundPage(runtime: typeof chrome.runtime): boolean {
  const { page } = (runtime.getManifest().background ?? {}) as { page?: string };
  const expected = page ? `/${page.replace(/^\//, '')}` : GENERATED_BACKGROUND_PAGE;

  if (location.pathname === expected) {
    return true;
  }

  try {
    return api?.extension?.getBackgroundPage?.() === (globalThis as unknown);
  } catch {
    return false;
  }
}

/**
 * Finds out where the code is running. The same code is injected in every
 * entry, so this is what decides how it behaves.
 *
 * Returns `null` outside an extension: in a script the extension injects in
 * the page's own world, in a web worker, or in a content script outliving
 * the extension it came from. Nothing must happen there.
 */
export function detectRole(): ContextRole | null {
  const runtime = api?.runtime;

  if (!runtime?.id) {
    return null;
  }

  if (isServiceWorker()) {
    return 'background';
  }

  // Content scripts share the location of the page they are injected in.
  if (location.origin !== new URL(runtime.getURL('')).origin) {
    return 'content';
  }

  return isBackgroundPage(runtime) ? 'background' : 'page';
}
