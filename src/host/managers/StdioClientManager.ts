/**
 * StdioClientManager — соединения со stdio-серверами.
 *
 * stdio это транспорт по умолчанию в спецификации MCP: сервер запускается как
 * процесс и общается через stdin/stdout. Так написана вся публичная экосистема
 * (@modelcontextprotocol/server-filesystem и прочие), и такой сервер ничего не
 * знает о менеджере — ни порта, ни /health от него требовать нельзя.
 *
 * Процессом здесь управляет сам SDK: StdioClientTransport спавнит команду и
 * закрывает её при close(). Поэтому stdio-серверы не проходят через spawn в
 * ProcessManager — тот выделяет порты и ждёт health-check, чего здесь нет.
 *
 * Через шлюз сообщения идут насквозь, без разбора: клиент прислал JSON-RPC —
 * мы отдали его серверу и вернули ответ. Своего Client поверх транспорта не
 * держим намеренно: он занял бы onmessage себе, и перехватить ответы для
 * проксирования стало бы нечем.
 */

import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

export interface StdioConnection {
  transport: StdioClientTransport;
  /** Последние строки stderr — единственная диагностика, когда сервер молчит. */
  stderr: string[];
}

/** Сколько строк stderr держим: на разбор падения хватает, память не течёт. */
const STDERR_LIMIT = 50;

/** Сколько ждём ответ сервера, прежде чем считать запрос потерянным. */
const REQUEST_TIMEOUT = 30_000;

interface Pending {
  resolve: (message: JSONRPCMessage) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export class StdioClientManager {
  private connections = new Map<string, StdioConnection>();
  /** Ожидающие ответа запросы, по id из JSON-RPC. */
  private pending = new Map<string, Map<string | number, Pending>>();

  isConnected(serverId: string): boolean {
    return this.connections.has(serverId);
  }

  get(serverId: string): StdioConnection | undefined {
    return this.connections.get(serverId);
  }

  async connect(
    serverId: string,
    command: string,
    args: string[],
    env: Record<string, string>,
    cwd?: string
  ): Promise<StdioConnection> {
    const key = serverId;

    const existing = this.connections.get(key);
    if (existing) return existing;

    const stderr: string[] = [];

    const transport = new StdioClientTransport({
      command,
      args,
      env,
      cwd,
      // 'pipe' вместо наследования: иначе диагностика сервера уходит в консоль
      // приложения, где её никто не увидит.
      stderr: 'pipe',
    });

    const waiters = new Map<string | number, Pending>();
    this.pending.set(key, waiters);

    transport.onmessage = (message: JSONRPCMessage) => {
      const id = (message as { id?: string | number }).id;
      if (id === undefined) return; // уведомление — ответа никто не ждёт

      const waiter = waiters.get(id);
      if (!waiter) return;

      waiters.delete(id);
      clearTimeout(waiter.timer);
      waiter.resolve(message);
    };

    transport.onclose = () => {
      // Сервер умер — висящие запросы никогда не дождутся ответа.
      for (const [, waiter] of waiters) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error('Server connection closed'));
      }
      waiters.clear();
      this.connections.delete(key);
      this.pending.delete(key);
    };

    const connection: StdioConnection = { transport, stderr };
    this.connections.set(key, connection);

    try {
      await transport.start();
    } catch (error) {
      this.connections.delete(key);
      this.pending.delete(key);
      await transport.close().catch(() => {});
      throw error;
    }

    transport.stderr?.on('data', (chunk: Buffer) => {
      const lines = chunk.toString().split('\n').filter(Boolean);
      stderr.push(...lines);
      if (stderr.length > STDERR_LIMIT) stderr.splice(0, stderr.length - STDERR_LIMIT);
    });

    return connection;
  }

  /**
   * Передать серверу JSON-RPC от клиента и вернуть его ответ.
   *
   * Уведомления (без id) ответа не имеют — возвращаем null, шлюз отвечает 202.
   */
  async request(serverId: string, message: JSONRPCMessage): Promise<JSONRPCMessage | null> {
    const key = serverId;
    const connection = this.connections.get(key);
    const waiters = this.pending.get(key);

    if (!connection || !waiters) {
      throw new Error('Server is not connected');
    }

    const id = (message as { id?: string | number }).id;

    if (id === undefined) {
      await connection.transport.send(message);
      return null;
    }

    return new Promise<JSONRPCMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(id);
        const tail = connection.stderr.slice(-5).join('\n');
        reject(
          new Error(tail ? `Request timed out\n\nServer output:\n${tail}` : 'Request timed out')
        );
      }, REQUEST_TIMEOUT);

      waiters.set(id, { resolve, reject, timer });

      connection.transport.send(message).catch((error: Error) => {
        waiters.delete(id);
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  async disconnect(serverId: string): Promise<void> {
    const key = serverId;
    const connection = this.connections.get(key);
    if (!connection) return;

    this.connections.delete(key);
    this.pending.delete(key);
    await connection.transport.close().catch(() => {});
  }

  async disconnectAll(): Promise<void> {
    await Promise.all(
      [...this.connections.keys()].map((serverId) => this.disconnect(serverId))
    );
  }
}
