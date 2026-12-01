import WebSocket from 'ws';
import type { ClientMessage, ServerMessage, SocketRole } from '../../dist/shared/protocol.js';
import { withTimeout } from './wait.mts';

export const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const ORIGIN = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';

export interface FakeContext {
  /** Everything the server sent, in order. */
  received: ServerMessage[];
  send(message: ClientMessage): void;
  /** Resolves with the next message of a type, including one already received. */
  next<Type extends ServerMessage['type']>(type: Type): Promise<Extract<ServerMessage, { type: Type }>>;
  close(): Promise<void>;
}

export interface ContextOptions {
  role?: SocketRole;
  hash?: string;
  origin?: string;
  userAgent?: string;
}

/** Connects to a reload server the way a context of an extension does. */
export async function connectContext(port: number, options: ContextOptions = {}): Promise<FakeContext> {
  const { role = 'background', hash = '', origin = ORIGIN, userAgent = CHROME } = options;
  const socket = new WebSocket(`ws://localhost:${port}`, { headers: { 'User-Agent': userAgent }, origin });

  const received: ServerMessage[] = [];
  const consumed = new Set<ServerMessage>();
  const waiting = new Set<() => void>();

  socket.on('message', (data) => {
    received.push(JSON.parse(data.toString()) as ServerMessage);
    for (const check of [...waiting]) check();
  });

  await withTimeout(
    new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', reject);
    }),
    'the connection to open',
  );

  const send = (message: ClientMessage) => socket.send(JSON.stringify(message));
  send({ type: 'hello', role, hash });

  return {
    received,
    send,
    next(type) {
      type Message = Extract<ServerMessage, { type: typeof type }>;

      return withTimeout(
        new Promise<Message>((resolve) => {
          const check = () => {
            const message = received.find((item) => item.type === type && !consumed.has(item));
            if (message) {
              consumed.add(message);
              waiting.delete(check);
              resolve(message as Message);
            }
          };
          waiting.add(check);
          check();
        }),
        `a "${type}" message`,
      );
    },
    close() {
      return new Promise((resolve) => {
        if (socket.readyState === WebSocket.CLOSED) {
          resolve();
          return;
        }
        socket.once('close', () => resolve());
        socket.close();
      });
    },
  };
}

/** A logger that records what it is given, in place of webpack's. */
export function createLogger() {
  const messages: Array<{ level: 'info' | 'warn' | 'log'; message: string }> = [];

  return {
    messages,
    info: (message: string) => void messages.push({ level: 'info', message }),
    warn: (message: string) => void messages.push({ level: 'warn', message }),
    log: (message: string) => void messages.push({ level: 'log', message }),
  };
}
