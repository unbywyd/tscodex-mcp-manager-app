import React, { useState } from 'react';
import {
  Play,
  Square,
  RotateCcw,
  Settings,
  MoreVertical,
  Trash2,
  Copy,
  Info,
  Wrench,
  Package,
  MessageSquare,
  Lock,
  Unlock,
  ChevronRight,
  Loader2,
  Power,
  PowerOff,
  Link2,
  Check,
  ArrowUpCircle,
  AlertCircle,
} from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import type { ServerInfo } from '../../../shared/types';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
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
import { UpdateCheckModal } from './UpdateCheckModal';

interface ServerCardProps {
  server: ServerInfo;
  onOpenDetails?: (serverId: string) => void;
}

export function ServerCard({ server, onOpenDetails }: ServerCardProps) {
  const {
    startServer,
    stopServer,
    restartServer,
    deleteServer,
    updateServer,
  } = useAppStore();
  const [isLoading, setIsLoading] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const [showStartServerDialog, setShowStartServerDialog] = useState(false);
  const [isStartingFromDialog, setIsStartingFromDialog] = useState(false);

  // Check if server can be updated (has fixed version, not local, has update available)
  const canUpdate = server.hasUpdate && server.installType !== 'local' && server.packageVersion && server.packageVersion !== 'latest';

  const statusColors = {
    running: 'bg-status-running',
    stopped: 'bg-status-stopped',
    starting: 'bg-status-starting status-starting',
    error: 'bg-status-error',
  };

  const statusLabels = {
    running: 'Running',
    stopped: 'Stopped',
    starting: 'Starting...',
    error: 'Error',
  };

  const handleStart = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsLoading(true);
    try {
      await startServer(server.id);
    } catch (error) {
      console.error('Failed to start server:', error);
    }
    setIsLoading(false);
  };

  const handleStop = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsLoading(true);
    try {
      await stopServer(server.id);
    } catch (error) {
      console.error('Failed to stop server:', error);
    }
    setIsLoading(false);
  };

  const handleRestart = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsLoading(true);
    try {
      await restartServer(server.id);
    } catch (error) {
      console.error('Failed to restart server:', error);
    }
    setIsLoading(false);
  };

  const handleToggleEnabled = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsLoading(true);
    try {
      // Включать сервер отдельно под проект больше не нужно — остаётся запуск.
      if (server.status === 'stopped') {
        await startServer(server.id);
      }
    } catch (error) {
      console.error('Failed to toggle server enabled:', error);
    }
    setIsLoading(false);
  };

  const handleDelete = async () => {
    try {
      await deleteServer(server.id);
    } catch (error) {
      console.error('Failed to delete server:', error);
    }
    setShowDeleteDialog(false);
  };

  const handleUpdate = async () => {
    setIsUpdating(true);
    try {
      await updateServer(server.id);
    } catch (error) {
      console.error('Failed to update server:', error);
    }
    setIsUpdating(false);
  };

  const copyUrl = () => {
    if (server.port) {
      const url = `http://127.0.0.1:${server.port}/mcp`;
      navigator.clipboard.writeText(url);
    }
  };

  const handleSettingsClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    onOpenDetails?.(server.id);
  };

  const handleCardClick = () => onOpenDetails?.(server.id);

  const handleStartFromDialog = async () => {
    setIsStartingFromDialog(true);
    try {
      // Start server if not running
      if (server.status !== 'running') {
        await startServer(server.id);
      }
      setShowStartServerDialog(false);
    } catch (error) {
      console.error('Failed to start server:', error);
    } finally {
      setIsStartingFromDialog(false);
    }
  };


  // Determine if server is active (running and enabled)
  const isActive = server.status === 'running';
  
  // Determine if server is inactive (stopped or disabled)
  const isInactive = server.status === 'stopped';

  // Card styling with gradient based on status
  const getCardStyle = () => {
    if (isActive) {
      // Green gradient for active servers
      return {
        background: `
          radial-gradient(circle at 90% 80%, rgba(15, 118, 110, 0.12) 0%, transparent 50%),
          radial-gradient(circle at 75% 60%, rgba(19, 78, 74, 0.1) 0%, transparent 45%),
          #1f1f1f
        `,
      };
    } else if (isInactive) {
      // Red gradient for inactive servers
      return {
        background: `
          radial-gradient(circle at 90% 80%, rgba(220, 38, 38, 0.12) 0%, transparent 50%),
          radial-gradient(circle at 75% 60%, rgba(153, 27, 27, 0.1) 0%, transparent 45%),
          #1f1f1f
        `,
      };
    }
    return {};
  };

  const borderColorClass = isActive
    ? 'border-l-4 border-l-teal-500'
    : isInactive
    ? 'border-l-4 border-l-red-500'
    : '';

  return (
    <>
      <div
        className={`card p-4 relative group cursor-pointer hover:border-border-hover transition-colors ${borderColorClass} overflow-hidden`}
        onClick={handleCardClick}
        style={getCardStyle()}
      >
        <div className="flex items-start gap-4">
          {/* Icon */}
          <div className="w-10 h-10 rounded-lg bg-bg-hover flex items-center justify-center flex-shrink-0">
            <Package className="w-5 h-5 text-gray-400" />
          </div>

          {/* Content */}
          <div className="flex-1 min-w-0">
            {/* Header */}
            <div className="flex items-center gap-3">
              <h3 className="font-medium truncate">{server.displayName}</h3>
              <div className="flex items-center gap-1.5">
                <span className={`w-2 h-2 rounded-full ${statusColors[server.status]}`} />
                <span className="text-xs text-gray-400">{statusLabels[server.status]}</span>
              </div>
              {/* Update available badge */}
              {canUpdate && (
                <span className="px-1.5 py-0.5 text-xs font-medium rounded bg-amber-900/50 text-amber-400 flex items-center gap-1">
                  <ArrowUpCircle className="w-3 h-3" />
                  {server.latestVersion}
                </span>
              )}
            </div>

            {/* Description */}
            <p className="text-sm text-gray-500 truncate mt-1">
              {server.description || 'No description'}
            </p>

            {/* Stats */}
            <div className="flex items-center gap-4 mt-2">
              {server.toolsCount !== undefined && (
                <div className="flex items-center gap-1 text-xs text-gray-500">
                  <Wrench className="w-3.5 h-3.5" />
                  <span>{server.toolsCount}</span>
                </div>
              )}
              {server.resourcesCount !== undefined && (
                <div className="flex items-center gap-1 text-xs text-gray-500">
                  <Package className="w-3.5 h-3.5" />
                  <span>{server.resourcesCount}</span>
                </div>
              )}
              {server.promptsCount !== undefined && (
                <div className="flex items-center gap-1 text-xs text-gray-500">
                  <MessageSquare className="w-3.5 h-3.5" />
                  <span>{server.promptsCount}</span>
                </div>
              )}
              {server.authStatus && (
                <div className="flex items-center gap-1 text-xs">
                  {server.authStatus === 'authorized' ? (
                    <>
                      <Lock className="w-3.5 h-3.5 text-status-running" />
                      <span className="text-status-running">Authorized</span>
                    </>
                  ) : (
                    <>
                      <Unlock className="w-3.5 h-3.5 text-gray-500" />
                      <span className="text-gray-500">Not authorized</span>
                    </>
                  )}
                </div>
              )}
            </div>

            {/* MCP URL - only show if running */}
            {server.status === 'running' && server.port && (
              <div className="flex items-center gap-2 mt-2">
                <Link2 className="w-3.5 h-3.5 text-gray-500 flex-shrink-0" />
                <code className="text-xs text-emerald-400 bg-emerald-900/20 px-1.5 py-0.5 rounded truncate">
                  {`http://127.0.0.1:${server.port}/mcp`}
                </code>
              </div>
            )}
          </div>

          {/* Actions */}
          <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                {server.status === 'running' ? (
                  <>
                    <button
                      onClick={handleRestart}
                      disabled={isLoading}
                      className="btn-icon"
                      title="Restart"
                    >
                      {isLoading ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <RotateCcw className="w-4 h-4" />
                      )}
                    </button>
                    <button
                      onClick={handleStop}
                      disabled={isLoading}
                      className="btn-icon"
                      title="Stop"
                    >
                      {isLoading ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Square className="w-4 h-4" />
                      )}
                    </button>
                  </>
                ) : (
                  <button
                    onClick={handleStart}
                    disabled={isLoading || server.status === 'starting'}
                    className="btn-icon"
                    title="Start"
                  >
                    {isLoading || server.status === 'starting' ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Play className="w-4 h-4" />
                    )}
                  </button>
                )}

                <button
                  onClick={handleSettingsClick}
                  className="btn-icon"
                  title="Configure"
                >
                  <Settings className="w-4 h-4" />
                </button>

                {/* More menu - only in Global */}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button className="btn-icon">
                      <MoreVertical className="w-4 h-4" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {server.port && (
                      <DropdownMenuItem onClick={copyUrl}>
                        <Copy className="w-4 h-4 mr-2" />
                        Copy URL
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onClick={() => onOpenDetails?.(server.id)}>
                      <Info className="w-4 h-4 mr-2" />
                      Details
                    </DropdownMenuItem>
                    {server.installType !== 'local' && (
                      <DropdownMenuItem onClick={() => setShowUpdateModal(true)}>
                        <ArrowUpCircle className="w-4 h-4 mr-2" />
                        Check for Updates
                      </DropdownMenuItem>
                    )}
                    {canUpdate && (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          onClick={handleUpdate}
                          disabled={isUpdating}
                          className="text-amber-400 focus:text-amber-400"
                        >
                          {isUpdating ? (
                            <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                          ) : (
                            <ArrowUpCircle className="w-4 h-4 mr-2" />
                          )}
                          Update to {server.latestVersion}
                        </DropdownMenuItem>
                      </>
                    )}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={() => setShowDeleteDialog(true)}
                      className="text-red-400 focus:text-red-400"
                    >
                      <Trash2 className="w-4 h-4 mr-2" />
                      Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>

            {/* Navigation indicator */}
            <ChevronRight className="w-5 h-5 text-gray-600 opacity-0 group-hover:opacity-100 transition-opacity" />
          </div>
        </div>
      </div>

      {/* Start server dialog */}
      <AlertDialog open={showStartServerDialog} onOpenChange={setShowStartServerDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <div className="flex items-center gap-3 mb-2">
              <div className="w-12 h-12 rounded-lg bg-teal-500/10 flex items-center justify-center">
                <AlertCircle className="w-6 h-6 text-teal-400" />
              </div>
              <AlertDialogTitle className="text-lg">Server Not Available</AlertDialogTitle>
            </div>
            <AlertDialogDescription className="pt-2">
              <p className="mb-3">
                The server <span className="font-semibold text-white">"{server.displayName}"</span> needs to be started
                before you can access it.
              </p>
              {server.status !== 'running' && (
                <div className="bg-blue-500/10 border border-blue-500/30 rounded-md p-3">
                  <p className="text-sm text-blue-400">
                    The server is currently stopped. Starting it will make it available for connections.
                  </p>
                </div>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isStartingFromDialog}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleStartFromDialog}
              disabled={isStartingFromDialog}
              className="bg-white hover:bg-gray-200 text-black flex items-center gap-2"
            >
              {isStartingFromDialog ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Starting...
                </>
              ) : (
                <>
                  <Play className="w-4 h-4" />
                  Start Server
                </>
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete confirmation dialog */}
      <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Server</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete "{server.displayName}"? This action cannot be undone.
              The server will be stopped if running and removed from your configuration.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDelete}
              className="bg-red-600 hover:bg-red-700 text-white"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>


      {/* Update check modal */}
      {showUpdateModal && (
        <UpdateCheckModal
          server={server}
          onClose={() => setShowUpdateModal(false)}
        />
      )}
    </>
  );
}
