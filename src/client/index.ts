import { parseConfig } from '../shared/config';
import { startBackground } from './background';
import { startContent } from './content';
import { startPage } from './page';
import { detectRole } from './role';

// Both are replaced by webpack when it bundles this module in the extension.
declare const __resourceQuery: string;
declare const __webpack_hash__: string;

interface Client {
  /** Another entry running in the same context. */
  add(entry: string): void;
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
  const client = scope[KEY];

  if (client) {
    client.add(parseConfig(__resourceQuery).entry);
    return;
  }

  // Looked at before anything else: entries also end up where there is no
  // extension, and little else, such as worklets. Nothing must happen there.
  const role = detectRole();
  if (!role) {
    return;
  }

  const config = parseConfig(__resourceQuery);
  const currentHash = () => __webpack_hash__;

  switch (role) {
    case 'background':
      scope[KEY] = startBackground(config, currentHash);
      break;
    case 'content':
      scope[KEY] = startContent(config);
      break;
    case 'page':
      scope[KEY] = startPage(config, currentHash);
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
