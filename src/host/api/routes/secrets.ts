/**
 * Secret Routes - Secret key listing (NO VALUES via HTTP!)
 */

import { Router, Request, Response } from '../../http/router';
import type { RouteContext } from './index';

export function createSecretRoutes(router: Router, ctx: RouteContext): void {
  // Get secret keys for server (NO VALUES!)
  router.get('/api/secrets/:serverId', async (req: Request, res: Response) => {
    try {
      const { serverId } = req.params;

      const keys = await ctx.secretStore.getSecretKeys(serverId);

      res.json({
        success: true,
        keys,
        message: 'Secret values are not exposed via HTTP. Use the MCP Manager app to manage secrets.',
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  // Get all secret keys (global + workspace merged)
  router.get('/api/secrets/:serverId/all', async (req: Request, res: Response) => {
    try {
      const { serverId } = req.params;

      const allKeys = await ctx.secretStore.getSecretKeys(serverId);

      // Источник у всех один: разделение на global/workspace убрано вместе с
      // самими workspace. Поле оставлено, чтобы не менять форму ответа.
      const keysWithSource = allKeys.map((key) => ({ key, source: 'global' }));

      res.json({
        success: true,
        keys: keysWithSource,
        message: 'Secret values are not exposed via HTTP. Use the MCP Manager app to manage secrets.',
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });
}
