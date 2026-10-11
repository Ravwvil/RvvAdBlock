// Значок расширения: показывает, работает ли защита на сайте вкладки.
//
// Три вида: «on» — защита работает (красный), «idle» — расширение включено, но на этом сайте
// защита не работает (красный контур), «off» — расширение выключено (серый).
//
// Вид по умолчанию — тот, что верен для вкладки, о которой расширение ничего не знает: в режиме
// «selected» это «idle», в режиме «all» — «on». Вид отдельной вкладки ставится поверх него:
// - при сверке настроек — всем открытым вкладкам по их адресу;
// - по сообщению content script из главного фрейма страницы (он уже будит service worker ради
//   косметики, а на сайте из белого списка присылает отдельный запрос).
// После перехода на другую страницу Chrome сам возвращает вкладке вид по умолчанию, поэтому в
// режиме «selected» невключённые сайты service worker не будят.
import { httpHostOf } from '../shared/domain.ts';
import type { Settings } from '../shared/settings.ts';
import { isSiteProtected, type SiteScope } from '../shared/site-scope.ts';
import { documentHosts } from './sender.ts';
import { loadSettings } from './settings-store.ts';

export type ActionState = 'on' | 'idle' | 'off';

const BADGE_BACKGROUND = '#b71c1c';
const BADGE_TEXT = '#ffffff';

const ICON_SIZES = [16, 32] as const;
const ICON_NAME: Record<ActionState, string> = { on: 'icon', idle: 'icon-idle', off: 'icon-off' };
/** Ключи локализации подсказки значка. */
const TITLE_KEY: Record<ActionState, string> = {
  on: 'actionTitleOn',
  idle: 'actionTitleIdle',
  off: 'actionTitleOff',
};

const iconPaths = (state: ActionState): Record<string, string> =>
  Object.fromEntries(
    ICON_SIZES.map((size) => [String(size), `/icons/${ICON_NAME[state]}-${size}.png`]),
  );

/** Вид значка для вкладки сайта host (null — адрес неизвестен или это не http(s)). */
export function actionState(scope: SiteScope, host: string | null): ActionState {
  if (!scope.enabled) return 'off';
  return isSiteProtected(scope, host) ? 'on' : 'idle';
}

/** Вид значка у вкладки, для которой он не задан отдельно. */
export function defaultActionState(scope: Pick<SiteScope, 'enabled' | 'mode'>): ActionState {
  if (!scope.enabled) return 'off';
  return scope.mode === 'all' ? 'on' : 'idle';
}

/** Значок и подсказка: без tabId — вид по умолчанию, с tabId — вид одной вкладки. */
async function show(state: ActionState, tabId?: number): Promise<void> {
  const target = tabId === undefined ? {} : { tabId };
  await Promise.all([
    chrome.action.setIcon({ ...target, path: iconPaths(state) }),
    chrome.action.setTitle({ ...target, title: chrome.i18n.getMessage(TITLE_KEY[state]) }),
  ]);
}

/**
 * Приводит значок в соответствие с настройками: счётчик, вид по умолчанию и вид каждой открытой
 * вкладки. Вкладкам вид задаётся явно всем подряд: настройки меняются, а страница остаётся, и сам
 * Chrome вид вкладки не пересчитает. Адрес вкладки доступен благодаря host_permissions.
 */
export async function reconcileAction(settings: Settings): Promise<void> {
  // Счётчик заблокированного на значке — средствами Chrome, без declarativeNetRequestFeedback.
  await chrome.declarativeNetRequest.setExtensionActionOptions({
    displayActionCountAsBadgeText: settings.enabled,
  });
  if (!settings.enabled) await chrome.action.setBadgeText({ text: '' });
  await chrome.action.setBadgeBackgroundColor({ color: BADGE_BACKGROUND });
  await chrome.action.setBadgeTextColor({ color: BADGE_TEXT });
  await show(defaultActionState(settings));
  const tabs = await chrome.tabs.query({});
  // Вкладка могла закрыться, пока шла сверка, — это не ошибка.
  await Promise.allSettled(
    tabs.flatMap((tab) =>
      tab.id === undefined ? [] : [show(actionState(settings, httpHostOf(tab.url)), tab.id)],
    ),
  );
}

/**
 * Обновляет значок вкладки по сообщению content script. Учитывается только главный фрейм
 * показанной страницы (frameId 0): у страницы, которую Chrome загружает заранее, он не нулевой, а
 * sender.tab — вкладка с другой страницей. Что показать, решают настройки и адрес отправителя,
 * а не содержимое сообщения.
 */
export async function refreshTabAction(sender: chrome.runtime.MessageSender): Promise<void> {
  const tabId = sender.tab?.id;
  if (tabId === undefined || tabId < 0 || sender.frameId !== 0) return;
  const settings = await loadSettings();
  await show(actionState(settings, documentHosts(sender).top), tabId);
}
