import type { ClientConfig } from '../shared/config';
import {
  CHANNEL,
  isExtensionMessage,
  type EntryRole,
  type ExtensionMessage,
  type ServerMessage,
} from '../shared/protocol';
import { api } from './api';
import { logBuildErrors } from './log';
import { warnAboutUpgradedConnections } from './firefox';
import { createReloader } from './reload';
import { connect } from './socket';

/**
 * Runs in the background page or service worker, which is the only context
 * that lives for as long as the extension does. It reloads the extension
 * when asked to, and stands in for the content scripts, which cannot be
 * trusted to reach the reload server from the pages they are injected in.
 */
export function startBackground(config: ClientConfig, currentHash: () => string) {
  warnAboutUpgradedConnections();

  /** Role of the entries seen running so far. Reported again whenever the connection is re-established. */
  const roles = new Map<string, EntryRole>([[config.entry, 'background']]);

  const connection = connect({
    port: config.port,
    keepAlive: config.keepAlive,
    hello: () => ({ type: 'hello', role: 'background', hash: currentHash() }),
    onOpen: () => roles.forEach((role, entry) => connection.send({ type: 'role', entry, role })),
    onMessage,
  });

  // The background is what starts by itself once the extension has reloaded.
  const reloader = createReloader(connection.send, { reloadPage: config.reloadPage, restarts: true });

  const report = (entry: string, role: EntryRole) => {
    if (roles.get(entry) !== role) {
      roles.set(entry, role);
      connection.send({ type: 'role', entry, role });
    }
  };

  function onMessage(message: ServerMessage) {
    switch (message.type) {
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
      default:
        // Updates of extension pages are theirs to handle.
        break;
    }
  }

  // Has to be registered while the script first runs, for the messages of
  // the other contexts to be able to wake a service worker up.
  api?.runtime.onMessage.addListener(
    (message: unknown, _sender: unknown, sendResponse: (response: ExtensionMessage) => void) => {
      // Everything else belongs to the extension. Returning nothing leaves its
      // own listeners in charge of answering.
      if (!isExtensionMessage(message)) {
        return;
      }

      if (message.type === 'content') {
        report(message.entry, 'content');
      }

      sendResponse({ channel: CHANNEL, type: 'pong' });
    },
  );

  return {
    add: (entry: string) => report(entry, 'background'),
  };
}
