/**
 * AIAssistantPage — настройка ключа для генерации определений инструментов.
 *
 * Раньше здесь было три вкладки: сюда же входили выдача токена серверам и
 * статистика их расхода. Прокси убран — он работал только с серверами,
 * написанными под менеджер, а такие писать никто не будет. Осталось
 * единственное, что реально используется: ключ для кнопки «сгенерировать»
 * в редакторе инструментов и ресурсов.
 */

import { ArrowLeft } from 'lucide-react';
import { ConnectionTab } from '../ai/tabs/ConnectionTab';

interface AIAssistantPageProps {
  onBack?: () => void;
}

export function AIAssistantPage({ onBack }: AIAssistantPageProps) {
  return (
    <div className="flex flex-col h-full flex-1">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-border-default flex-shrink-0">
        <div className="flex items-center gap-3">
          {onBack && (
            <button
              onClick={onBack}
              className="p-1 text-gray-400 hover:text-white transition-colors"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
          )}
          <div>
            <h1 className="text-lg font-semibold text-white">AI Assistant</h1>
            <p className="text-xs text-gray-500">
              Used to generate tool and resource definitions from a description
            </p>
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4">
        <ConnectionTab />
      </div>
    </div>
  );
}
