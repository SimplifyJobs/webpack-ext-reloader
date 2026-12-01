import type { ClientConfig } from '../shared/config';
import { CHANNEL, type ExtensionMessage, type ServerMessage } from '../shared/protocol';
import { api, invoke } from './api';
import { warnAboutUpgradedConnections } from './firefox';
import { createHotUpdater, type HotApi, type HotUpdater } from './hot';
import { log, logBuildErrors } from './log';
import { createReloader } from './reload';
import { connect } from './socket';
import { refreshStyles } from './styles';

/** A webpack runtime with Hot Module Replacement on, and the build it is at. */
export interface Hot {
  api: HotApi;
  currentHash(): string;
}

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

function forgetStaleReload(): void {
  try {
    sessionStorage.removeItem(STALE_RELOAD_KEY);
  } catch {
    // See above.
  }
}

/**
 * Runs in the pages of the extension: popup, options, side panel, devtools
 * panels, offscreen documents and so on. They can be updated on their own,
 * without reloading the whole extension.
 */
export function startPage(config: ClientConfig, currentHash: () => string, hot: Hot | undefined) {
  warnAboutUpgradedConnections();

  const entries = new Set([config.entry]);
  const updaters = new Set<HotUpdater>();

  /** The build the page was last told about. */
  let latest: string | undefined;

  const reload = () => {
    // Noted for the page to tell, once it is back, whether reloading helped.
    if (latest !== undefined) {
      rememberReloadFor(latest);
    }
    log.info('Reloading the page');
    location.reload();
  };

  const addRuntime = (runtime: Hot | undefined) => {
    if (runtime) {
      updaters.add(createHotUpdater(runtime.api, runtime.currentHash, reload));
    }
  };
  addRuntime(hot);

  const connection = connect({
    port: config.port,
    keepAlive: false,
    hello: () => ({ type: 'hello', role: 'page', hash: currentHash() }),
    onMessage,
  });

  const { background } = (api?.runtime.getManifest() ?? {}) as { background?: unknown };
  const reloader = createReloader(connection.send, { reloadPage: config.reloadPage, restarts: Boolean(background) });

  /** Applies a build in place when the page can, and reloads it otherwise. */
  const update = (hash: string) => {
    if (updaters.size === 0) {
      reload();
      return;
    }
    for (const updater of updaters) updater.update(hash);
  };

  function onUpdate(message: Extract<ServerMessage, { type: 'update' }>) {
    latest = message.hash;

    // The page was loaded from an older build than the latest.
    if (message.entries === null) {
      if (alreadyReloadedFor(message.hash)) {
        log.warn(
          'This page still runs an older build after reloading. Is the browser loading the extension from the directory webpack writes to?',
        );
      } else {
        reload();
      }
      return;
    }

    forgetStaleReload();

    const codeChanged = message.entries.some((entry) => entries.has(entry));
    const filesChanged = message.assets.length > 0;

    if (!codeChanged && !filesChanged) {
      // Nothing to show, but a runtime that follows every build always has
      // an update to go from when its turn comes.
      for (const updater of updaters) updater.update(message.hash);
      return;
    }

    if (message.stylesOnly && updaters.size === 0) {
      // Style sheets can be swapped without Hot Module Replacement.
      if (!refreshStyles(reload)) {
        reload();
      }
      return;
    }

    if (filesChanged) {
      // Files that are not modules are out of reach of Hot Module Replacement.
      if (message.stylesOnly && refreshStyles(reload)) {
        // The style sheets that are modules come through the runtimes, which
        // have to follow the build in any case, to have an update to go from
        // next time.
        for (const updater of updaters) updater.update(message.hash);
      } else {
        reload();
      }
      return;
    }

    update(message.hash);
  }

  function onMessage(message: ServerMessage) {
    switch (message.type) {
      case 'update':
        onUpdate(message);
        break;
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
    add(entry: string, runtime: Hot | undefined) {
      entries.add(entry);
      addRuntime(runtime);
    },
  };
}
