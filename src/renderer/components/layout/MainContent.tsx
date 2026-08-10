import { useState, useEffect } from 'react';
import { Server, Key, RotateCcw, Globe, Folder } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { ServerList } from '../servers/ServerList';
import { SecretsView } from '../secrets/SecretsView';
import { ServerDetailPage } from '../servers/ServerDetailPage';
import { McpToolsPage } from '../mcp-tools';
import { AIAssistantPage } from '../pages/AIAssistantPage';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../ui/alert-dialog';

export function MainContent() {
  const { selectedTab, setSelectedTab } = useAppStore();
  const [selectedServerId, setSelectedServerId] = useState<string | null>(null);
  const [showMcpTools, setShowMcpTools] = useState(false);
  const [showAIAssistant, setShowAIAssistant] = useState(false);

  // Handle hash-based routing
  useEffect(() => {
    const handleHashChange = () => {
      const hash = window.location.hash.slice(1); // Remove #
      if (hash === '/ai-assistant') {
        setShowAIAssistant(true);
      } else {
        setShowAIAssistant(false);
      }
    };

    // Check initial hash
    handleHashChange();

    // Listen for hash changes
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  // If AI Assistant is selected, show its page
  if (showAIAssistant) {
    return (
      <AIAssistantPage
        onBack={() => {
          setShowAIAssistant(false);
          window.location.hash = '';
        }}
      />
    );
  }

  // If MCP Tools is selected, show its page
  if (showMcpTools) {
    return (
      <McpToolsPage onBack={() => setShowMcpTools(false)} />
    );
  }

  // If a server is selected, show its detail page
  if (selectedServerId) {
    return (
      <ServerDetailPage
        serverId={selectedServerId}
        onBack={() => setSelectedServerId(null)}
      />
    );
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden main-content-bg">
      {/* Header with workspace name and tabs */}
      <div className="border-b border-border-default relative z-10">
        {/* Tabs */}
        <div className="flex px-6 gap-1">
          <button
            onClick={() => setSelectedTab('servers')}
            className={`flex items-center gap-2 px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
              selectedTab === 'servers'
                ? 'border-white text-white'
                : 'border-transparent text-gray-400 hover:text-white'
            }`}
          >
            <Server className="w-4 h-4" />
            Servers
          </button>
          <button
            onClick={() => setSelectedTab('secrets')}
            className={`flex items-center gap-2 px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
              selectedTab === 'secrets'
                ? 'border-white text-white'
                : 'border-transparent text-gray-400 hover:text-white'
            }`}
          >
            <Key className="w-4 h-4" />
            Secrets
          </button>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 flex flex-col overflow-hidden relative z-10">
        {selectedTab === 'servers' ? (
          <ServerList
            onOpenServerDetails={setSelectedServerId}
            onOpenMcpTools={() => setShowMcpTools(true)}
          />
        ) : (
          <div className="flex-1 overflow-y-auto p-6">
            <SecretsView />
          </div>
        )}
      </div>

    </div>
  );
}
