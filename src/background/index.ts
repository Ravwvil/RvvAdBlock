// Service worker расширения.
// Все обработчики событий регистрируются синхронно на верхнем уровне модуля, чтобы Chrome
// мог «разбудить» остановленный service worker по событию. Настройки хранятся в storage.
import { refreshTabAction } from './action.ts';
import { handleCommand } from './commands.ts';
import { forwardPathMode, handleCosmeticRequest, handleSurveyRequest } from './cosmetic.ts';
import { isPathMessage } from '../shared/cosmetic-path.ts';
import { handleEntityHost } from './entity-rules.ts';
import { handleTabCreated, keepPopup, notifyPopupWatch } from './popups.ts';
import { KEEP_POPUP } from '../shared/popup-click.ts';
import { createSerialQueue } from './queue.ts';
import { reconcile } from './reconcile.ts';
import {
  isActionRefresh,
  isCosmeticRequest,
  isSiteInfoRequest,
  isSurveyRequest,
} from './requests.ts';
import { handleUiRequest } from './rpc.ts';
import { handleDynamicScriptlets } from './scriptlets.ts';
import { isExtensionPage } from './sender.ts';
import { RECONCILE_PENDING_KEY } from '../shared/settings.ts';
import { initializeSettings, loadSettings } from './settings-store.ts';
import { siteInfo } from './site-info.ts';

/** Общая очередь: изменения настроек, запоминание хостов, пересборка регистраций и правил. */
const schedule = createSerialQueue();
// Быстрые переходы SPA передаём во фреймы в том же порядке, независимо от сверки DNR.
const schedulePath = createSerialQueue();

function syncState(reason: string): void {
  schedule(async () => {
    await chrome.storage.session.set({ [RECONCILE_PENDING_KEY]: true });
    await reconcile(await initializeSettings());
    await chrome.storage.session.remove(RECONCILE_PENDING_KEY);
  }).catch((error: unknown) => console.error(`Не удалось применить настройки (${reason}):`, error));
}

/**
 * Прошлая сверка настроек не завершилась (settings-change.ts) — довыполняем её при первом же
 * пробуждении service worker: переменная сбрасывается при каждой его остановке.
 */
let awakened = true;
function resumePendingReconcile(): void {
  if (!awakened) return;
  awakened = false;
  schedule(async () => {
    const stored = await chrome.storage.session.get(RECONCILE_PENDING_KEY);
    if (stored[RECONCILE_PENDING_KEY] !== true) return;
    await reconcile(await loadSettings());
    await chrome.storage.session.remove(RECONCILE_PENDING_KEY);
  }).catch((error: unknown) => console.error('Не удалось повторить сверку настроек:', error));
}

// Установка и обновление: набор включённых rulesets после обновления берётся из манифеста,
// поэтому восстанавливаем его из настроек.
chrome.runtime.onInstalled.addListener(({ reason }) => syncState(`onInstalled:${reason}`));
chrome.runtime.onStartup.addListener(() => syncState('onStartup'));

// Вкладка, открытая страницей, может оказаться всплывающим окном с рекламой.
chrome.tabs.onCreated.addListener((tab) => {
  resumePendingReconcile();
  handleTabCreated(tab, schedule).catch((error: unknown) =>
    console.error('Ошибка проверки всплывающего окна:', error),
  );
});

// Сочетание клавиш: включить или выключить защиту на сайте вкладки.
chrome.commands.onCommand.addListener((command, tab) => {
  resumePendingReconcile();
  handleCommand(command, tab, schedule).catch((error: unknown) =>
    console.error('Ошибка выполнения сочетания клавиш:', error),
  );
});

function refreshAction(sender: chrome.runtime.MessageSender): void {
  refreshTabAction(sender).catch((error: unknown) =>
    console.error('Ошибка обновления значка вкладки:', error),
  );
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  resumePendingReconcile();
  if (message === KEEP_POPUP) {
    keepPopup(sender);
    return false;
  }
  if (isActionRefresh(message)) {
    // Страница показана без новой загрузки документа или защита на ней не работает (см.
    // src/content/action.ts). Ответа отправитель не ждёт.
    refreshAction(sender);
    return false;
  }
  if (isPathMessage(message)) {
    schedulePath(() => forwardPathMode(sender, message)).then(sendResponse, () => sendResponse());
    return true;
  }
  if (isSurveyRequest(message)) {
    // Обзор страницы: какие class и id на ней появились — вставить общие селекторы для них.
    handleSurveyRequest(sender, message.tokens, message.quirks === true, message.top, message.token)
      .catch((error: unknown) => {
        console.error('Ошибка обзора страницы:', error);
        return {};
      })
      .then(sendResponse, () => undefined);
    return true;
  }
  if (isCosmeticRequest(message)) {
    // Косметика, скриптлеты entity / «host>>» и сетевые правила для entity — параллельно, каждое
    // со своей обработкой ошибок. Запоминание хостов идёт через общую очередь и может
    // задержаться, поэтому его не ждём.
    const watch = notifyPopupWatch(sender);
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
      .then(
        async (response) => {
          // После ответа документ может снять временную подписку на popup:watch.
          if (watch) await watch;
          sendResponse(response);
        },
        () => undefined,
      );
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
  void handleUiRequest(message, sender, schedule).then(sendResponse);
  return true; // ответ асинхронный
});
