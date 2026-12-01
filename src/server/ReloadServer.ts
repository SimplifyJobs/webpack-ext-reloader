import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import type { ClientMessage, EntryRole, ServerMessage, SocketRole } from '../shared/protocol';

/** What a build means for the extension that is running. */
export type Change =
  /** The first build of the session: nothing to compare it with. */
  | { kind: 'initial' }
  /** Something only a reload of the whole extension can pick up has changed. */
  | { kind: 'extension' }
  /** Only extension pages are concerned, and can update on their own. `stylesOnly` when it is all style sheets. */
  | { kind: 'pages'; entries: string[]; assets: string[]; stylesOnly: boolean }
  /** Nothing the extension uses has changed. */
  | { kind: 'none' };

export interface Build {
  hash: string;
  change: Change;
}

/** The subset of webpack's logger that is used here. */
export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  log(message: string): void;
}

export interface ReloadServerOptions {
  port: number;
  /** Fail when the port is taken, instead of moving on to the next one. */
  strictPort: boolean;
  logger: Logger;
  /** Called when an extension reports what an entry is used for. */
  onRole?(entry: string, role: EntryRole): void;
  /** Minimum time between two reloads of the extension, in milliseconds. */
  reloadInterval?: number;
}

interface PendingTabs {
  tabs: Set<number>;
  /** The kind of context that reloaded the extension. */
  reportedBy: SocketRole;
  expires: number;
}

interface Client {
  socket: WebSocket;
  role: SocketRole;
  /** The build the context was running when it connected. */
  hash: string;
  /**
   * Identifies the extension and the browser the context belongs to, as well
   * as can be told from the outside. Profiles of one browser share it.
   */
  instance: string;
  browser: string;
  /** Connected while the build was failing, when there was nothing to compare what it runs with. */
  unsynchronised?: boolean;
  /** Tabs to reload once the extension is back, set while it is reloading. */
  tabs?: number[];
  /** When it said it was about to reload the extension. */
  reloadingSince?: number;
}

/** Extensions are the only pages that have a reason to connect. */
const EXTENSION_PROTOCOLS = ['chrome-extension:', 'moz-extension:', 'safari-web-extension:'];

/** How many ports to try after the configured one when it is taken. */
const PORT_ATTEMPTS = 10;

/**
 * Browsers disable an extension that reloads itself too often in a short
 * time. One reload per second stays far away from that limit.
 */
const RELOAD_INTERVAL = 1_000;

/** How many builds to remember, to tell how out of date a context is. */
const HISTORY_SIZE = 500;

/** How long after an extension reloads its tabs can still be claimed. */
const PENDING_TABS_LIFETIME = 15_000;

/** How long a context can take to go away after saying it reloads the extension. Past that, it did not. */
const RELOAD_DEADLINE = 10_000;

/** Messages are a few hundred bytes. Anything much larger is not one. */
const MAX_MESSAGE_SIZE = 64 * 1024;

const SOCKET_ROLES: unknown[] = ['background', 'page'] satisfies SocketRole[];
const ENTRY_ROLES: unknown[] = ['background', 'content', 'page'] satisfies EntryRole[];

/**
 * Reads a message of a client, or nothing when it is not one. Whatever
 * manages to connect is not to be trusted to send what the client does, and
 * nothing it sends may bring the build down.
 */
function readMessage(data: RawData): ClientMessage | undefined {
  let message: unknown;

  try {
    message = JSON.parse(data.toString());
  } catch {
    return undefined;
  }

  if (typeof message !== 'object' || message === null) {
    return undefined;
  }

  const { type, role, hash, entry, tabs } = message as Record<string, unknown>;

  switch (type) {
    case 'hello':
      return SOCKET_ROLES.includes(role) && typeof hash === 'string'
        ? { type, role: role as SocketRole, hash }
        : undefined;
    case 'role':
      return typeof entry === 'string' && ENTRY_ROLES.includes(role)
        ? { type, entry, role: role as EntryRole }
        : undefined;
    case 'reloading':
      return Array.isArray(tabs) && tabs.every((tab) => Number.isInteger(tab))
        ? { type, tabs: tabs as number[] }
        : undefined;
    case 'ping':
      return { type };
    default:
      return undefined;
  }
}

const LOOPBACK_V4 = '127.0.0.1';
const LOOPBACK_V6 = '::1';

function browserName(userAgent = ''): string {
  if (/Firefox\//.test(userAgent)) return 'Firefox';
  if (/Edg(?:e|A|iOS)?\//.test(userAgent)) return 'Edge';
  if (/OPR\//.test(userAgent)) return 'Opera';
  // Also matches the name headless Chrome goes by.
  if (/Chrom(?:e|ium)\//.test(userAgent)) return 'Chrome';
  return 'the browser';
}

function isAllowedOrigin(origin: string | undefined): boolean {
  // Browsers always send it, and tools that are not browsers could send anything anyway.
  if (origin === undefined) {
    return true;
  }

  try {
    return EXTENSION_PROTOCOLS.includes(new URL(origin).protocol);
  } catch {
    return false;
  }
}

function listen(server: Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };

    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
    // Browsers keep connections open after probing the server, and closing
    // waits for them otherwise, which would keep webpack from exiting.
    server.closeAllConnections();
  });
}

const isCode = (error: unknown, ...codes: string[]) => codes.includes((error as NodeJS.ErrnoException).code ?? '');

/**
 * Tells the extension what each build means for it.
 *
 * Extension contexts connect over a WebSocket. Each build is then either
 * handed to the pages that can apply it on their own, or turned into a
 * request to reload the whole extension.
 */
export class ReloadServer {
  private readonly options: ReloadServerOptions;

  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_SIZE });

  private servers: Server[] = [];

  private readonly clients = new Set<Client>();

  /** Position of each known build in the session, by hash. */
  private readonly builds = new Map<string, number>();

  private sequence = 0;

  /** Position of the last build that required reloading the extension. */
  private lastExtensionChange = 0;

  /** The latest build, unless it failed. */
  private current: string | undefined;

  /** Tabs to reload when an extension is back from reloading, by instance. */
  private readonly pendingTabs = new Map<string, PendingTabs>();

  /**
   * Position of the build an instance was last known to be level with:
   * because its background connected running it, or because it said it was
   * reloading the extension. The hash of what a context runs is not enough
   * to tell: it stays the same through a change to a file that is only
   * copied, such as the manifest.
   */
  private readonly levelWith = new Map<string, number>();

  private lastReload = 0;

  /** A reload of the extension that could not be asked for while the build was failing. */
  private reloadOwed = false;

  private reloadTimer: NodeJS.Timeout | undefined;

  constructor(options: ReloadServerOptions) {
    this.options = options;
  }

  /** Starts listening, and resolves with the port that ended up being used. */
  public async listen(): Promise<number> {
    const { port, strictPort } = this.options;
    // Port 0 lets the system pick, which can be retried like any other.
    const attempts = strictPort && port !== 0 ? 1 : PORT_ATTEMPTS;

    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        return await this.listenOn(port === 0 ? 0 : port + attempt);
      } catch (error) {
        if (!isCode(error, 'EADDRINUSE', 'EACCES')) {
          throw error;
        }
      }
    }

    throw new Error(
      attempts === 1
        ? `[webpack-ext-reloader] Port ${port} is already in use. Stop what is using it, or set the \`port\` option to another one.`
        : `[webpack-ext-reloader] Could not find a free port, starting from ${port}. Set the \`port\` option to a free one.`,
    );
  }

  public async close(): Promise<void> {
    clearTimeout(this.reloadTimer);

    // Includes the connections that never introduced themselves.
    for (const socket of this.sockets.clients) {
      socket.terminate();
    }
    this.clients.clear();

    const servers = this.servers;
    this.servers = [];
    await Promise.all(servers.map(closeServer));
  }

  /** A build succeeded. */
  public publish({ hash, change }: Build): void {
    this.sequence += 1;
    this.current = hash;
    this.remember(hash);

    // What connected while the build was failing may be running the broken
    // build, which webpack writes all the same. It gets compared with this
    // one whatever this one changes, unless the extension is reloaded anyway.
    const late = [...this.clients].filter(({ unsynchronised }) => unsynchronised);
    for (const client of late) {
      client.unsynchronised = false;
    }
    const catchUp = () => late.forEach((client) => this.synchronise(client));

    switch (change.kind) {
      case 'initial':
        // Whatever connected before the first build finished may be running
        // the result of an earlier session.
        this.lastExtensionChange = this.sequence;
        for (const client of this.clients) {
          this.synchronise(client);
        }
        break;

      case 'extension':
        this.lastExtensionChange = this.sequence;
        this.scheduleReload();
        break;

      case 'pages': {
        // Reloading the extension brings its pages up to date as well.
        if (this.reloadOwed) {
          this.scheduleReload();
          break;
        }

        catchUp();
        const pages = [...this.clients].filter((client) => client.role === 'page' && !late.includes(client));

        if (pages.length > 0) {
          this.options.logger.info(
            `Updating the extension pages (${[...change.entries, ...change.assets].join(', ')})`,
          );
        }
        for (const page of pages) {
          const { entries, assets, stylesOnly } = change;
          this.send(page, { type: 'update', hash, entries, assets, stylesOnly });
        }
        break;
      }

      case 'none':
        if (this.reloadOwed) {
          this.scheduleReload();
        } else {
          catchUp();
        }
        break;
    }
  }

  /** A build failed: the extension keeps running what it has, and is told why. */
  public fail(errors: string[]): void {
    this.current = undefined;

    for (const client of this.clients) {
      this.send(client, { type: 'errors', errors });
    }
  }

  private remember(hash: string): void {
    // Re-inserting moves the hash to the end, so that the oldest come first.
    this.builds.delete(hash);
    this.builds.set(hash, this.sequence);

    if (this.builds.size > HISTORY_SIZE) {
      for (const oldest of this.builds.keys()) {
        this.builds.delete(oldest);
        break;
      }
    }
  }

  /** Whether the build a context runs predates a change that requires reloading the extension. */
  private runsOutdatedBuild(hash: string): boolean {
    const position = this.builds.get(hash);

    // An unknown build comes from another session, or from another directory.
    return position === undefined || position < this.lastExtensionChange;
  }

  /** Brings a context that has just connected, or that connected before the first build, up to date. */
  private synchronise(client: Client): void {
    const current = this.current;

    // While a build is failing there is nothing good to catch up with.
    client.unsynchronised = current === undefined;
    if (current === undefined) {
      return;
    }

    this.handOverTabs(client);

    if (client.role === 'background') {
      const outdated = this.runsOutdatedBuild(client.hash);
      const level = this.levelWith.get(client.instance);

      if (outdated && level === this.sequence) {
        // It reloaded for this very build and still does not run it. Asking
        // again would go on until the browser disables the extension.
        this.options.logger.warn(
          `The extension in ${client.browser} still runs an older build after reloading. Is it loaded from the directory webpack writes to?`,
        );
      } else if (outdated || (level !== undefined && level < this.lastExtensionChange)) {
        // The second case is an extension that was not connected when
        // something changed without changing the hash, and has not reloaded since.
        this.requestReload(client);
      } else {
        this.levelWith.set(client.instance, this.sequence);
      }
    } else if (client.hash !== current) {
      this.send(client, { type: 'update', hash: current, entries: null, assets: [], stylesOnly: false });
    }
  }

  /** Gives the tabs an extension reported before reloading back to it, now that it has restarted. */
  private handOverTabs(client: Client): void {
    const pending = this.pendingTabs.get(client.instance);

    if (!pending) {
      return;
    }

    if (Date.now() > pending.expires) {
      this.pendingTabs.delete(client.instance);
      return;
    }

    if (pending.reportedBy === 'background') {
      // Several profiles of one browser cannot be told apart, so each
      // background that comes back gets the list: a tab can only be reloaded
      // from the profile it belongs to.
      if (client.role !== 'background') {
        return;
      }
    } else {
      this.pendingTabs.delete(client.instance);
    }

    if (pending.tabs.size > 0) {
      this.send(client, { type: 'reload-tabs', tabs: [...pending.tabs] });
    }
  }

  private scheduleReload(): void {
    const interval = this.options.reloadInterval ?? RELOAD_INTERVAL;
    const wait = this.lastReload + interval - Date.now();

    clearTimeout(this.reloadTimer);

    if (wait > 0) {
      this.reloadTimer = setTimeout(() => this.reloadExtensions(), wait);
    } else {
      this.reloadExtensions();
    }
  }

  private reloadExtensions(): void {
    // The build is failing: there is nothing good to reload into. The
    // reload is still due once a build succeeds, whatever that build changes.
    if (this.current === undefined) {
      this.reloadOwed = true;
      return;
    }

    this.reloadOwed = false;
    this.lastReload = Date.now();

    // The background reloads the extension, as it is the context that is
    // always there. Without one connected, any page can do it instead.
    const clients = [...this.clients];
    const backgrounds = clients.filter(({ role }) => role === 'background');
    const withBackground = new Set(backgrounds.map(({ instance }) => instance));
    const pages = new Map<string, Client>();

    for (const client of clients) {
      if (!withBackground.has(client.instance) && !pages.has(client.instance)) {
        pages.set(client.instance, client);
      }
    }

    const executors = [...backgrounds, ...pages.values()];

    if (executors.length === 0) {
      this.options.logger.info('The extension has to be reloaded, but is not connected. It will be once it connects.');
    }
    for (const executor of executors) {
      this.requestReload(executor);
    }
  }

  private requestReload(client: Client): void {
    if (this.current !== undefined) {
      this.send(client, { type: 'reload' });
    }
  }

  private send({ socket }: Client, message: ServerMessage): void {
    if (socket.readyState === socket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }

  private async listenOn(port: number): Promise<number> {
    const v4 = this.createServer();
    await listen(v4, port, LOOPBACK_V4);

    const address = v4.address();
    const actualPort = typeof address === 'object' && address ? address.port : port;

    // `localhost` may resolve to either loopback address in the browser.
    const v6 = this.createServer();
    try {
      await listen(v6, actualPort, LOOPBACK_V6);
    } catch (error) {
      if (isCode(error, 'EADDRINUSE', 'EACCES')) {
        await closeServer(v4);
        throw error;
      }
      // No IPv6 on this machine: the IPv4 address is all there is to reach.
      this.servers = [v4];
      return actualPort;
    }

    this.servers = [v4, v6];
    return actualPort;
  }

  private createServer(): Server {
    // Answers the probe the clients send before opening a WebSocket.
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
      response.end('webpack-ext-reloader');
    });

    server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      if (!isAllowedOrigin(request.headers.origin)) {
        // Destroyed once answered, so that a client that does not hang up cannot keep the process alive.
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n', () => socket.destroy());
        return;
      }

      this.sockets.handleUpgrade(request, socket, head, (webSocket) => this.accept(webSocket, request));
    });

    return server;
  }

  private accept(socket: WebSocket, request: IncomingMessage): void {
    const userAgent = request.headers['user-agent'];
    const browser = browserName(userAgent);
    const instance = `${request.headers.origin ?? ''}|${userAgent ?? ''}`;
    let client: Client | undefined;

    // Connections drop all the time while developing; none of it is worth a crash.
    socket.on('error', () => {});

    socket.on('close', () => {
      if (!client) {
        return;
      }
      this.clients.delete(client);

      // The context went away right after saying it would reload the
      // extension: its tabs can be claimed by whatever comes back.
      if (client.tabs && Date.now() - (client.reloadingSince ?? 0) < RELOAD_DEADLINE) {
        const pending = this.pendingTabs.get(client.instance);
        const merged = pending && pending.expires > Date.now() ? [...pending.tabs, ...client.tabs] : client.tabs;

        this.pendingTabs.set(client.instance, {
          tabs: new Set(merged),
          reportedBy: client.role,
          expires: Date.now() + PENDING_TABS_LIFETIME,
        });
      }
    });

    socket.on('message', (data) => {
      const message = readMessage(data);

      if (!message) {
        return;
      }

      if (message.type === 'hello') {
        if (client) {
          return;
        }
        client = { socket, role: message.role, hash: message.hash, instance, browser };
        this.clients.add(client);
        this.options.logger.log(`Connected to ${browser} (${message.role})`);
        this.synchronise(client);
        return;
      }

      if (!client) {
        return;
      }

      switch (message.type) {
        case 'role':
          this.options.onRole?.(message.entry, message.role);
          break;
        case 'reloading':
          client.tabs = message.tabs;
          client.reloadingSince = Date.now();
          this.levelWith.set(client.instance, this.sequence);
          this.options.logger.info(`Reloading the extension in ${browser}`);
          this.send(client, { type: 'reloading-ack' });
          break;
        case 'ping':
          break;
      }
    });
  }
}
