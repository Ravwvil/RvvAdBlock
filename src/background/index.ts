// Service worker расширения.
// Все обработчики событий регистрируются синхронно на верхнем уровне модуля, чтобы Chrome
// мог «разбудить» остановленный service worker по событию. Состояние в памяти не хранится.
import {
  SURVEY_MAX_TOKEN_LENGTH,
  SURVEY_MAX_TOKENS,
  type CosmeticRequest,
  type SiteInfoRequest,
  type SurveyRequest,
} from '../shared/messages.ts';
import { refreshTabAction } from './action.ts';
import { handleCommand } from './commands.ts';
import { handleCosmeticRequest, handleSurveyRequest } from './cosmetic.ts';
import { handleEntityHost } from './entity-rules.ts';
import { handleTabCreated } from './popups.ts';
import { createSerialQueue } from './queue.ts';
import { reconcile } from './reconcile.ts';
import { handleUiRequest, isExtensionPage } from './rpc.ts';
import { handleDynamicScriptlets } from './scriptlets.ts';
import { hasStoredSettings, loadSettings, saveSettings } from './settings-store.ts';
import { siteInfo } from './site-info.ts';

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
  handleTabCreated(tab, (task) => queue.run(task)).catch((error: unknown) =>
    console.error('Ошибка проверки всплывающего окна:', error),
  );
});

// Сочетание клавиш: включить или выключить защиту на сайте вкладки.
chrome.commands.onCommand.addListener((command, tab) => {
  handleCommand(command, tab, queue).catch((error: unknown) =>
    console.error('Ошибка выполнения сочетания клавиш:', error),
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

function isSurveyRequest(message: unknown): message is SurveyRequest {
  if (typeof message !== 'object' || message === null) return false;
  const m = message as { type?: unknown; tokens?: unknown; quirks?: unknown; top?: unknown };
  return (
    m.type === 'cosmetic:survey' &&
    Array.isArray(m.tokens) &&
    m.tokens.length <= SURVEY_MAX_TOKENS &&
    m.tokens.every((t) => typeof t === 'string' && t.length <= SURVEY_MAX_TOKEN_LENGTH) &&
    (m.quirks === undefined || typeof m.quirks === 'boolean') &&
    (m.top === undefined || m.top === null || (typeof m.top === 'string' && m.top.length <= 253))
  );
}

function isSiteInfoRequest(message: unknown): message is SiteInfoRequest {
  if (typeof message !== 'object' || message === null) return false;
  const m = message as { type?: unknown; host?: unknown };
  return m.type === 'siteInfo' && typeof m.host === 'string' && m.host.length <= 253;
}

function isActionRefresh(message: unknown): boolean {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as { type?: unknown }).type === 'action:refresh'
  );
}

function refreshAction(sender: chrome.runtime.MessageSender): void {
  refreshTabAction(sender).catch((error: unknown) =>
    console.error('Ошибка обновления значка вкладки:', error),
  );
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (isActionRefresh(message)) {
    // Страница показана без новой загрузки документа или защита на ней не работает (см.
    // src/content/action.ts). Ответа отправитель не ждёт.
    refreshAction(sender);
    return false;
  }
  if (isSurveyRequest(message)) {
    // Обзор страницы: какие class и id на ней появились — вставить общие селекторы для них.
    handleSurveyRequest(sender, message.tokens, message.quirks === true, message.top)
      .catch((error: unknown) => {
        console.error('Ошибка обзора страницы:', error);
        return {};
      })
      .then(sendResponse, () => undefined);
    return true;
  }
  if (isCosmeticRequest(message)) {
    // Косметика, скриптлеты entity / «host>>» и сетевые правила для entity — параллельно, каждое
    // со своей обработкой ошибок. Ответ (процедурные фильтры) зависит только от косметики и
    // остального не ждёт: запоминание хостов идёт через общую очередь и может задержаться.
    const schedule = (task: () => Promise<void>): Promise<void> => queue.run(task);
    // Запрос главного фрейма — заодно и повод показать на значке вкладки, что защита работает.
    refreshAction(sender);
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
  if (isSiteInfoRequest(message)) {
    // Сведения о сайте для popup; посторонним (content scripts) не отвечаем.
    if (!isExtensionPage(sender)) return false;
    siteInfo(message.host)
      .catch((error: unknown) => {
        console.error('Ошибка сведений о сайте:', error);
        return null;
      })
      .then(sendResponse, () => undefined);
    return true;
  }
  void handleUiRequest(message, sender, queue).then(sendResponse);
  return true; // ответ асинхронный
});
