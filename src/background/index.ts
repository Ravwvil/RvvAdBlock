// Service worker расширения.
// Все обработчики событий регистрируются синхронно на верхнем уровне модуля, чтобы Chrome
// мог «разбудить» остановленный service worker по событию. Состояние в памяти не хранится.
import { handleCosmeticRequest } from './cosmetic.ts';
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

function isCosmeticRequest(message: unknown): boolean {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as { type?: unknown }).type === 'cosmetic:request'
  );
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (isCosmeticRequest(message)) {
    // Косметика и скриптлеты entity / «host>>» — параллельно, каждое со своей обработкой ошибок.
    const cosmetic = handleCosmeticRequest(sender).catch((error: unknown) =>
      console.error('Ошибка косметической фильтрации:', error),
    );
    const scriptlets = handleDynamicScriptlets(sender, (task) => queue.run(task)).catch(
      (error: unknown) => console.error('Ошибка внедрения скриптлетов:', error),
    );
    void Promise.all([cosmetic, scriptlets]).finally(() => sendResponse({ ok: true }));
    return true;
  }
  void handleUiRequest(message, sender, queue).then(sendResponse);
  return true; // ответ асинхронный
});
