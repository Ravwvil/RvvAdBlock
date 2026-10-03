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
  const m = message as { type?: unknown; token?: unknown };
  return m.type === 'cosmetic:request' && (m.token === undefined || typeof m.token === 'string');
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (isCosmeticRequest(message)) {
    // Косметика и скриптлеты entity / «host>>» — параллельно, каждое со своей обработкой ошибок.
    const cosmetic = handleCosmeticRequest(sender, message.token).catch((error: unknown) => {
      console.error('Ошибка косметической фильтрации:', error);
      return { procedural: [] };
    });
    const scriptlets = handleDynamicScriptlets(sender, (task) => queue.run(task)).catch(
      (error: unknown) => console.error('Ошибка внедрения скриптлетов:', error),
    );
    // Сетевые правила для entity-доменов ответ не задерживают.
    handleEntityHost(sender, (task) => queue.run(task)).catch((error: unknown) =>
      console.error('Ошибка правил для entity-доменов:', error),
    );
    void Promise.all([cosmetic, scriptlets]).then(([response]) => sendResponse(response));
    return true;
  }
  void handleUiRequest(message, sender, queue).then(sendResponse);
  return true; // ответ асинхронный
});
