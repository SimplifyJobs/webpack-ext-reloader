import vm from 'node:vm';

/**
 * A stand-in for a browser, with just enough of the extension APIs to run
 * the bundles webpack builds and see what the injected client does: the
 * contexts of an extension, the messages they exchange, and the calls that
 * reload things.
 */

type Listener = (message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => unknown;
type Callback<Value = unknown> = (value?: Value) => void;

export interface ConsoleEntry {
  level: 'debug' | 'info' | 'warn' | 'error' | 'log';
  message: string;
}

export interface FakeContext {
  kind: 'background' | 'page' | 'content';
  /** What the code of the context printed. */
  console: ConsoleEntry[];
  /** Runs a script in the context, as the browser does with a file of the extension. */
  run(code: string): void;
  /** Whether `location.reload()` was called. */
  reloaded: boolean;
  /** Whether a script running in a frame reloaded the page around it, and so the whole tab. */
  tabReloaded: boolean;
  /** Stops everything the context left running. */
  close(): void;
}

export interface FakeExtension {
  id: string;
  /** How many times `runtime.reload()` was called. */
  reloads: number;
  /** The tabs `tabs.reload()` was called for. */
  reloadedTabs: number[];
  /** Messages of the extension's own that reached the background. */
  ownMessages: unknown[];
  /** The service worker of a Manifest V3 extension. */
  background(): FakeContext;
  /** The background page of a Manifest V2 or Firefox extension. */
  backgroundPage(): FakeContext;
  /** A page of the extension. Pages of one tab share their session storage: pass it on to stand for a reload. */
  page(pathname?: string, storage?: Map<string, string>): FakeContext;
  /**
   * A tab at some website, with a content script world. With `frame`, the
   * world is the one of a frame of that tab, in a page of the same origin
   * or of another one, and the page itself has no content script.
   */
  tab(id: number, url?: string, frame?: Frame): FakeContext;
  /** A tab without any content script. */
  emptyTab(id: number): void;
  /**
   * What happens to the contexts of an extension when it reloads: the ones
   * on its own origin are gone. Chrome leaves the content scripts running in
   * their tab, cut off from the extension, and Firefox ends them with it.
   */
  shutdown(): void;
  /** Stops everything, at the end of a test. */
  close(): void;
}

export type Frame = 'same-origin' | 'cross-origin';

export interface ExtensionOptions {
  manifest?: object;
  /** Use `browser` and promises, as Firefox does, instead of `chrome` and callbacks. */
  promises?: boolean;
}

export function createExtension({ manifest = {}, promises = false }: ExtensionOptions = {}): FakeExtension {
  const id = 'abcdefghijklmnopabcdefghijklmnop';
  const origin = `chrome-extension://${id}`;

  /** Listeners of the contexts running on the extension's origin. */
  const extensionListeners = new Map<FakeContext, Listener[]>();
  /** Listeners of the content scripts, by tab. */
  const tabListeners = new Map<number, Listener[]>();
  const tabIds = new Set<number>();
  const contexts = new Set<FakeContext>();
  /** The content script world of each tab, and what cuts it off from the extension. */
  const contentScripts = new Map<number, { context: FakeContext; cutOff(): void }>();

  const extension: FakeExtension = {
    id,
    reloads: 0,
    reloadedTabs: [],
    ownMessages: [],
    background: () => createContext('background', `${origin}/background.js`, { serviceWorker: true }),
    backgroundPage: () => createContext('background', `${origin}/_generated_background_page.html`),
    page: (pathname = '/popup.html', storage) => createContext('page', `${origin}${pathname}`, { storage }),
    tab(tabId, url = 'https://example.com/', frame) {
      tabIds.add(tabId);
      return createContext('content', url, { tabId, frame });
    },
    emptyTab: (tabId) => void tabIds.add(tabId),
    shutdown() {
      for (const context of [...contexts]) {
        if (context.kind !== 'content' || promises) context.close();
      }
      for (const { cutOff } of contentScripts.values()) cutOff();
    },
    close() {
      for (const context of [...contexts]) context.close();
    },
  };

  /** Delivers a message to listeners, and resolves with the first response, like the browser does. */
  function dispatch(listeners: Listener[], message: unknown): Promise<{ response?: unknown; delivered: boolean }> {
    return new Promise((resolve) => {
      if (listeners.length === 0) {
        resolve({ delivered: false });
        return;
      }

      let settled = false;
      let pending = 0;
      const respond = (response: unknown) => {
        if (!settled) {
          settled = true;
          resolve({ response, delivered: true });
        }
      };

      for (const listener of listeners) {
        // Returning true is how a listener says it will respond later.
        if (listener(message, {}, respond) === true) pending += 1;
      }
      if (!settled && pending === 0) {
        settled = true;
        resolve({ delivered: true });
      }
    });
  }

  interface ContextOptions {
    tabId?: number;
    frame?: Frame;
    serviceWorker?: boolean;
    storage?: Map<string, string>;
  }

  function createContext(
    kind: FakeContext['kind'],
    url: string,
    { tabId, frame, serviceWorker = false, storage = new Map() }: ContextOptions = {},
  ): FakeContext {
    const location = new URL(url);
    const listeners: Listener[] = [];
    const timers = new Set<NodeJS.Timeout>();
    const sockets = new Set<WebSocket>();
    let closed = false;

    const context: FakeContext = {
      kind,
      console: [],
      reloaded: false,
      tabReloaded: false,
      run(code) {
        vm.runInContext(code, sandbox);
      },
      close() {
        closed = true;
        contexts.delete(context);
        extensionListeners.delete(context);
        if (tabId !== undefined && contentScripts.get(tabId)?.context === context) {
          tabListeners.delete(tabId);
          contentScripts.delete(tabId);
        }
        for (const timer of timers) clearTimeout(timer);
        for (const socket of sockets) socket.close();
      },
    };
    contexts.add(context);

    if (kind === 'content') {
      tabListeners.set(tabId!, listeners);
      contentScripts.set(tabId!, {
        context,
        cutOff() {
          cutOff = true;
          runtime.id = undefined;
          tabListeners.delete(tabId!);
        },
      });
    } else {
      extensionListeners.set(context, listeners);
    }

    /** Finishes an API call the way the flavour of API being faked does. */
    const settle = <Value,>(result: Promise<{ value?: Value; error?: string }>, callback?: Callback<Value>) => {
      if (promises) {
        return result.then(({ value, error }) => {
          if (error) throw new Error(error);
          return value;
        });
      }
      void result.then(({ value, error }) => {
        runtime.lastError = error ? { message: error } : undefined;
        callback?.(value);
        runtime.lastError = undefined;
      });
      return undefined;
    };

    const noReceiver = 'Could not establish connection. Receiving end does not exist.';
    /** Whether the extension the context belongs to has reloaded since, which only a content script outlives. */
    let cutOff = false;

    const runtime: Record<string, unknown> & { lastError?: { message: string } } = {
      id,
      lastError: undefined,
      // Firefox is the only browser with this method, which is how it is told apart.
      ...(promises ? { getBrowserInfo: () => Promise.resolve({ name: 'Firefox' }) } : {}),
      getURL: (path: string) => `${origin}/${path}`,
      getManifest: () => manifest,
      reload: () => {
        extension.reloads += 1;
      },
      onMessage: { addListener: (listener: Listener) => void listeners.push(listener) },
      sendMessage(message: unknown, callback?: Callback) {
        if (cutOff) throw new Error('Extension context invalidated.');
        // Goes to every context on the extension's origin but the sender.
        const targets = [...extensionListeners].filter(([target]) => target !== context).flatMap(([, list]) => list);

        return settle(
          dispatch(targets, message).then(({ response, delivered }) =>
            delivered ? { value: response } : { error: noReceiver },
          ),
          callback,
        );
      },
    };

    const tabs = {
      query: (_query: object, callback?: Callback<Array<{ id: number }>>) =>
        settle(Promise.resolve({ value: [...tabIds].map((tab) => ({ id: tab })) }), callback),
      sendMessage: (tab: number, message: unknown, callback?: Callback) =>
        settle(
          dispatch(tabListeners.get(tab) ?? [], message).then(({ response, delivered }) =>
            delivered ? { value: response } : { error: noReceiver },
          ),
          callback,
        ),
      reload: (tab: number, callback?: Callback) => {
        extension.reloadedTabs.push(tab);
        // Whatever was running in the tab is gone.
        contentScripts.get(tab)?.context.close();
        return settle(Promise.resolve({}), callback);
      },
    };

    // Content scripts only get a part of the APIs.
    const api = kind === 'content' ? { runtime } : { runtime, tabs, extension: { getBackgroundPage: () => null } };

    const record =
      (level: ConsoleEntry['level']) =>
      (...args: unknown[]) =>
        void context.console.push({ level, message: args.map(String).join(' ') });

    class TrackedWebSocket extends WebSocket {
      constructor(address: string) {
        super(address);
        sockets.add(this);
      }
    }

    const sandbox = vm.createContext({
      [promises ? 'browser' : 'chrome']: api,
      location: {
        origin: location.origin,
        pathname: location.pathname,
        href: location.href,
        reload: () => {
          context.reloaded = true;
          // A page of the extension is left as it is, for the tests to look at.
          if (kind === 'content') context.close();
        },
      },
      console: {
        debug: record('debug'),
        info: record('info'),
        warn: record('warn'),
        error: record('error'),
        log: record('log'),
      },
      sessionStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => void storage.set(key, value),
      },
      WebSocket: TrackedWebSocket,
      fetch: (...args: Parameters<typeof fetch>) => (closed ? Promise.reject(new Error('closed')) : fetch(...args)),
      URL,
      URLSearchParams,
      setTimeout: (callback: () => void, delay?: number) => {
        if (closed) return undefined;
        const timer = setTimeout(callback, delay);
        timers.add(timer);
        return timer;
      },
      setInterval: (callback: () => void, delay?: number) => {
        if (closed) return undefined;
        const timer = setInterval(callback, delay);
        timers.add(timer);
        return timer;
      },
      clearTimeout,
      clearInterval,
      // The extension's own code reports what reaches it here.
      // Copied, as what comes out of the context is not made of this realm's objects.
      __ownMessage: (message: unknown) => void extension.ownMessages.push(JSON.parse(JSON.stringify(message))),
    });

    if (serviceWorker) {
      // A service worker is recognised by the type of its global scope.
      vm.runInContext(
        'globalThis.ServiceWorkerGlobalScope = class { static [Symbol.hasInstance]() { return true; } };',
        sandbox,
      );
    }
    vm.runInContext('globalThis.self = globalThis;', sandbox);

    if (frame) {
      // The page around a frame can be reloaded from it, unless it is of
      // another origin: its location can then be got hold of, and nothing of it used.
      sandbox.top = {
        location:
          frame === 'cross-origin'
            ? {
                get reload(): never {
                  throw new Error('SecurityError: Blocked a frame from accessing a cross-origin frame.');
                },
              }
            : {
                reload: () => {
                  context.tabReloaded = true;
                  context.close();
                },
              },
      };
    } else {
      vm.runInContext('globalThis.top = globalThis;', sandbox);
    }

    return context;
  }

  return extension;
}
