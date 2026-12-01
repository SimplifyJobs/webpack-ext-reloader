import type { ClientConfig } from '../shared/config';
import { CHANNEL, isExtensionMessage, type ExtensionMessage } from '../shared/protocol';
import { api, invoke } from './api';

/** How often a content script that was told the extension is reloading looks whether it has. */
const ORPHAN_CHECK_INTERVAL = 100;

/** How long it keeps looking. Past that, the browser did not reload the extension. */
const ORPHAN_DEADLINE = 10_000;

/**
 * How long the browser is given to load the extension again once the one
 * before is gone. A tab that reloads sooner gets no content script at all.
 */
const EXTENSION_RESTART_DELAY = 1_000;

/** Whether the extension this script came with is gone, which leaves the script running on its own. */
function isOrphaned(): boolean {
  try {
    return !api?.runtime?.id;
  } catch {
    return true;
  }
}

/**
 * Reloads the whole tab, as the background would. The script may be running
 * in a frame only, and what it did may show in the page around it. A frame
 * of another origin is not allowed to touch that page, and can only have
 * changed itself: it reloads alone.
 */
function reloadTab(): void {
  try {
    (globalThis.top ?? globalThis).location.reload();
  } catch {
    location.reload();
  }
}

/**
 * Reloads the tab once the extension has reloaded, for it to get the new
 * content scripts. A content script outlives the extension it came with,
 * and is the only thing that can do this when the extension has nothing
 * that starts by itself afterwards.
 */
function createSelfReloader(): () => void {
  let waiting = false;

  return () => {
    if (waiting) {
      return;
    }
    waiting = true;

    const deadline = Date.now() + ORPHAN_DEADLINE;
    const timer = setInterval(() => {
      if (isOrphaned()) {
        clearInterval(timer);
        setTimeout(reloadTab, EXTENSION_RESTART_DELAY);
      } else if (Date.now() > deadline) {
        clearInterval(timer);
        waiting = false;
      }
    }, ORPHAN_CHECK_INTERVAL);
  };
}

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

  const reloadOnceExtensionHasReloaded = createSelfReloader();

  api?.runtime.onMessage.addListener(
    (message: unknown, _sender: unknown, sendResponse: (response: ExtensionMessage) => void) => {
      if (!isExtensionMessage(message) || (message.type !== 'ping' && message.type !== 'reloading')) {
        return;
      }

      if (message.type === 'reloading') {
        reloadOnceExtensionHasReloaded();
      }
      sendResponse({ channel: CHANNEL, type: 'pong' });
    },
  );

  announce(config.entry);

  return { add: announce };
}
