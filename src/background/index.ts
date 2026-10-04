// Service worker расширения.
// Все обработчики событий регистрируются синхронно на верхнем уровне модуля, чтобы Chrome
// мог «разбудить» остановленный service worker по событию. Состояние в памяти не хранится.
import type { CosmeticRequest } from '../shared/messages.ts';
import { handleCosmeticRequest } from './cosmetic.ts';
import { handleEntityHost } from './entity-rules.ts';
import { handleTabCreated } from './popups.ts';
import { createSerialQueue } from './queue.ts';
import { reconcile } from './reconcile.ts';
import { handleUiRequest } from './rpc.ts';
import { handleDynamicScriptlets } from './scriptlets.ts';
import { hasStoredSettings, loadSettings, saveSettings } from './settings-store.ts';

const queue = createSerialQueue();

function syncState(reason: string): void {
  queue
    .run(async () => {
      if (!(await hasStoredSettings())) await saveSettings(await loadSettings());
      await reconcile(await loadSettings());
    })
    .catch((error: unknown) => console.error(`Не удалось применить настройки (${reason}):`, error));
}

// Установка и обновление: набор включённых rulesets после обновления берётся из манифеста,
// поэтому восстанавливаем его из настроек.
chrome.runtime.onInstalled.addListener(({ reason }) => syncState(`onInstalled:${reason}`));
chrome.runtime.onStartup.addListener(() => syncState('onStartup'));

// Вкладка, открытая страницей, может оказаться всплывающим окном с рекламой.
chrome.tabs.onCreated.addListener((tab) => {
  handleTabCreated(tab).catch((error: unknown) =>
    console.error('Ошибка проверки всплывающего окна:', error),
  );
});

function isCosmeticRequest(message: unknown): message is CosmeticRequest {
  if (typeof message !== 'object' || message === null) return false;
  const m = message as { type?: unknown; token?: unknown; top?: unknown };
  return (
    m.type === 'cosmetic:request' &&
    (m.token === undefined || typeof m.token === 'string') &&
    (m.top === undefined || m.top === null || (typeof m.top === 'string' && m.top.length <= 253))
  );
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (isCosmeticRequest(message)) {
    // Косметика, скриптлеты entity / «host>>» и сетевые правила для entity — параллельно, каждое
    // со своей обработкой ошибок. Ответ (процедурные фильтры) зависит только от косметики и
    // остального не ждёт: запоминание хостов идёт через общую очередь и может задержаться.
    const schedule = (task: () => Promise<void>): Promise<void> => queue.run(task);
    handleDynamicScriptlets(sender, schedule, message.top).catch((error: unknown) =>
      console.error('Ошибка внедрения скриптлетов:', error),
    );
    handleEntityHost(sender, schedule, message.top).catch((error: unknown) =>
      console.error('Ошибка правил для entity-доменов:', error),
    );
    handleCosmeticRequest(sender, message.token, message.top)
      .catch((error: unknown) => {
        console.error('Ошибка косметической фильтрации:', error);
        return { procedural: [] };
      })
      .then(sendResponse, () => undefined);
    return true;
  }
  void handleUiRequest(message, sender, queue).then(sendResponse);
  return true; // ответ асинхронный
});
