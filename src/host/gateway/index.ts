/**
 * MCP Gateway — единая точка входа для клиентов.
 *
 * Адрес сервера: /mcp/:serverId. Раньше в пути был ещё и workspace, но
 * настройка одного сервера отдельно под каждый проект дублировала .mcp.json,
 * который клиенты и так читают, — и никто ею не пользовался.
 */

import { Router, Request, Response } from '../http/router';
import type { ServerStore } from '../stores/ServerStore';
import type { SessionStore } from '../stores/SessionStore';
import type { ProcessManager } from '../managers/ProcessManager';
import { DEFAULT_MCP_PATH } from '../../shared/types';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

export interface GatewayContext {
  serverStore: ServerStore;
  sessionStore: SessionStore;
  processManager: ProcessManager;
}

export function setupGateway(router: Router, ctx: GatewayContext): void {
  router.post('/mcp/:serverId', (req, res) => handleGatewayRequest(req, res, ctx, ''));
  router.get('/mcp/:serverId', (req, res) => handleGatewayRequest(req, res, ctx, ''));

  router.get('/mcp/:serverId/health', async (req: Request, res: Response) => {
    const { serverId } = req.params;
    const instance = ctx.processManager.getInstance(serverId);

    if (!instance) {
      res.json({ status: 'stopped', serverId });
      return;
    }

    res.json({
      status: instance.status,
      serverId,
      port: instance.port,
      pid: instance.pid,
    });
  });
}

async function handleGatewayRequest(
  req: Request,
  res: Response,
  ctx: GatewayContext,
  subPath: string
): Promise<void> {
  const { serverId } = req.params;

  try {
    const server = await ctx.serverStore.get(serverId);
    if (!server) {
      res.status(404).json({ error: 'Server not found', serverId });
      return;
    }

    // Запускать по запросу не будем: сервер поднимает человек, а молчаливый
    // старт скрыл бы от него, что и когда работает.
    const instance = ctx.processManager.getInstance(serverId);

    if (!instance || instance.status !== 'running') {
      res.status(503).json({
        error: 'Server is not running',
        message: 'Please start the server manually in MCP Manager',
        serverId,
      });
      return;
    }

    // stdio: сообщение уходит серверу через транспорт SDK, без HTTP. Клиент
    // разницы не видит — адрес шлюза и формат JSON-RPC те же.
    if (ctx.processManager.stdio.isConnected(serverId)) {
      try {
        const reply = await ctx.processManager.stdio.request(
          serverId,
          req.body as JSONRPCMessage
        );
        // Уведомление — отвечать нечем, но и ошибки нет.
        if (reply === null) {
          res.status(202).end();
          return;
        }
        res.json(reply);
      } catch (error) {
        res.status(502).json({
          error: 'Bad gateway',
          message: error instanceof Error ? error.message : 'Unknown error',
          serverId,
        });
      }
      return;
    }

    if (!instance.port) {
      res.status(503).json({ error: 'Server port not available', serverId });
      return;
    }

    const targetUrl = `http://127.0.0.1:${instance.port}${DEFAULT_MCP_PATH}${subPath}`;

    try {
      const response = await fetch(targetUrl, {
        method: req.method || 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-MCP-Server-Id': serverId,
        },
        body: ['POST', 'PUT', 'PATCH'].includes(req.method || '')
          ? JSON.stringify(req.body)
          : undefined,
        signal: AbortSignal.timeout(30000),
      });

      const contentType = response.headers.get('content-type');
      if (contentType) {
        res.setHeader('Content-Type', contentType);
      }

      if (contentType?.includes('application/json')) {
        const data = await response.json();
        res.status(response.status).json(data);
      } else {
        const text = await response.text();
        res.status(response.status).send(text);
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') {
        res.status(504).json({
          error: 'Gateway timeout',
          message: 'Request to MCP server timed out',
          serverId,
        });
        return;
      }

      res.status(502).json({
        error: 'Bad gateway',
        message: error instanceof Error ? error.message : 'Unknown error',
        serverId,
      });
    }
  } catch (error) {
    console.error('Gateway error:', error);
    res.status(500).json({
      error: 'Internal gateway error',
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }
}
