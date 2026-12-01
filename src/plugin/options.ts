import type { EntryRole } from '../shared/protocol';

/** One webpack entry name, or several of them. */
export type EntryNames = string | string[] | null;

export interface EntriesOption {
  /** Entry name of the background script or service worker. Defaults to `background`. */
  background?: string | null;
  /** Entry name(s) of the content script(s). Defaults to `content-script`. */
  contentScript?: EntryNames;
  /** Entry name(s) of the extension page(s), such as the popup or options page. Defaults to `popup`. */
  extensionPage?: EntryNames;
}

export interface PluginOptions {
  /**
   * Port the reload server listens on. Defaults to `9090`, or to the next
   * free port after it when it is taken. A port set here is used as is.
   */
  port?: number;
  /** Whether to also reload the tabs running a content script when the extension reloads. Defaults to `true`. */
  reloadPage?: boolean;
  /**
   * Path to the extension's `manifest.json`. It tells which entries are the
   * background and the content scripts. Defaults to the one found in the
   * build output.
   */
  manifest?: string;
  /**
   * Names of the entries that make up the extension, to state them instead
   * of having them read from the manifest. Only these entries are then
   * reloaded: the ones named here, and the default name of each kind that
   * is left out.
   */
  entries?: EntriesOption;
  /**
   * Whether to update the pages of the extension in place, through webpack's
   * Hot Module Replacement, instead of reloading them. Defaults to `false`.
   * A page still reloads when nothing in it accepts the update.
   */
  hmr?: boolean;
  /**
   * Whether to keep a Manifest V3 service worker alive while it is connected
   * to the reload server, so that it does not miss a build. Defaults to
   * `true`. Turn it off to see how the extension copes with its worker being
   * stopped.
   */
  keepAlive?: boolean;
}

export interface ResolvedOptions {
  port: number;
  /** Whether the port was asked for, and so must not be swapped for another one. */
  strictPort: boolean;
  reloadPage: boolean;
  keepAlive: boolean;
  hmr: boolean;
  manifest: string | undefined;
  /** Role of each entry, when they were stated through `entries`. */
  entries: Map<string, EntryRole> | undefined;
}

export const DEFAULT_PORT = 9090;

const DEFAULT_ENTRIES = {
  background: 'background',
  contentScript: 'content-script',
  extensionPage: 'popup',
} satisfies EntriesOption;

const KNOWN_OPTIONS = ['port', 'reloadPage', 'manifest', 'entries', 'keepAlive', 'hmr'];
const KNOWN_ENTRIES = ['background', 'contentScript', 'extensionPage'];

const fail = (message: string): never => {
  throw new TypeError(`[webpack-ext-reloader] Invalid options: ${message}`);
};

function checkKeys(value: object, known: string[], where: string): void {
  for (const key of Object.keys(value)) {
    if (!known.includes(key)) {
      fail(`unknown ${where} \`${key}\`. Expected one of: ${known.join(', ')}.`);
    }
  }
}

function toNames(value: EntryNames | undefined, option: string): string[] {
  if (value === null || value === undefined) {
    return [];
  }

  const names = Array.isArray(value) ? value : [value];
  if (!names.every((name) => typeof name === 'string')) {
    fail(`\`entries.${option}\` must be an entry name or an array of entry names.`);
  }

  return names;
}

function resolveEntries(entries: EntriesOption): Map<string, EntryRole> {
  if (typeof entries !== 'object' || entries === null) {
    fail('`entries` must be an object.');
  }
  checkKeys(entries, KNOWN_ENTRIES, 'entry kind');

  // Built from scratch on every call: the defaults are never handed out, so
  // nothing an instance is given can end up in another one. A kind left
  // undefined keeps its default, and `null` is how to do without it.
  const merged: EntriesOption = {
    background: entries.background === undefined ? DEFAULT_ENTRIES.background : entries.background,
    contentScript: entries.contentScript === undefined ? DEFAULT_ENTRIES.contentScript : entries.contentScript,
    extensionPage: entries.extensionPage === undefined ? DEFAULT_ENTRIES.extensionPage : entries.extensionPage,
  };
  const roles = new Map<string, EntryRole>();

  // Listed from the least to the most specific, so that an entry named
  // twice keeps the role that reloads the most.
  for (const name of toNames(merged.extensionPage, 'extensionPage')) roles.set(name, 'page');
  for (const name of toNames(merged.contentScript, 'contentScript')) roles.set(name, 'content');
  for (const name of toNames(merged.background, 'background')) roles.set(name, 'background');

  return roles;
}

/** Validates the options of a plugin instance and fills the defaults in. */
export function resolveOptions(options: PluginOptions = {}): ResolvedOptions {
  if (typeof options !== 'object' || options === null) {
    fail('expected an object.');
  }
  checkKeys(options, KNOWN_OPTIONS, 'option');

  const { port, reloadPage, manifest, entries, keepAlive, hmr } = options;

  if (port !== undefined && !(Number.isInteger(port) && port >= 0 && port <= 65535)) {
    fail('`port` must be an integer between 0 and 65535.');
  }
  if (reloadPage !== undefined && typeof reloadPage !== 'boolean') {
    fail('`reloadPage` must be a boolean.');
  }
  if (keepAlive !== undefined && typeof keepAlive !== 'boolean') {
    fail('`keepAlive` must be a boolean.');
  }
  if (hmr !== undefined && typeof hmr !== 'boolean') {
    fail('`hmr` must be a boolean.');
  }
  // `null` is accepted as "not set": version 1 let it through, and its CLI passed it.
  if (manifest !== undefined && manifest !== null && typeof manifest !== 'string') {
    fail('`manifest` must be the path to a manifest.json file.');
  }

  return {
    port: port ?? DEFAULT_PORT,
    strictPort: port !== undefined,
    reloadPage: reloadPage ?? true,
    keepAlive: keepAlive ?? true,
    hmr: hmr ?? false,
    manifest: manifest ?? undefined,
    entries: entries === undefined || entries === null ? undefined : resolveEntries(entries),
  };
}
