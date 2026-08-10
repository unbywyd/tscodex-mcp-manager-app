/**
 * Session Routes — учёт подключённых клиентов.
 *
 * Клиент (Claude Code, Cursor, VS Code) представляется при запуске, шлёт
 * heartbeat и отключается при выходе. Приложение показывает список: кто
 * подключён и к какому проекту.
 *
 * Workspace здесь больше не создаётся. Раньше каждое подключение заводило
 * запись — их накапливались десятки, пустых и никому не нужных. Путь к проекту
 * остаётся при сессии: он нужен только чтобы показать человеку, откуда
 * подключились.
 */

import { Router, Request, Response } from '../../http/router';
import type { RouteContext } from './index';
import type { ClientType } from '../../../shared/types';
import { DEFAULT_HOST_PORT } from '../../../shared/types';

export function createSessionRoutes(router: Router, ctx: RouteContext): void {
  // Connect session (called by client on activation)
  router.post('/api/sessions/connect', async (req: Request, res: Response) => {
    try {
      const body = req.body as {
        projectRoot?: string;
        clientType?: ClientType;
        clientInstanceId?: string;
        /** Human-readable name of the client (e.g., "Cursor", "VS Code", "Claude Code") */
        sourceLabel?: string;
      };
      const { projectRoot, clientType, clientInstanceId } = body;

      if (!clientType || !clientInstanceId) {
        res.status(400).json({
          success: false,
          error: 'clientType and clientInstanceId are required',
        });
        return;
      }

      const session = ctx.sessionStore.create({
        projectRoot: projectRoot || '',
        clientType,
        clientInstanceId,
      });

      // Адреса всех серверов: какие из них подключать, решает сам клиент в
      // своём .mcp.json — приложение в этот выбор не вмешивается.
      const mcpServers: Record<string, string> = {};
      for (const server of ctx.serverStore.getAll()) {
        mcpServers[server.id] = `http://127.0.0.1:${DEFAULT_HOST_PORT}/mcp/${server.id}`;
      }

      ctx.sessionStore.updateEndpoints(session.sessionId, mcpServers);

      ctx.eventBus.emitAppEvent({
        type: 'session-connected',
        data: { sessionId: session.sessionId, clientType },
      });

      res.json({ success: true, sessionId: session.sessionId, mcpServers });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  // Ping session (heartbeat)
  router.post('/api/sessions/ping', async (req: Request, res: Response) => {
    try {
      const { sessionId } = req.body as { sessionId?: string };

      if (!sessionId) {
        res.status(400).json({ success: false, error: 'sessionId is required' });
        return;
      }

      const ok = ctx.sessionStore.ping(sessionId);
      if (!ok) {
        res.status(404).json({ success: false, error: 'Session not found' });
        return;
      }

      res.json({ success: true });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  // Disconnect session
  router.post('/api/sessions/disconnect', async (req: Request, res: Response) => {
    try {
      const { sessionId } = req.body as { sessionId?: string };

      if (!sessionId) {
        res.status(400).json({ success: false, error: 'sessionId is required' });
        return;
      }

      ctx.sessionStore.delete(sessionId);

      ctx.eventBus.emitAppEvent({
        type: 'session-disconnected',
        data: { sessionId },
      });

      res.json({ success: true });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  // List active sessions
  router.get('/api/sessions', async (_req: Request, res: Response) => {
    try {
      res.json({ success: true, sessions: ctx.sessionStore.getAll() });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });
}
