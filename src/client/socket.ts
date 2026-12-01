import type { ClientMessage, ServerMessage } from '../shared/protocol';
import { log } from './log';

const RETRY_MIN = 1_000;
const RETRY_MAX = 10_000;

/**
 * Chrome stops a service worker after 30 seconds without an event, and
 * counts the messages of a WebSocket as events (since Chrome 116). Talking
 * to the server more often than that keeps the worker, and so the
 * connection, alive for as long as the server is running.
 */
const KEEP_ALIVE_INTERVAL = 20_000;

export interface ConnectionOptions {
  port: number;
  keepAlive: boolean;
  /** Builds the first message of a connection. Called again each time it is re-established. */
  hello(): ClientMessage;
  onOpen?(): void;
  onMessage(message: ServerMessage): void;
}

export interface Connection {
  /** Sends a message if the connection is established, and drops it otherwise. */
  send(message: ClientMessage): void;
}

/**
 * Connects to the reload server, and keeps trying to for as long as the
 * context lives: the server may not be running yet, or may be restarted.
 */
export function connect({ port, keepAlive, hello, onOpen, onMessage }: ConnectionOptions): Connection {
  let socket: WebSocket | undefined;
  let retryDelay = RETRY_MIN;
  let keepAliveTimer: ReturnType<typeof setInterval> | undefined;

  const send = (message: ClientMessage) => {
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  };

  const retry = () => {
    setTimeout(() => void open(), retryDelay);
    retryDelay = Math.min(retryDelay * 2, RETRY_MAX);
  };

  /**
   * The browser reports a WebSocket that fails to connect as an error of the
   * extension, and nothing can catch it. A failed `fetch` can be caught, so
   * the server is probed with one first, and the WebSocket is only opened
   * once the server is known to be there.
   */
  const isServerUp = () =>
    fetch(`http://localhost:${port}/`, { mode: 'no-cors', cache: 'no-store' }).then(
      () => true,
      () => false,
    );

  async function open() {
    if (!(await isServerUp())) {
      retry();
      return;
    }

    const connecting = new WebSocket(`ws://localhost:${port}`);

    connecting.addEventListener('open', () => {
      socket = connecting;
      retryDelay = RETRY_MIN;
      send(hello());
      onOpen?.();

      if (keepAlive) {
        keepAliveTimer = setInterval(() => send({ type: 'ping' }), KEEP_ALIVE_INTERVAL);
      }

      log.info('Connected, watching for changes');
    });

    connecting.addEventListener('message', (event) => {
      let message: ServerMessage;

      try {
        message = JSON.parse(String(event.data)) as ServerMessage;
      } catch {
        return;
      }

      onMessage(message);
    });

    // Also fires when the connection could not be established at all.
    connecting.addEventListener('close', () => {
      clearInterval(keepAliveTimer);

      if (socket === connecting) {
        socket = undefined;
        log.info('Disconnected from the reload server, waiting for it to come back');
      }

      retry();
    });
  }

  void open();

  return { send };
}
