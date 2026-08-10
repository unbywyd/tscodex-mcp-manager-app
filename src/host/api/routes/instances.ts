/**
 * Instance Routes - Server instance lifecycle management
 *
 * Экземпляр у сервера один. Раньше он заводился на каждый workspace, и почти
 * каждая ручка здесь начиналась с поиска «а в каком же workspace он запущен» —
 * вместе с workspace ушли и эти обходные пути.
 */

import { Router, Request, Response } from '../../http/router';
import type { RouteContext } from './index';

export function createInstanceRoutes(router: Router, ctx: RouteContext): void {
  // List all running instances
  router.get('/api/instances', async (_req: Request, res: Response) => {
    try {
      res.json({ success: true, instances: ctx.processManager.getAllInstances() });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  // Start server instance
  router.post('/api/instances/start', async (req: Request, res: Response) => {
    try {
      const { serverId } = req.body as { serverId?: string };

      if (!serverId) {
        res.status(400).json({ success: false, error: 'serverId is required' });
        return;
      }

      const server = await ctx.serverStore.get(serverId);
      if (!server) {
        res.status(404).json({ success: false, error: 'Server not found' });
        return;
      }

      const instance = await ctx.processManager.start(
        serverId,
        undefined,
        server.defaultConfig || {}
      );

      res.json({ success: true, instance });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  // Stop server instance
  router.post('/api/instances/stop', async (req: Request, res: Response) => {
    try {
      const { serverId } = req.body as { serverId?: string };

      if (!serverId) {
        res.status(400).json({ success: false, error: 'serverId is required' });
        return;
      }

      if (!ctx.processManager.getInstance(serverId)) {
        res.status(404).json({
          success: false,
          error: `No running instance found for server ${serverId}`,
        });
        return;
      }

      await ctx.processManager.stop(serverId);
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  // Restart all running server instances
  router.post('/api/instances/restart-all', async (_req: Request, res: Response) => {
    try {
      const running = ctx.processManager
        .getAllInstances()
        .filter((i) => i.status === 'running');

      const results: { serverId: string; success: boolean; error?: string }[] = [];

      for (const instance of running) {
        try {
          const server = await ctx.serverStore.get(instance.serverId);
          if (!server) {
            results.push({
              serverId: instance.serverId,
              success: false,
              error: 'Server not found',
            });
            continue;
          }

          await ctx.processManager.restart(
            instance.serverId,
            undefined,
            server.defaultConfig || {}
          );

          results.push({ serverId: instance.serverId, success: true });
        } catch (error) {
          results.push({
            serverId: instance.serverId,
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error',
          });
        }
      }

      res.json({
        success: true,
        restarted: results.filter((r) => r.success).length,
        failed: results.filter((r) => !r.success).length,
        results,
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  // Restart server instance
  router.post('/api/instances/restart', async (req: Request, res: Response) => {
    try {
      const { serverId } = req.body as { serverId?: string };

      if (!serverId) {
        res.status(400).json({ success: false, error: 'serverId is required' });
        return;
      }

      const server = await ctx.serverStore.get(serverId);
      if (!server) {
        res.status(404).json({ success: false, error: 'Server not found' });
        return;
      }

      const instance = await ctx.processManager.restart(
        serverId,
        undefined,
        server.defaultConfig || {}
      );

      res.json({ success: true, instance });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  // Get instance status
  router.get('/api/instances/:serverId', async (req: Request, res: Response) => {
    try {
      const instance = ctx.processManager.getInstance(req.params.serverId);

      if (!instance) {
        res.json({ success: true, instance: null });
        return;
      }

      res.json({ success: true, instance });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  // Proxy health check to running instance (avoids CORS issues)
  router.get('/api/instances/:serverId/health', async (req: Request, res: Response) => {
    try {
      const instance = ctx.processManager.getInstance(req.params.serverId);

      // У stdio-серверов порта нет — здоровье видно по статусу экземпляра,
      // отдельного эндпоинта у них не бывает.
      if (!instance) {
        res.status(404).json({ success: false, error: 'Instance not found' });
        return;
      }

      if (!instance.port) {
        res.json({ success: true, status: instance.status });
        return;
      }

      const healthResponse = await fetch(`http://127.0.0.1:${instance.port}/health`, {
        signal: AbortSignal.timeout(5000),
      });

      if (healthResponse.ok) {
        // json() возвращает unknown — спред от него запрещён, а что именно
        // отдаёт сервер в /health, мы не контролируем.
        const data = (await healthResponse.json()) as Record<string, unknown>;
        res.json({ success: true, ...data });
      } else {
        res.status(healthResponse.status).json({
          success: false,
          error: 'Health check failed',
        });
      }
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  // Proxy metadata request to running instance (avoids CORS issues)
  router.get('/api/instances/:serverId/metadata', async (req: Request, res: Response) => {
    try {
      const instance = ctx.processManager.getInstance(req.params.serverId);

      if (!instance || !instance.port) {
        res.status(404).json({
          success: false,
          error: 'Instance not found or not running',
        });
        return;
      }

      // Два адреса: старые сборки отдают метаданные на /metadata, новые — на
      // /gateway/metadata. Пробуем оба, чтобы не ломать уже собранные серверы.
      let data: unknown = null;
      for (const path of ['/gateway/metadata', '/metadata']) {
        try {
          const response = await fetch(`http://127.0.0.1:${instance.port}${path}`, {
            signal: AbortSignal.timeout(5000),
          });
          if (response.ok) {
            data = await response.json();
            break;
          }
        } catch {
          // пробуем следующий
        }
      }

      if (data) {
        res.json({ success: true, ...(data as Record<string, unknown>) });
      } else {
        res.status(404).json({
          success: false,
          error: 'Could not fetch metadata from server',
        });
      }
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });
}
