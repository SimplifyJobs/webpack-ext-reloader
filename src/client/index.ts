import { parseConfig } from '../shared/config';
import { startBackground } from './background';
import { startContent } from './content';
import type { HotApi } from './hot';
import { startPage, type Hot } from './page';
import { detectRole } from './role';

// These are replaced by webpack when it bundles this module in the extension.
declare const __resourceQuery: string;
declare const __webpack_hash__: string;
/** Only there when the build has Hot Module Replacement on. */
declare const module: { hot?: HotApi };

interface Client {
  /** Another entry running in the same context, with the runtime it belongs to. */
  add(entry: string, hot: Hot | undefined): void;
}

/**
 * This module is injected in every entry, and several entries can end up in
 * the same context: a page loading two bundles, or the content scripts of
 * one extension, which share a world. The first one to run does the work,
 * and the others only tell it they are there.
 */
const KEY = Symbol.for('webpack-ext-reloader');
const scope = globalThis as unknown as Record<symbol, Client | undefined>;

function start(): void {
  const currentHash = () => __webpack_hash__;
  // Each entry may come with a webpack runtime of its own, which only it can ask to update.
  const hot = module.hot && { api: module.hot, currentHash };
  const client = scope[KEY];

  if (client) {
    client.add(parseConfig(__resourceQuery).entry, hot);
    return;
  }

  // Looked at before anything else: entries also end up where there is no
  // extension, and little else, such as worklets. Nothing must happen there.
  const role = detectRole();
  if (!role) {
    return;
  }

  const config = parseConfig(__resourceQuery);

  switch (role) {
    case 'background':
      scope[KEY] = startBackground(config, currentHash);
      break;
    case 'content':
      scope[KEY] = startContent(config);
      break;
    case 'page':
      scope[KEY] = startPage(config, currentHash, hot);
      break;
  }
}

try {
  start();
} catch (error) {
  // This runs ahead of the code of the extension, in the same script. A
  // failure here must not be what keeps the extension from loading.
  if (typeof console !== 'undefined') {
    console.warn('[webpack-ext-reloader] Could not start:', error);
  }
}
