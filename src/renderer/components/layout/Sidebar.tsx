/**
 * Sidebar — кто сейчас подключён к менеджеру.
 *
 * Раньше здесь выбирался workspace, и от него зависели настройки серверов.
 * Настройка одного сервера отдельно под каждый проект дублировала .mcp.json,
 * который клиенты и так читают, — так что выбирать больше нечего. Осталось то,
 * ради чего сюда смотрят: какие клиенты на связи и из каких проектов.
 */

import { useState } from 'react';
import { Plug, HelpCircle } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { AboutModal } from './AboutModal';

/** Клиент считается живым, пока heartbeat не старше этого срока. */
const ACTIVE_WINDOW_MS = 60_000;

function basename(path: string): string {
  if (!path) return '';
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || path;
}

export function Sidebar() {
  const sessions = useAppStore((s) => s.sessions);
  const [showAboutModal, setShowAboutModal] = useState(false);

  const now = Date.now();

  return (
    <>
      <div className="w-56 bg-bg-secondary border-r border-border-default flex flex-col">
        {/* Header */}
        <div className="p-4 border-b border-border-default">
          <h2 className="text-sm font-semibold text-gray-300">Connected</h2>
          <p className="text-xs text-gray-500 mt-0.5">
            {sessions.length === 0
              ? 'No clients'
              : `${sessions.length} client${sessions.length === 1 ? '' : 's'}`}
          </p>
        </div>

        {/* Sessions */}
        <div className="flex-1 overflow-y-auto p-2">
          {sessions.length === 0 ? (
            <p className="px-3 py-4 text-xs text-gray-500 leading-relaxed">
              Point Claude Code, Cursor or another MCP client at this manager —
              it will show up here.
            </p>
          ) : (
            sessions.map((session) => {
              const isActive = now - session.lastSeenAt < ACTIVE_WINDOW_MS;
              const project = basename(session.projectRoot);

              return (
                <div
                  key={session.sessionId}
                  className="flex items-start gap-2 px-3 py-2 rounded-md hover:bg-bg-hover"
                >
                  <Plug
                    className={`w-4 h-4 mt-0.5 shrink-0 ${
                      isActive ? 'text-teal-400' : 'text-gray-600'
                    }`}
                  />
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium truncate text-gray-200">
                      {session.clientType}
                    </div>
                    <div
                      className="text-xs text-gray-500 truncate"
                      title={session.projectRoot}
                    >
                      {project || 'no project'}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="p-2 border-t border-border-default">
          <button
            onClick={() => setShowAboutModal(true)}
            className="w-full flex items-center gap-2 px-3 py-2 text-sm text-gray-400 hover:text-white hover:bg-bg-hover rounded-md transition-colors"
          >
            <HelpCircle className="w-4 h-4" />
            About
          </button>
        </div>
      </div>

      <AboutModal open={showAboutModal} onOpenChange={setShowAboutModal} />
    </>
  );
}
