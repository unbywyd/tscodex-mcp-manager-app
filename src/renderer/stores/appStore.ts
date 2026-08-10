/**
 * App Store - Global application state
 */

import { create } from 'zustand';
import type {
  ServerInfo,
  UserProfile,
  ServerEvent,
  AppEvent,
} from '../../shared/types';
import { getApiBase, getWsUrl, initializeApi } from '../lib/api';

// WebSocket reconnection state (module-level to persist across store updates)
let wsReconnectAttempts = 0;
let wsReconnectTimeout: ReturnType<typeof setTimeout> | null = null;
const WS_MAX_RECONNECT_DELAY = 30000; // Max 30 seconds between attempts
const WS_BASE_RECONNECT_DELAY = 1000; // Start with 1 second

// Track servers with pending operations to prevent race conditions
// Maps serverId to { expectedStatus, timestamp } for timeout handling
interface PendingOp {
  expectedStatus: 'starting' | 'running' | 'stopped';
  timestamp: number;
}
const pendingOperations = new Map<string, PendingOp>();
const PENDING_TIMEOUT_MS = 5000; // Clear pending after 5 seconds regardless
let lastFetchTimestamp = 0;

// Debounce helper
function debounce<T extends (...args: unknown[]) => unknown>(
  fn: T,
  delay: number
): (...args: Parameters<T>) => void {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  return (...args: Parameters<T>) => {
    if (timeoutId) clearTimeout(timeoutId);
    timeoutId = setTimeout(() => fn(...args), delay);
  };
}

/** Подключённый клиент: Claude Code, Cursor, VS Code. */
export interface ClientSession {
  sessionId: string;
  clientType: string;
  clientInstanceId: string;
  projectRoot: string;
  lastSeenAt: number;
  mcpEndpoints?: Record<string, string>;
}

interface AppState {
  // Data
  servers: ServerInfo[];
  sessions: ClientSession[];
  profile: UserProfile | null;

  // UI state
  selectedTab: 'servers' | 'secrets';
  isLoading: boolean;
  error: string | null;

  // WebSocket
  ws: WebSocket | null;
  isConnected: boolean;

  // Actions
  initialize: () => Promise<void>;
  connectWebSocket: () => void;
  handleEvent: (event: ServerEvent | AppEvent) => void;
  fetchServers: () => Promise<void>;
  fetchSessions: () => Promise<void>;
  fetchProfile: () => Promise<void>;

  setSelectedTab: (tab: 'servers' | 'secrets') => void;

  // Server actions
  addServer: (data: { installType: string; packageName?: string; packageVersion?: string; localPath?: string }) => Promise<void>;
  startServer: (serverId: string) => Promise<void>;
  stopServer: (serverId: string) => Promise<void>;
  restartServer: (serverId: string) => Promise<void>;
  restartAllServers: () => Promise<{ restarted: number; failed: number }>;
  deleteServer: (serverId: string) => Promise<void>;
  checkServerUpdate: (serverId: string) => Promise<{ hasUpdate: boolean; latestVersion: string | null; currentVersion?: string }>;
  updateServer: (serverId: string, version?: string) => Promise<{ success: boolean; newVersion?: string }>;
  checkAllServerUpdates: () => Promise<void>;
  refreshServerMetadata: (serverId: string) => Promise<void>;

  // Auth actions
  login: (fullName: string, email: string) => Promise<void>;
  logout: () => Promise<void>;
}

export const useAppStore = create<AppState>((set, get) => ({
  // Initial state
  servers: [],
  sessions: [],
  profile: null,
  selectedTab: 'servers',
  isLoading: false,
  error: null,
  ws: null,
  isConnected: false,

  // Initialize app
  initialize: async () => {
    set({ isLoading: true, error: null });

    try {
      // Initialize API with actual host port (may differ from default 4040)
      await initializeApi();

      // Fetch initial data
      await Promise.all([
        get().fetchServers(),
        get().fetchSessions(),
        get().fetchProfile(),
      ]);

      // Connect WebSocket
      get().connectWebSocket();

      set({ isLoading: false });

      // Note: Auto-update check removed - users can manually check via "Check for updates" button
    } catch (error) {
      set({
        isLoading: false,
        error: error instanceof Error ? error.message : 'Failed to initialize',
      });
    }
  },

  // Connect WebSocket for real-time updates
  connectWebSocket: () => {
    // Clear any pending reconnect timeout
    if (wsReconnectTimeout) {
      clearTimeout(wsReconnectTimeout);
      wsReconnectTimeout = null;
    }

    // Don't connect if already have an active connection
    const currentWs = get().ws;
    if (currentWs && currentWs.readyState === WebSocket.CONNECTING) {
      return;
    }

    const ws = new WebSocket(getWsUrl());

    ws.onopen = () => {
      console.log('WebSocket connected');
      wsReconnectAttempts = 0; // Reset on successful connection
      set({ isConnected: true });
    };

    ws.onclose = () => {
      console.log('WebSocket disconnected');
      set({ isConnected: false, ws: null });

      // Schedule reconnect with exponential backoff
      if (!wsReconnectTimeout) {
        const delay = Math.min(
          WS_BASE_RECONNECT_DELAY * Math.pow(2, wsReconnectAttempts),
          WS_MAX_RECONNECT_DELAY
        );
        wsReconnectAttempts++;
        console.log(`WebSocket reconnecting in ${delay}ms (attempt ${wsReconnectAttempts})`);

        wsReconnectTimeout = setTimeout(() => {
          wsReconnectTimeout = null;
          get().connectWebSocket();
        }, delay);
      }
    };

    ws.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data);
        get().handleEvent(message);
      } catch (error) {
        console.error('Failed to parse WebSocket message:', error);
      }
    };

    ws.onerror = () => {
      // Error is logged by onclose, just silently handle here
      // The onclose handler will take care of reconnection
    };

    set({ ws });
  },

  // Handle WebSocket events
  handleEvent: (() => {
    // Create debounced fetch functions to avoid flooding with requests
    const debouncedFetchServers = debounce(() => {
      // Get fresh reference to fetchServers
      useAppStore.getState().fetchServers();
    }, 300);

    const debouncedFetchSessions = debounce(() => {
      useAppStore.getState().fetchSessions();
    }, 300);

    return (event: ServerEvent | AppEvent) => {
      // Refresh data based on event type (debounced to prevent flooding)
      if ('serverId' in event) {
        // Server event - use debounced fetch
        debouncedFetchServers();
      } else if (event.type === 'session-connected' || event.type === 'session-disconnected') {
        debouncedFetchSessions();
      } else if (event.type === 'profile-updated') {
        get().fetchProfile();
      }
    };
  })(),

  // Fetch servers
  fetchServers: async () => {
    const fetchTimestamp = Date.now();
    lastFetchTimestamp = fetchTimestamp;

    try {
      const url = `${getApiBase()}/servers`;

      const response = await fetch(url);
      const data = await response.json();

      // Check if this fetch is still the latest (prevent stale data from overwriting newer data)
      if (lastFetchTimestamp !== fetchTimestamp) {
        return;
      }

      if (data.success) {
        const fetchedServers = data.servers as ServerInfo[];

        // Merge fetched servers with current state, handling pending operations
        const now = Date.now();
        set((state) => {
          const mergedServers = fetchedServers.map((fetched) => {
            const pending = pendingOperations.get(fetched.id);
            if (pending) {
              const elapsed = now - pending.timestamp;
              // Server has pending operation
              if (fetched.status === pending.expectedStatus) {
                // Backend status matches expected - operation complete, clear pending
                pendingOperations.delete(fetched.id);
                return fetched;
              } else if (elapsed > PENDING_TIMEOUT_MS) {
                // Timeout - clear pending and accept backend status
                pendingOperations.delete(fetched.id);
                return fetched;
              } else {
                // Backend status doesn't match expected yet - preserve optimistic status
                const current = state.servers.find((s) => s.id === fetched.id);
                if (current) {
                  return { ...fetched, status: current.status };
                }
              }
            }
            return fetched;
          });
          return { servers: mergedServers };
        });

        // Update tray with running servers count
        const runningCount = fetchedServers.filter(
          (s) => s.status === 'running'
        ).length;
        window.electronAPI?.updateServersCount(runningCount);
      }
    } catch (error) {
      console.error('Failed to fetch servers:', error);
    }
  },

  // Кто сейчас подключён к менеджеру
  fetchSessions: async () => {
    try {
      const response = await fetch(`${getApiBase()}/sessions`);
      const data = await response.json();

      if (data.success) {
        set({ sessions: data.sessions || [] });
      }
    } catch (error) {
      console.error('Failed to fetch sessions:', error);
    }
  },

  // Fetch profile
  fetchProfile: async () => {
    try {
      const response = await fetch(`${getApiBase()}/auth/profile`);
      const data = await response.json();

      if (data.success) {
        set({ profile: data.profile });
      }
    } catch (error) {
      console.error('Failed to fetch profile:', error);
    }
  },


  // Select tab
  setSelectedTab: (tab: 'servers' | 'secrets') => {
    set({ selectedTab: tab });
  },

  // Add server
  addServer: async (data: { installType: string; packageName?: string; packageVersion?: string; localPath?: string }) => {
    try {
      const response = await fetch(`${getApiBase()}/servers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });

      const result = await response.json();
      if (!result.success) {
        throw new Error(result.error);
      }

      await get().fetchServers();
    } catch (error) {
      console.error('Failed to add server:', error);
      throw error;
    }
  },

  // Start server (always starts in global context)
  startServer: async (serverId: string) => {
    // Mark as pending - we expect 'running' status after operation
    pendingOperations.set(serverId, { expectedStatus: 'running', timestamp: Date.now() });

    // Optimistic update: set status to 'starting' immediately
    set((state) => ({
      servers: state.servers.map((s) =>
        s.id === serverId ? { ...s, status: 'starting' as const } : s
      ),
    }));

    try {
      const response = await fetch(`${getApiBase()}/instances/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serverId,
        }),
      });

      const data = await response.json();
      if (!data.success) {
        throw new Error(data.error);
      }

      // Fetch latest state after operation completes
      await get().fetchServers();
    } catch (error) {
      console.error('Failed to start server:', error);
      // Revert optimistic update on error and clear pending
      pendingOperations.delete(serverId);
      set((state) => ({
        servers: state.servers.map((s) =>
          s.id === serverId ? { ...s, status: 'stopped' as const } : s
        ),
      }));
      throw error;
    }
    // Note: pendingOperations is cleared by fetchServers when status matches or times out
  },

  // Stop server (always stops global instance)
  stopServer: async (serverId: string) => {
    // Mark as pending - we expect 'stopped' status after operation
    pendingOperations.set(serverId, { expectedStatus: 'stopped', timestamp: Date.now() });

    // Get current status for potential rollback
    const currentServer = get().servers.find((s) => s.id === serverId);
    const previousStatus = currentServer?.status || 'running';

    // Optimistic update: set status to 'stopped' immediately
    set((state) => ({
      servers: state.servers.map((s) =>
        s.id === serverId ? { ...s, status: 'stopped' as const } : s
      ),
    }));

    try {
      const response = await fetch(`${getApiBase()}/instances/stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serverId,
        }),
      });

      const data = await response.json();
      if (!data.success) {
        throw new Error(data.error);
      }

      // Fetch latest state after operation completes
      await get().fetchServers();
    } catch (error) {
      console.error('Failed to stop server:', error);
      // Revert optimistic update on error and clear pending
      pendingOperations.delete(serverId);
      set((state) => ({
        servers: state.servers.map((s) =>
          s.id === serverId ? { ...s, status: previousStatus } : s
        ),
      }));
      throw error;
    }
    // Note: pendingOperations is cleared by fetchServers when status matches or times out
  },

  // Restart server (always restarts global instance)
  restartServer: async (serverId: string) => {
    // Mark as pending - we expect 'running' status after restart
    pendingOperations.set(serverId, { expectedStatus: 'running', timestamp: Date.now() });

    // Optimistic update: set status to 'starting' immediately (restarting)
    set((state) => ({
      servers: state.servers.map((s) =>
        s.id === serverId ? { ...s, status: 'starting' as const } : s
      ),
    }));

    try {
      const response = await fetch(`${getApiBase()}/instances/restart`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serverId,
        }),
      });

      const data = await response.json();
      if (!data.success) {
        throw new Error(data.error);
      }

      // Fetch latest state after operation completes
      await get().fetchServers();
    } catch (error) {
      console.error('Failed to restart server:', error);
      // On error, clear pending and fetch current state to get correct status
      pendingOperations.delete(serverId);
      await get().fetchServers();
      throw error;
    }
    // Note: pendingOperations is cleared by fetchServers when status matches or times out
  },

  // Restart all running servers (useful after changing global secrets)
  restartAllServers: async () => {
    try {
      const response = await fetch(`${getApiBase()}/instances/restart-all`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });

      const data = await response.json();
      if (!data.success) {
        throw new Error(data.error);
      }

      await get().fetchServers();
      return { restarted: data.restarted, failed: data.failed };
    } catch (error) {
      console.error('Failed to restart all servers:', error);
      throw error;
    }
  },

  // Delete server
  deleteServer: async (serverId: string) => {
    try {
      const response = await fetch(`${getApiBase()}/servers/${serverId}`, {
        method: 'DELETE',
      });

      const data = await response.json();
      if (!data.success) {
        throw new Error(data.error);
      }

      await get().fetchServers();
    } catch (error) {
      console.error('Failed to delete server:', error);
      throw error;
    }
  },

  // Check for server update
  checkServerUpdate: async (serverId: string) => {
    try {
      const response = await fetch(`${getApiBase()}/servers/${serverId}/check-update`);
      const data = await response.json();

      if (!data.success) {
        return { hasUpdate: false, latestVersion: null };
      }

      // Update server in local state with update info
      if (data.hasUpdate) {
        set((state) => ({
          servers: state.servers.map((s) =>
            s.id === serverId
              ? { ...s, hasUpdate: data.hasUpdate, latestVersion: data.latestVersion }
              : s
          ),
        }));
      }

      return { hasUpdate: data.hasUpdate, latestVersion: data.latestVersion, currentVersion: data.currentVersion };
    } catch (error) {
      console.error('Failed to check server update:', error);
      return { hasUpdate: false, latestVersion: null };
    }
  },

  // Update server to new version
  updateServer: async (serverId: string, version?: string) => {
    try {
      const response = await fetch(`${getApiBase()}/servers/${serverId}/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version }),
      });

      const data = await response.json();
      if (!data.success) {
        throw new Error(data.error);
      }

      // Refresh servers to get updated info
      await get().fetchServers();

      return { success: true, newVersion: data.newVersion };
    } catch (error) {
      console.error('Failed to update server:', error);
      throw error;
    }
  },

  // Check updates for all servers with fixed versions
  checkAllServerUpdates: async () => {
    const { servers } = get();

    // Only check servers with fixed versions (not 'latest' or local)
    const serversToCheck = servers.filter(
      (s) => s.installType !== 'local' && s.packageVersion && s.packageVersion !== 'latest'
    );

    // Check updates in parallel but don't block
    await Promise.allSettled(
      serversToCheck.map((s) => get().checkServerUpdate(s.id))
    );
  },

  // Refresh server metadata (re-read package.json or npm registry)
  refreshServerMetadata: async (serverId: string) => {
    try {
      const response = await fetch(`${getApiBase()}/servers/${serverId}/refresh-metadata`, {
        method: 'POST',
      });

      const data = await response.json();
      if (!data.success) {
        throw new Error(data.error);
      }

      // Refresh servers to get updated info
      await get().fetchServers();
    } catch (error) {
      console.error('Failed to refresh server metadata:', error);
      throw error;
    }
  },

  // Login
  login: async (fullName: string, email: string) => {
    try {
      const response = await fetch(`${getApiBase()}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName, email }),
      });

      const data = await response.json();
      if (!data.success) {
        throw new Error(data.error);
      }

      set({ profile: data.profile });
    } catch (error) {
      console.error('Failed to login:', error);
      throw error;
    }
  },

  // Logout
  logout: async () => {
    try {
      await fetch(`${getApiBase()}/auth/logout`, { method: 'POST' });
      set({ profile: null });
    } catch (error) {
      console.error('Failed to logout:', error);
    }
  },
}));
