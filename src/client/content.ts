import type { ClientConfig } from '../shared/config';
import { CHANNEL, isExtensionMessage, type ExtensionMessage } from '../shared/protocol';
import { api, invoke } from './api';

/**
 * Runs in a content script. It does not connect to the reload server: the
 * page it is injected in may forbid it. It only makes itself known to the
 * background, which reloads the tab once a new version is ready.
 */
export function startContent(config: ClientConfig) {
  // Besides telling what this entry is used for, this wakes the service
  // worker up if it was asleep, which makes it catch up with the builds it
  // missed.
  const announce = (entry: string) => {
    const message: ExtensionMessage = { channel: CHANNEL, type: 'content', entry };
    void invoke(api?.runtime, 'sendMessage', message);
  };

  api?.runtime.onMessage.addListener(
    (message: unknown, _sender: unknown, sendResponse: (response: ExtensionMessage) => void) => {
      if (isExtensionMessage(message) && message.type === 'ping') {
        sendResponse({ channel: CHANNEL, type: 'pong' });
      }
    },
  );

  announce(config.entry);

  return { add: announce };
}
