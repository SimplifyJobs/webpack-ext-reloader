import { CHANNEL, isExtensionMessage, type ClientMessage, type ExtensionMessage } from '../shared/protocol';
import { api, delay, invoke } from './api';
import { log } from './log';

/** How long a tab is given to tell it runs one of our content scripts. */
const PING_TIMEOUT = 250;

/** How long to wait for the server to confirm it knows about the reload, before going ahead anyway. */
const ACKNOWLEDGEMENT_TIMEOUT = 500;

/** How long the browser is given to reload the extension, which ends this context, before trying again is allowed. */
const RELOAD_TIMEOUT = 5_000;

/** Finds the tabs running a content script of this extension, by asking each of them. */
async function findContentScriptTabs(): Promise<number[]> {
  const tabs = (await invoke<chrome.tabs.Tab[]>(api?.tabs, 'query', {})) ?? [];
  const ping: ExtensionMessage = { channel: CHANNEL, type: 'ping' };

  const ids = await Promise.all(
    tabs.map(async ({ id }) => {
      if (id === undefined) {
        return undefined;
      }

      const reply = await Promise.race([invoke<unknown>(api?.tabs, 'sendMessage', id, ping), delay(PING_TIMEOUT)]);

      return isExtensionMessage(reply) ? id : undefined;
    }),
  );

  return ids.filter((id) => id !== undefined);
}

export interface Reloader {
  /** Reloads the extension. */
  reload(): Promise<void>;
  /** The server has received the list of tabs, the reload can proceed. */
  acknowledge(): void;
  /** Reloads tabs, so that they pick the new content scripts up. */
  reloadTabs(tabs: number[]): void;
}

/**
 * Reloading the extension tears down the context asking for it, and the
 * content scripts it injected keep running the old code until their tab is
 * reloaded. Reloading those tabs right away would race the extension coming
 * back, so the list is handed to the server instead, which gives it back to
 * the extension once it has restarted.
 */
export function createReloader(send: (message: ClientMessage) => void, reloadPage: boolean): Reloader {
  let acknowledged: (() => void) | undefined;
  let reloading = false;
  let askedAgain = false;

  const reloader: Reloader = {
    async reload() {
      if (reloading) {
        // Only matters if the browser does not go through with the reload under way.
        askedAgain = true;
        return;
      }
      reloading = true;
      askedAgain = false;

      const tabs = reloadPage ? await findContentScriptTabs() : [];
      const acknowledgement = new Promise<void>((resolve) => {
        acknowledged = resolve;
      });

      send({ type: 'reloading', tabs });
      await Promise.race([acknowledgement, delay(ACKNOWLEDGEMENT_TIMEOUT)]);

      log.info('Reloading the extension');
      api?.runtime.reload();

      // Still here: the browser did not reload the extension. The next
      // request gets another go, and so does one that came in the meantime.
      setTimeout(() => {
        reloading = false;
        if (askedAgain) {
          void reloader.reload();
        }
      }, RELOAD_TIMEOUT);
    },

    acknowledge() {
      acknowledged?.();
    },

    reloadTabs(tabs) {
      for (const id of tabs) {
        void invoke(api?.tabs, 'reload', id);
      }
    },
  };

  return reloader;
}
