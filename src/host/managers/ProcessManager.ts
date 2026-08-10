/**
 * ProcessManager - MCP server process lifecycle management
 */

import { spawn, ChildProcess, exec } from 'child_process';
import { EventBus } from './EventBus';
import { PortManager } from './PortManager';
import { ServerStore } from '../stores/ServerStore';
import { SecretStore } from '../stores/SecretStore';
import type { AIAgent } from '../ai/AIAgent';
import { getSpawnCommand, delay } from '../../shared/utils';
import { StdioClientManager } from './StdioClientManager';
import {
  ServerInstance,
  ServerStatus,
  ServerPermissions,
  EnvPermissions,
  ContextPermissions,
  SecretsPermissions,
  HEALTH_CHECK_TIMEOUT,
  HEALTH_CHECK_INTERVAL,
  HEALTH_CHECK_MAX_ATTEMPTS,
  DEFAULT_MCP_PATH,
  DEFAULT_SERVER_PERMISSIONS,
} from '../../shared/types';

interface ProcessInfo {
  process: ChildProcess;
  instance: ServerInstance;
  stopping: boolean; // Flag to prevent auto-restart on intentional stop
}

const RESTART_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const MAX_RESTART_ATTEMPTS = 3;

/**
 * Подменяет системный `node` на бинарник Electron.
 *
 * Electron умеет исполнять обычный JS, если выставить ELECTRON_RUN_AS_NODE —
 * внутри него полноценный Node. Иначе приложение зависело бы от того, стоит ли
 * Node у пользователя, хотя носит его с собой.
 *
 * Раннеры пакетов (npx, pnpm dlx, bunx) подменить нельзя: они не просто
 * исполняют файл, а ставят пакеты. Для них Node в системе всё ещё нужен —
 * поэтому основным способом установки остаётся тип 'npm', который качает
 * пакет в папку приложения и запускается уже через entryPoint.
 */
function resolveNodeCommand(spawnCmd: { command: string; args: string[] }): {
  command: string;
  args: string[];
  extraEnv: Record<string, string>;
} {
  if (spawnCmd.command !== 'node') {
    return { ...spawnCmd, extraEnv: {} };
  }
  return {
    command: process.execPath,
    args: spawnCmd.args,
    extraEnv: { ELECTRON_RUN_AS_NODE: '1' },
  };
}

export class ProcessManager {
  private processes: Map<string, ProcessInfo> = new Map();
  private aiAgent: AIAgent | null = null;

  /** Соединения со stdio-серверами: у них нет порта, процессом рулит SDK. */
  readonly stdio = new StdioClientManager();
  /** Их состояния — отдельно: в this.processes их нет, там только spawn-процессы. */
  private stdioInstances = new Map<string, ServerInstance>();

  constructor(
    private portManager: PortManager,
    private eventBus: EventBus,
    private serverStore: ServerStore,
    private secretStore: SecretStore
  ) {}

  /**
   * Set AI Agent reference (for proxy token generation)
   */
  setAIAgent(agent: AIAgent): void {
    this.aiAgent = agent;
  }

  /**
   * Права сервера. Переопределений на проект больше нет — их настраивали бы
   * заново в каждой папке, чего никто не делал.
   */
  private async getEffectivePermissions(
    serverId: string
  ): Promise<ServerPermissions | undefined> {
    const server = await this.serverStore.get(serverId);
    if (!server) return undefined;

    // Не заданы — вызывающий возьмёт безопасный набор, см. buildEnvironment.
    return server.permissions;
  }

  /**
   * Merge permission overrides onto base permissions
   */
  private mergePermissions(
    base: ServerPermissions,
    override: Partial<ServerPermissions>
  ): ServerPermissions {
    return {
      env: override.env ? { ...base.env, ...override.env } : base.env,
      context: override.context ? { ...base.context, ...override.context } : base.context,
      secrets: override.secrets || base.secrets,
    };
  }

  /**
   * Generate unique key for server instance
   */
  // Экземпляр у сервера один: разбиение по workspace убрано вместе с самими
  // workspace — один и тот же сервер не нужно держать запущенным по разу на
  // каждый открытый проект.
  private getKey(serverId: string): string {
    return serverId;
  }

  /**
   * Start a server instance
   */
  async start(
    serverId: string,
    projectRoot?: string,
    configOverride?: Record<string, unknown>
  ): Promise<ServerInstance> {
    const key = this.getKey(serverId);

    // Check if already running
    const existing = this.processes.get(key);
    if (existing && existing.instance.status === 'running') {
      return existing.instance;
    }

    // Get server template
    const server = await this.serverStore.get(serverId);
    if (!server) {
      throw new Error(`Server not found: ${serverId}`);
    }

    // stdio — транспорт по умолчанию: порт ему не нужен, а health-эндпоинта у
    // стандартного сервера нет. Выделять порт до проверки транспорта нельзя —
    // он остался бы занятым.
    const isStdio = (server.transport ?? 'stdio') === 'stdio';

    const port = isStdio ? undefined : await this.portManager.allocate(key);

    // Create instance - preserve restart attempts from previous instance if exists
    const instance: ServerInstance = {
      serverId,
      status: 'starting',
      port,
      restartAttempts: existing?.instance.restartAttempts ?? 0,
      firstStartAt: existing?.instance.firstStartAt ?? Date.now(),
    };

    // Emit starting event
    this.eventBus.emitServerEvent({
      type: 'server-starting',
      serverId,
    });

    try {
      // Get spawn command
      const raw = getSpawnCommand(
        server.installType,
        server.packageName,
        server.packageVersion,
        server.localPath,
        server.entryPoint
      );
      const { command, args, extraEnv } = resolveNodeCommand(raw);

      // Get user profile for MCP_AUTH_TOKEN
      const userProfile = await this.secretStore.getProfile();

      // Get effective permissions (global + workspace override)
      const permissions = await this.getEffectivePermissions(serverId);

      // Build environment variables with permission-based filtering
      const env = await this.buildEnvironment(
        serverId,
        port,
        projectRoot,
        server.defaultConfig,
        configOverride,
        userProfile,
        permissions
      );

      // stdio: процесс запускает и держит сам SDK. Нам остаётся сохранить
      // соединение — через него шлюз потом и ходит.
      if (isStdio) {
        const connection = await this.stdio.connect(
          serverId,
          command,
          args,
          { ...env, ...extraEnv } as Record<string, string>,
          projectRoot
        );

        instance.pid = connection.transport.pid ?? undefined;
        instance.status = 'running';
        instance.restartAttempts = 0;
        instance.firstStartAt = Date.now();

        this.stdioInstances.set(key, instance);

        this.eventBus.emitServerEvent({
          type: 'server-started',
          serverId,
          data: {},
        });

        return instance;
      }

      // Spawn process
      const proc = spawn(command, args, {
        env: { ...env, ...extraEnv },
        cwd: projectRoot || process.cwd(),
        stdio: ['pipe', 'pipe', 'pipe'],
        // shell нужен только раннерам: на Windows npx и pnpm — это .cmd, без
        // оболочки они не запускаются. Для прямого пути к бинарнику оболочка,
        // наоборот, вредна — путь с пробелами («Program Files») разъедется на
        // аргументы.
        shell: process.platform === 'win32' && command !== process.execPath,
      });

      instance.pid = proc.pid;

      // Store process info
      this.processes.set(key, { process: proc, instance, stopping: false });

      // Setup process handlers
      this.setupProcessHandlers(key, proc, instance);

      // Сюда попадаем только для http-транспорта, где порт выделен выше.
      // Проверка явная, а не «!»: молчаливое падение в рантайме хуже.
      if (port === undefined) {
        throw new Error(`No port allocated for HTTP server ${serverId}`);
      }
      await this.waitForHealth(port, instance);

      // Update status
      instance.status = 'running';
      // Reset restart attempts on successful start
      instance.restartAttempts = 0;
      instance.firstStartAt = Date.now();

      // Emit started event
      this.eventBus.emitServerEvent({
        type: 'server-started',
        serverId,
        data: { port },
      });

      return instance;
    } catch (error) {
      // Cleanup on failure
      instance.status = 'error';
      instance.lastError = error instanceof Error ? error.message : String(error);

      // Kill the process if it's still running (e.g., health check failed but process is alive)
      const info = this.processes.get(key);
      if (info?.process && !info.process.killed) {
        info.stopping = true; // Prevent auto-restart
        try {
          if (process.platform === 'win32') {
            if (info.process.pid) {
              await this.killProcessTree(info.process.pid);
            }
          } else {
            info.process.kill('SIGKILL');
          }
        } catch (killError) {
          console.error(`Failed to kill process on error cleanup:`, killError);
        }
      }

      this.portManager.release(key);
      // Keep the process info in map to track restart attempts
      // Only delete if we're not going to auto-restart
      if (info && instance.restartAttempts >= MAX_RESTART_ATTEMPTS) {
        this.processes.delete(key);
      }

      // Emit error event
      this.eventBus.emitServerEvent({
        type: 'server-error',
        serverId,
        data: { error: instance.lastError },
      });

      throw error;
    }
  }

  /**
   * Stop a server instance
   */
  async stop(serverId: string): Promise<void> {
    const key = this.getKey(serverId);

    // stdio-серверов нет в this.processes — их процессом владеет SDK. Без этой
    // ветки они бы никогда не останавливались и висели до выхода из приложения.
    if (this.stdio.isConnected(serverId)) {
      await this.stdio.disconnect(serverId);
      this.stdioInstances.delete(key);
      this.eventBus.emitServerEvent({
        type: 'server-stopped',
        serverId,
        data: {},
      });
      return;
    }

    const info = this.processes.get(key);

    if (!info) {
      return;
    }

    // Mark as intentionally stopping to prevent auto-restart
    info.stopping = true;

    const { process: proc, instance } = info;

    try {
      // Try graceful shutdown with process tree killing (cross-platform)
      if (proc.pid && !proc.killed) {
        await this.killProcessTree(proc.pid);
      }
    } catch (error) {
      console.error(`Error stopping process ${key}:`, error);
    } finally {
      // Cleanup
      this.portManager.release(key);
      this.processes.delete(key);

      // Emit stopped event
      this.eventBus.emitServerEvent({
        type: 'server-stopped',
        serverId: instance.serverId,
      });
    }
  }

  /**
   * Kill process tree (cross-platform)
   */
  private killProcessTree(pid: number): Promise<void> {
    return new Promise((resolve) => {
      if (process.platform === 'win32') {
        // Windows: /T kills the process tree, /F forces termination
        exec(`taskkill /PID ${pid} /T /F`, (error) => {
          if (error) {
            console.error(`taskkill error for PID ${pid}:`, error.message);
          }
          // Wait a bit for OS to fully release resources
          setTimeout(resolve, 500);
        });
      } else {
        // macOS/Linux: Kill process group using negative PID
        // First try graceful SIGTERM
        try {
          process.kill(-pid, 'SIGTERM');
        } catch (e) {
          // Process group may not exist, try killing just the process
          try {
            process.kill(pid, 'SIGTERM');
          } catch {
            // Process already dead
          }
        }

        // Wait for graceful shutdown, then force kill
        setTimeout(() => {
          try {
            process.kill(-pid, 'SIGKILL');
          } catch {
            try {
              process.kill(pid, 'SIGKILL');
            } catch {
              // Process already dead
            }
          }
          setTimeout(resolve, 500);
        }, 1000);
      }
    });
  }

  /**
   * Wait for port to become available
   */
  private async waitForPortRelease(port: number, maxWaitMs: number = 5000): Promise<boolean> {
    const startTime = Date.now();
    const checkInterval = 200;

    while (Date.now() - startTime < maxWaitMs) {
      try {
        // Try to connect to the port - if it fails, port is free
        await fetch(`http://127.0.0.1:${port}/health`, {
          signal: AbortSignal.timeout(100),
        });
        // Port still in use
        await delay(checkInterval);
      } catch {
        // Connection failed = port is free
        return true;
      }
    }

    console.warn(`Port ${port} still in use after ${maxWaitMs}ms`);
    return false;
  }

  /**
   * Restart a server instance
   */
  async restart(
    serverId: string,
    projectRoot?: string,
    configOverride?: Record<string, unknown>
  ): Promise<ServerInstance> {
    const key = this.getKey(serverId);
    const oldPort = this.portManager.getPort(key);

    await this.stop(serverId);

    // Wait for port to be released before restarting
    if (oldPort) {
      await this.waitForPortRelease(oldPort);
    }

    return this.start(serverId, projectRoot, configOverride);
  }

  /**
   * Stop all server instances
   */
  async stopAll(): Promise<void> {
    const keys = [
      ...new Set([...this.processes.keys(), ...this.stdioInstances.keys()]),
    ];
    await Promise.all(
      keys.map((key) => {
        return this.stop(key);
      })
    );
  }

  /**
   * Get server instance status
   */
  getInstance(serverId: string): ServerInstance | undefined {
    const key = this.getKey(serverId);
    return this.processes.get(key)?.instance ?? this.stdioInstances.get(key);
  }

  /**
   * Get all running instances
   */
  getAllInstances(): ServerInstance[] {
    return [
      ...Array.from(this.processes.values()).map((p) => p.instance),
      ...this.stdioInstances.values(),
    ];
  }

  /**
   * Check if a server is running
   */
  isRunning(serverId: string): boolean {
    const instance = this.getInstance(serverId);
    return instance?.status === 'running';
  }

  /**
   * Build environment variables for process with permission-based filtering
   */
  private async buildEnvironment(
    serverId: string,
    /** Не задан для stdio: там порта нет, и MCP_PORT сервер бы только запутал. */
    port: number | undefined,
    projectRoot?: string,
    defaultConfig?: Record<string, unknown>,
    configOverride?: Record<string, unknown>,
    userProfile?: { email: string; fullName: string } | null,
    permissions?: ServerPermissions
  ): Promise<NodeJS.ProcessEnv> {
    // Прав нет — берём безопасный набор, а не разрешительный. Раньше здесь
    // стоял LEGACY_SERVER_PERMISSIONS с secrets.mode='all': сервер, которому
    // права ещё не настроили, получал разом все ключи из хранилища.
    const effectivePermissions = permissions || DEFAULT_SERVER_PERMISSIONS;

    // Merge config
    const config = {
      ...defaultConfig,
      ...configOverride,
    };

    // 1. Build filtered system environment variables
    const filteredEnv = this.filterSystemEnv(effectivePermissions.env);

    // 2. Build context variables based on permissions
    const contextEnv = this.buildContextEnv(
      effectivePermissions.context,
      projectRoot,
      userProfile
    );

    // 3. Build secrets based on permissions
    const secretsEnv = await this.buildSecretsEnv(effectivePermissions.secrets, serverId);

    // Build final environment
    const env: NodeJS.ProcessEnv = {
      ...filteredEnv,
      ...contextEnv,
      ...secretsEnv,
      ...(port !== undefined
        ? { MCP_PORT: String(port), MCP_HOST: '127.0.0.1', MCP_PATH: DEFAULT_MCP_PATH }
        : {}),
      MCP_SERVER_ID: serverId,
      MCP_CONFIG: JSON.stringify(config),
      NODE_ENV: 'production',
    };

    // Build MCP_AUTH_TOKEN if user profile is allowed
    if (effectivePermissions.context.allowUserProfile && userProfile?.email) {
      const authPayload: Record<string, string> = {
        email: userProfile.email,
        fullName: userProfile.fullName || '',
      };

      // Add token from secrets if available and secrets are allowed
      if (secretsEnv['SECRET_MCP_AUTH_TOKEN']) {
        authPayload.token = String(secretsEnv['SECRET_MCP_AUTH_TOKEN']);
      }

      env.MCP_AUTH_TOKEN = JSON.stringify(authPayload);
    }

    return env;
  }

  /**
   * Get host port (default 4040)
   */
  private getHostPort(): number {
    // Import from types to avoid circular dependency
    return 4040; // DEFAULT_HOST_PORT
  }

  /**
   * Filter system environment variables based on permissions
   */
  private filterSystemEnv(envPerms: EnvPermissions): NodeJS.ProcessEnv {
    const result: NodeJS.ProcessEnv = {};

    // Check for legacy '*' wildcard - allow all
    if (envPerms.customAllowlist.includes('*')) {
      return { ...process.env };
    }

    // PATH variables
    if (envPerms.allowPath) {
      if (process.env.PATH) result.PATH = process.env.PATH;
      if (process.env.PATHEXT) result.PATHEXT = process.env.PATHEXT;
      // Windows-specific
      if (process.env.SystemRoot) result.SystemRoot = process.env.SystemRoot;
      if (process.env.SYSTEMROOT) result.SYSTEMROOT = process.env.SYSTEMROOT;
    }

    // Home directory variables
    if (envPerms.allowHome) {
      if (process.env.HOME) result.HOME = process.env.HOME;
      if (process.env.USERPROFILE) result.USERPROFILE = process.env.USERPROFILE;
      if (process.env.HOMEPATH) result.HOMEPATH = process.env.HOMEPATH;
      if (process.env.HOMEDRIVE) result.HOMEDRIVE = process.env.HOMEDRIVE;
    }

    // Language/locale variables
    if (envPerms.allowLang) {
      if (process.env.LANG) result.LANG = process.env.LANG;
      if (process.env.LANGUAGE) result.LANGUAGE = process.env.LANGUAGE;
      // Copy all LC_* variables
      for (const key of Object.keys(process.env)) {
        if (key.startsWith('LC_')) {
          result[key] = process.env[key];
        }
      }
    }

    // Temp directory variables
    if (envPerms.allowTemp) {
      if (process.env.TEMP) result.TEMP = process.env.TEMP;
      if (process.env.TMP) result.TMP = process.env.TMP;
      if (process.env.TMPDIR) result.TMPDIR = process.env.TMPDIR;
    }

    // Node.js variables
    if (envPerms.allowNode) {
      for (const key of Object.keys(process.env)) {
        if (key.startsWith('NODE_') || key.startsWith('npm_') || key.startsWith('NPM_')) {
          result[key] = process.env[key];
        }
      }
    }

    // Custom allowlist (specific variable names)
    for (const key of envPerms.customAllowlist) {
      if (key !== '*' && process.env[key]) {
        result[key] = process.env[key];
      }
    }

    return result;
  }

  /**
   * Build context environment variables based on permissions
   */
  private buildContextEnv(
    contextPerms: ContextPermissions,
    projectRoot?: string,
    userProfile?: { email: string; fullName: string } | null
  ): NodeJS.ProcessEnv {
    const result: NodeJS.ProcessEnv = {};

    if (contextPerms.allowProjectRoot && projectRoot) {
      result.MCP_PROJECT_ROOT = projectRoot;
    }


    // Note: MCP_AUTH_TOKEN is handled separately in buildEnvironment
    // based on allowUserProfile

    return result;
  }

  /**
   * Build secrets environment variables based on permissions
   */
  private async buildSecretsEnv(
    secretsPerms: SecretsPermissions,
    serverId: string
  ): Promise<Record<string, string>> {
    // No secrets mode
    if (secretsPerms.mode === 'none') {
      return {};
    }

    // Приоритет: общие секреты приложения перекрываются секретами сервера.
    const appGlobalSecrets = await this.secretStore.getSecrets('__app__');
    const serverGlobalSecrets = await this.secretStore.getSecrets(serverId);

    const allSecrets = {
      ...appGlobalSecrets,
      ...serverGlobalSecrets,
    };

    // All secrets mode
    if (secretsPerms.mode === 'all') {
      return allSecrets;
    }

    // Allowlist mode - only pass explicitly allowed secrets
    const result: Record<string, string> = {};
    for (const key of secretsPerms.allowlist) {
      if (allSecrets[key]) {
        result[key] = allSecrets[key];
      }
    }

    return result;
  }

  /**
   * Setup process event handlers
   */
  private setupProcessHandlers(
    key: string,
    proc: ChildProcess,
    instance: ServerInstance
  ): void {
    // Stdout logging
    proc.stdout?.on('data', (data: Buffer) => {
      const message = data.toString().trim();
      if (message) {
        this.eventBus.emitServerEvent({
          type: 'server-log',
          serverId: instance.serverId,
            data: { message, level: 'info' },
        });
      }
    });

    // Stderr logging
    proc.stderr?.on('data', (data: Buffer) => {
      const message = data.toString().trim();
      if (message) {
        this.eventBus.emitServerEvent({
          type: 'server-log',
          serverId: instance.serverId,
            data: { message, level: 'error' },
        });
      }
    });

    // Process exit
    proc.on('exit', (code, signal) => {

      const info = this.processes.get(key);
      if (info) {
        info.instance.status = 'stopped';

        // Check if we should auto-restart (only if not intentionally stopped)
        if (!info.stopping && code !== 0 && !signal) {
          this.handleCrash(key, info);
        }
      }
    });

    // Process error (spawn error, e.g., command not found)
    proc.on('error', (error) => {
      const info = this.processes.get(key);
      if (info) {
        info.instance.status = 'error';
        info.instance.lastError = error.message;

        this.eventBus.emitServerEvent({
          type: 'server-error',
          serverId: instance.serverId,
            data: { error: error.message },
        });
      }
    });
  }

  /**
   * Handle process crash with auto-restart logic
   */
  private async handleCrash(key: string, info: ProcessInfo): Promise<void> {
    const { instance } = info;
    const now = Date.now();

    // Reset restart count if outside window
    if (now - instance.firstStartAt > RESTART_WINDOW_MS) {
      instance.restartAttempts = 0;
      instance.firstStartAt = now;
    }

    // Increment restart attempts BEFORE checking limit
    instance.restartAttempts++;

    // Check restart limit
    if (instance.restartAttempts > MAX_RESTART_ATTEMPTS) {
      instance.status = 'error';
      instance.lastError = 'Exceeded restart attempts';

      // Clean up - don't try anymore
      this.portManager.release(key);
      this.processes.delete(key);

      this.eventBus.emitServerEvent({
        type: 'server-error',
        serverId: instance.serverId,
        data: { error: 'Exceeded restart attempts' },
      });
      return;
    }

    try {
      await delay(1000 * instance.restartAttempts); // Backoff

      // Check if server still exists before restarting
      const server = await this.serverStore.get(instance.serverId);
      if (!server) {
        this.portManager.release(key);
        this.processes.delete(key);
        return;
      }

      // Check if we've been stopped intentionally
      const currentInfo = this.processes.get(key);
      if (currentInfo?.stopping) {
        return;
      }

      await this.start(instance.serverId);
    } catch (error) {
      console.error(`Failed to restart process ${key}:`, error);
      // Don't recursively call handleCrash - the exit handler will do it
    }
  }

  /**
   * Wait for health check to pass
   */
  private async waitForHealth(port: number, instance: ServerInstance): Promise<void> {
    const url = `http://127.0.0.1:${port}/health`;

    for (let attempt = 0; attempt < HEALTH_CHECK_MAX_ATTEMPTS; attempt++) {
      try {
        const response = await fetch(url, {
          signal: AbortSignal.timeout(HEALTH_CHECK_TIMEOUT),
        });

        if (response.ok) {
          const data = (await response.json()) as {
            tools?: number;
            resources?: number;
            prompts?: number;
          };
          // Update instance with server info
          if (data.tools !== undefined) instance.toolsCount = data.tools;
          if (data.resources !== undefined) instance.resourcesCount = data.resources;
          if (data.prompts !== undefined) instance.promptsCount = data.prompts;

          // Fetch full metadata to get tools, resources, prompts, contextHeaders and other runtime info
          this.fetchAndStoreMetadata(port, instance).catch((err) => {
            console.warn(`[ProcessManager] Failed to fetch metadata for ${instance.serverId}:`, err);
          });

          return;
        }
      } catch {
        // Ignore and retry
      }

      await delay(HEALTH_CHECK_INTERVAL);
    }

    throw new Error(`Health check failed after ${HEALTH_CHECK_MAX_ATTEMPTS} attempts`);
  }

  /**
   * Fetch server metadata and store capabilities, contextHeaders in ServerStore
   */
  private async fetchAndStoreMetadata(port: number, instance: ServerInstance): Promise<void> {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/gateway/metadata`, {
        signal: AbortSignal.timeout(5000),
      });

      if (!response.ok) return;

      const data = (await response.json()) as {
        tools?: Array<unknown>;
        resources?: Array<unknown>;
        prompts?: Array<unknown>;
        contextHeaders?: string[];
        config?: {
          schema?: Record<string, unknown>;
        };
      };

      // Update instance with capabilities
      const toolsCount = data.tools?.length ?? 0;
      const resourcesCount = data.resources?.length ?? 0;
      const promptsCount = data.prompts?.length ?? 0;

      instance.toolsCount = toolsCount;
      instance.resourcesCount = resourcesCount;
      instance.promptsCount = promptsCount;

      // Update server template with runtime metadata
      const updates: {
        toolsCount?: number;
        resourcesCount?: number;
        promptsCount?: number;
        contextHeaders?: string[];
        configSchema?: Record<string, unknown>;
      } = {
        toolsCount,
        resourcesCount,
        promptsCount,
      };

      if (data.contextHeaders && data.contextHeaders.length > 0) {
        updates.contextHeaders = data.contextHeaders;
      }

      if (data.config?.schema) {
        updates.configSchema = data.config.schema;
      }

      await this.serverStore.update(instance.serverId, updates);

      // Emit event so UI refreshes with new metadata
      this.eventBus.emitServerEvent({
        type: 'server-started',
        serverId: instance.serverId,
        data: { port },
      });
    } catch {
      // Silently ignore - metadata fetch is best-effort
    }
  }

}
