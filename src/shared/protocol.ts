/**
 * The messages the reload server and the code injected into the extension
 * exchange. Both sides are built from this file, so they cannot drift apart.
 */

/** Tags what the reloader sends through the extension's own messaging, to tell it apart from the extension's messages. */
export const CHANNEL = 'webpack-ext-reloader';

/** What an entry of the build is used for in the extension. */
export type EntryRole = 'background' | 'content' | 'page';

/** The contexts that hold a connection to the reload server. Content scripts are reached through the others. */
export type SocketRole = 'background' | 'page';

/** Sent by an extension context to the reload server. */
export type ClientMessage =
  /** First message of a connection. `hash` is the build the context is running. */
  | { type: 'hello'; role: SocketRole; hash: string }
  /** An entry has been seen running with this role. */
  | { type: 'role'; entry: string; role: EntryRole }
  /** The extension is about to reload. `tabs` run a content script, and need a reload once it is back. */
  | { type: 'reloading'; tabs: number[] }
  /** Keeps a service worker alive while it is connected. */
  | { type: 'ping' };

/** Sent by the reload server to an extension context. */
export type ServerMessage =
  /** Reload the whole extension. */
  | { type: 'reload' }
  /** The `reloading` message has been received, the extension can go ahead. */
  | { type: 'reloading-ack' }
  /** The extension is back: reload the tabs it reported before reloading. */
  | { type: 'reload-tabs'; tabs: number[] }
  /**
   * A build that only concerns extension pages. `entries` are the entries
   * whose code changed, or `null` when the page cannot know and has to
   * assume it is concerned. `assets` are the other files that changed.
   * `stylesOnly` tells that nothing but style sheets changed.
   */
  | { type: 'update'; hash: string; entries: string[] | null; assets: string[]; stylesOnly: boolean }
  /** The build failed. */
  | { type: 'errors'; errors: string[] };

/** Sent between the contexts of the extension, through `runtime.sendMessage` and `tabs.sendMessage`. */
export type ExtensionMessage =
  /** From a content script: the entry is a content script. Also wakes the background up. */
  | { channel: typeof CHANNEL; type: 'content'; entry: string }
  /** From an extension page: wakes the background up. */
  | { channel: typeof CHANNEL; type: 'wake' }
  /** To a tab: is one of our content scripts running there? */
  | { channel: typeof CHANNEL; type: 'ping' }
  /**
   * To a tab: the extension is about to reload, and nothing of it will be
   * there afterwards to reload the tab. Its content script is to do it.
   */
  | { channel: typeof CHANNEL; type: 'reloading' }
  /** The reply to any of the above. */
  | { channel: typeof CHANNEL; type: 'pong' };

const EXTENSION_MESSAGE_TYPES: unknown[] = ['content', 'wake', 'ping', 'reloading', 'pong'] satisfies Array<
  ExtensionMessage['type']
>;

export function isExtensionMessage(message: unknown): message is ExtensionMessage {
  if (typeof message !== 'object' || message === null) {
    return false;
  }

  const { channel, type } = message as { channel?: unknown; type?: unknown };

  return channel === CHANNEL && EXTENSION_MESSAGE_TYPES.includes(type);
}
