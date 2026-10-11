// Сочетания клавиш расширения (ключ commands манифеста; разрешение для них не нужно).
import { httpHostOf } from '../shared/domain.ts';
import type { UiRequest } from '../shared/messages.ts';
import type { Settings } from '../shared/settings.ts';
import { isSiteProtected } from '../shared/site-scope.ts';
import type { SerialQueue } from './queue.ts';
import { changeSettings } from './rpc.ts';

/** Включить или выключить защиту на сайте текущей вкладки и перезагрузить её. */
export const TOGGLE_SITE_COMMAND = 'toggle-site';

/**
 * Запрос, который переключает защиту на сайте host, — тот же, что отправляет переключатель в
 * popup. null — расширение выключено: менять список сайтов незаметно для пользователя незачем.
 */
export function toggleSiteRequest(settings: Settings, host: string): UiRequest | null {
  if (!settings.enabled) return null;
  const on = isSiteProtected(settings, host);
  if (settings.mode === 'selected') return { type: on ? 'disableSite' : 'enableSite', host };
  return { type: on ? 'allowSite' : 'disallowSite', host };
}

/**
 * tab — вкладка, в которой нажато сочетание. Её адрес доступен благодаря host_permissions; на
 * служебных страницах (chrome://, магазин расширений) его нет, и команда ничего не делает.
 */
export async function handleCommand(
  command: string,
  tab: chrome.tabs.Tab | undefined,
  queue: SerialQueue,
): Promise<void> {
  if (command !== TOGGLE_SITE_COMMAND) return;
  const host = httpHostOf(tab?.url);
  if (tab?.id === undefined || !host) return;
  const changed = await changeSettings(queue, (current) => toggleSiteRequest(current, host));
  // Скрытие и скриптлеты применяются при загрузке страницы — поэтому сразу перезагрузка.
  if (changed) await chrome.tabs.reload(tab.id);
}
