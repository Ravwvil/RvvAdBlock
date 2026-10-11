// Приведение состояния declarativeNetRequest (rulesets, правило области действия, правила для
// entity), скрипта YouTube, скриптлетов и значка в соответствие с настройками.
// Идемпотентно: можно вызывать сколько угодно раз, лишних вызовов API не делается.
// Вызывается при установке/обновлении (набор включённых rulesets не переживает обновление
// расширения), при старте браузера и после каждого изменения настроек.
import { NO_ROOM_KEY, normalizeNoRoom } from '../shared/rulesets-status.ts';
import { enabledLists, type Settings } from '../shared/settings.ts';
import { YOUTUBE_SCRIPT_ID, youtubeScript } from '../shared/youtube.ts';
import { reconcileAction } from './action.ts';
import { syncContentScripts } from './content-scripts.ts';
import { reconcileEntityRules } from './entity-rules.ts';
import { reconcileScriptlets } from './scriptlets.ts';

/** Где защита не работает — одно динамическое правило allowAllRequests (см. scopeRule). */
const SCOPE_RULE_ID = 1;
/** Выше любого правила из списков (там максимум 4), поэтому это правило побеждает всегда. */
const SCOPE_RULE_PRIORITY = 100;

/**
 * Правило области действия защиты: allowAllRequests для main_frame разрешает саму страницу и все
 * запросы внутри неё, включая фреймы. В режиме «all» — для сайтов из белого списка (requestDomains
 * покрывает и поддомены; пустой список — правила нет). В режиме «selected» наоборот: для любой
 * вкладки, кроме включённых сайтов, поэтому на остальных сайтах правила списков не действуют.
 * Действует на вкладки: запросы из service worker сайта к вкладке не привязаны и по-прежнему
 * проходят через правила списков.
 */
function scopeRule(
  settings: Pick<Settings, 'mode' | 'sites' | 'allowlist'>,
): chrome.declarativeNetRequest.Rule | null {
  const selected = settings.mode === 'selected';
  if (!selected && settings.allowlist.length === 0) return null;
  const domains = selected
    ? settings.sites.length > 0 && { excludedRequestDomains: [...settings.sites] }
    : { requestDomains: [...settings.allowlist] };
  return {
    id: SCOPE_RULE_ID,
    priority: SCOPE_RULE_PRIORITY,
    action: { type: 'allowAllRequests' },
    condition: { ...domains, resourceTypes: ['main_frame'] },
  };
}

/**
 * Гарантированный минимум (30 000 правил) достаётся спискам, включённым в манифесте; остальные
 * берут место из общего лимита Chrome, который делят все расширения. Если места не хватает,
 * updateEnabledRulesets отклоняется целиком — тогда списки включаются по одному в порядке
 * приоритета (FILTER_LIST_IDS), а не поместившиеся запоминаются для страницы настроек.
 */
async function reconcileRulesets(settings: Settings): Promise<void> {
  const desired: string[] = settings.enabled ? enabledLists(settings) : [];
  const current = await chrome.declarativeNetRequest.getEnabledRulesets();
  const enableRulesetIds = desired.filter((id) => !current.includes(id));
  const disableRulesetIds = current.filter((id) => !desired.includes(id));
  const noRoom: string[] = [];
  if (enableRulesetIds.length > 0 || disableRulesetIds.length > 0) {
    try {
      await chrome.declarativeNetRequest.updateEnabledRulesets({
        enableRulesetIds,
        disableRulesetIds,
      });
    } catch {
      // Выключение освобождает место — сначала оно.
      if (disableRulesetIds.length > 0) {
        await chrome.declarativeNetRequest.updateEnabledRulesets({ disableRulesetIds });
      }
      for (const id of enableRulesetIds) {
        try {
          await chrome.declarativeNetRequest.updateEnabledRulesets({ enableRulesetIds: [id] });
        } catch (error) {
          console.warn('Список не включён: нет места в общем лимите правил Chrome', id, error);
          noRoom.push(id);
        }
      }
    }
  }
  await saveNoRoom(noRoom);
}

/**
 * Запоминает списки, которым не хватило места. Каждый нужный, но не включённый список пробуется
 * заново при каждой сверке, поэтому прошлый статус не нужен. Пишет, только если он изменился.
 */
async function saveNoRoom(failed: readonly string[]): Promise<void> {
  const stored = await chrome.storage.local.get(NO_ROOM_KEY);
  const before = normalizeNoRoom(stored[NO_ROOM_KEY]);
  const next = normalizeNoRoom(failed);
  if (JSON.stringify(next) !== JSON.stringify(before)) {
    await chrome.storage.local.set({ [NO_ROOM_KEY]: next });
  }
}

/** Сравнение по смыслу: Chrome может вернуть правило с другим порядком полей. */
function sameRule(
  a: chrome.declarativeNetRequest.Rule,
  b: chrome.declarativeNetRequest.Rule,
): boolean {
  const list = (value: readonly string[] | undefined): string => JSON.stringify(value ?? []);
  return (
    a.id === b.id &&
    a.priority === b.priority &&
    a.action.type === b.action.type &&
    list(a.condition.requestDomains) === list(b.condition.requestDomains) &&
    list(a.condition.excludedRequestDomains) === list(b.condition.excludedRequestDomains) &&
    list(a.condition.resourceTypes) === list(b.condition.resourceTypes)
  );
}

/** Управляет только своим правилом (id 1): остальные динамические правила — для entity. */
async function reconcileScope(settings: Settings): Promise<void> {
  const desired = scopeRule(settings);
  const current = (await chrome.declarativeNetRequest.getDynamicRules()).find(
    (rule) => rule.id === SCOPE_RULE_ID,
  );
  const upToDate = desired === null ? !current : !!current && sameRule(current, desired);
  if (upToDate) return;
  // Удаление и добавление в одном вызове — атомарно.
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: current ? [SCOPE_RULE_ID] : [],
    addRules: desired ? [desired] : [],
  });
}

/** Скрипт для рекламы в плеере YouTube: зарегистрирован, только когда он нужен. */
async function reconcileYoutube(settings: Settings): Promise<void> {
  const desired = youtubeScript(settings);
  await syncContentScripts((id) => id === YOUTUBE_SCRIPT_ID, desired ? [desired] : []);
}

/**
 * Шаги независимы: сбой одного (например, не прочитался файл из пакета) не должен оставить без
 * сверки остальные. Ошибки собираются и выходят наружу одной, когда все шаги выполнены.
 */
export async function reconcile(settings: Settings): Promise<void> {
  const steps = [
    reconcileRulesets,
    reconcileScope,
    reconcileEntityRules,
    reconcileYoutube,
    reconcileScriptlets,
    reconcileAction,
  ];
  const errors: unknown[] = [];
  for (const step of steps) {
    try {
      await step(settings);
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) throw new AggregateError(errors, 'Не удалось применить настройки');
}
