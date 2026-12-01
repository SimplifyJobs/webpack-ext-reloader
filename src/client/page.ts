import type { ClientConfig } from '../shared/config';
import { CHANNEL, type ExtensionMessage, type ServerMessage } from '../shared/protocol';
import { api, invoke } from './api';
import { log, logBuildErrors } from './log';
import { warnAboutUpgradedConnections } from './firefox';
import { createReloader } from './reload';
import { connect } from './socket';

const STALE_RELOAD_KEY = 'webpack-ext-reloader:reloaded-for';

/** Notes the build the page is about to reload for, so that it can tell afterwards whether reloading helped. */
function rememberReloadFor(hash: string): void {
  try {
    sessionStorage.setItem(STALE_RELOAD_KEY, hash);
  } catch {
    // Storage is not available in every page. Reloading is still the best guess.
  }
}

/**
 * A page that is told it is out of date reloads once. If it still is after
 * that, reloading again would not help, and would never stop.
 */
function alreadyReloadedFor(hash: string): boolean {
  try {
    return sessionStorage.getItem(STALE_RELOAD_KEY) === hash;
  } catch {
    return false;
  }
}

/**
 * Runs in the pages of the extension: popup, options, side panel, devtools
 * panels, offscreen documents and so on. They can be updated on their own,
 * without reloading the whole extension.
 */
export function startPage(config: ClientConfig, currentHash: () => string) {
  warnAboutUpgradedConnections();

  const entries = new Set([config.entry]);

  const connection = connect({
    port: config.port,
    keepAlive: false,
    hello: () => ({ type: 'hello', role: 'page', hash: currentHash() }),
    onMessage,
  });

  const reloader = createReloader(connection.send, config.reloadPage);

  function onMessage(message: ServerMessage) {
    switch (message.type) {
      case 'update': {
        if (message.entries === null) {
          if (alreadyReloadedFor(message.hash)) {
            log.warn(
              'This page still runs an older build after reloading. Is the browser loading the extension from the directory webpack writes to?',
            );
            break;
          }
        } else if (message.assets.length === 0 && !message.entries.some((entry) => entries.has(entry))) {
          break;
        }

        // Not what decides whether to reload for a change the page is told
        // about: a file that is only copied changes without the hash changing.
        rememberReloadFor(message.hash);
        log.info('Reloading the page');
        location.reload();
        break;
      }
      // Only sent to a page when no background is connected to do it.
      case 'reload':
        void reloader.reload();
        break;
      case 'reloading-ack':
        reloader.acknowledge();
        break;
      case 'reload-tabs':
        reloader.reloadTabs(message.tabs);
        break;
      case 'errors':
        logBuildErrors(message.errors);
        break;
    }
  }

  // Wakes the service worker up if it was asleep, which makes it catch up
  // with the builds it missed.
  const wake: ExtensionMessage = { channel: CHANNEL, type: 'wake' };
  void invoke(api?.runtime, 'sendMessage', wake);

  return {
    add: (entry: string) => void entries.add(entry),
  };
}
