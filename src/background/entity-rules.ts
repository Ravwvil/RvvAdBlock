// Динамические правила DNR для entity-доменов («site.*» в $domain=). Шаблоны правил лежат в
// пакете (entity-rules.json). Заранее создать правила нельзя: неизвестно, на каких доменах верхнего
// уровня живёт сайт. Поэтому хост, подходящий под entity, запоминается при первом визите (по
// запросу content script), и для него создаётся динамическое правило — оно начинает действовать
// через несколько десятков миллисекунд, а со следующего визита работает с самого начала.
//
// Правила переживают перезапуск браузера и обновление расширения; reconcileEntityRules лишь
// сверяет их с шаблонами, настройками и запомненными хостами.
import { httpHostOf } from '../shared/domain.ts';
import {
  addEntityHosts,
  ENTITY_HOSTS_KEY,
  ENTITY_RULE_ID_BASE,
  ENTITY_RULES_PATH,
  entityDynamicRules,
  matchEntities,
  normalizeEntityHosts,
  type EntityHosts,
  type EntityRulesFile,
} from '../shared/entity-rules.ts';
import type { Settings } from '../shared/settings.ts';
import { isSiteProtected } from '../shared/site-scope.ts';
import { enabledLists } from './cosmetic.ts';
import { loadSettings } from './settings-store.ts';

interface PreparedEntityRules {
  readonly file: EntityRulesFile;
  /** Все entity из шаблонов — чтобы быстро понять, нужен ли хост вообще. */
  readonly entities: ReadonlySet<string>;
}

let filePromise: Promise<PreparedEntityRules> | null = null;

function loadEntityRules(): Promise<PreparedEntityRules> {
  filePromise ??= fetch(chrome.runtime.getURL(ENTITY_RULES_PATH)).then(async (response) => {
    if (!response.ok) {
      throw new Error(`Не удалось загрузить ${ENTITY_RULES_PATH}: ${response.status}`);
    }
    const file = (await response.json()) as EntityRulesFile;
    return { file, entities: new Set(file.templates.flatMap((t) => t.entities)) };
  });
  // Ошибку не кэшируем — следующий вызов попробует снова.
  filePromise.catch(() => (filePromise = null));
  return filePromise;
}

/** Сбрасывает кэш (для тестов). */
export function resetEntityRulesCache(): void {
  filePromise = null;
}

async function loadEntityHosts(): Promise<EntityHosts> {
  const stored = await chrome.storage.local.get(ENTITY_HOSTS_KEY);
  return normalizeEntityHosts(stored[ENTITY_HOSTS_KEY]);
}

type Rule = chrome.declarativeNetRequest.Rule;

/** JSON с отсортированными ключами: Chrome может вернуть правило с другим порядком полей. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Приводит динамические правила для entity в соответствие с настройками и запомненными хостами.
 * Трогает только свои правила (id от ENTITY_RULE_ID_BASE) и только те, что изменились.
 */
export async function reconcileEntityRules(settings: Settings): Promise<void> {
  const desired = settings.enabled
    ? // Шаблон из пакета — данные той же формы, что правило DNR, но без id и доменов.
      (entityDynamicRules(
        (await loadEntityRules()).file,
        enabledLists(settings),
        await loadEntityHosts(),
      ) as Rule[])
    : [];
  const current = (await chrome.declarativeNetRequest.getDynamicRules()).filter(
    (rule) => rule.id >= ENTITY_RULE_ID_BASE,
  );
  const currentById = new Map(current.map((rule) => [rule.id, stable(rule)]));
  const desiredIds = new Set(desired.map((rule) => rule.id));

  const addRules = desired.filter((rule) => currentById.get(rule.id) !== stable(rule));
  const removeRuleIds = [
    ...current.filter((rule) => !desiredIds.has(rule.id)).map((rule) => rule.id),
    ...addRules.filter((rule) => currentById.has(rule.id)).map((rule) => rule.id),
  ];
  if (addRules.length === 0 && removeRuleIds.length === 0) return;
  // Удаление и добавление в одном вызове — атомарно.
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });
}

/** Последовательное выполнение изменений (та же очередь, что у настроек). */
export type Schedule = (task: () => Promise<void>) => Promise<void>;

/**
 * Запоминает хост документа-отправителя, если он подходит под entity из шаблонов и ещё не
 * запомнен, и создаёт для него правила. Вызывается по запросу content script, то есть только на
 * сайтах с включённой защитой.
 */
export async function handleEntityHost(
  sender: chrome.runtime.MessageSender,
  schedule: Schedule,
): Promise<void> {
  // Для about:blank и подобных фреймов берём origin документа.
  const own = httpHostOf(sender.url) ?? httpHostOf(sender.origin);
  if (!own) return;
  const top = sender.frameId === 0 ? own : httpHostOf(sender.tab?.url);

  const [settings, prepared] = await Promise.all([loadSettings(), loadEntityRules()]);
  if (!isSiteProtected(settings, top)) return;
  const pairs = matchEntities(own, prepared.entities);
  if (pairs.length === 0) return;
  // Чаще всего хост уже запомнен — тогда очередь не нужна.
  const known = await loadEntityHosts();
  if (addEntityHosts(known, pairs) === known) return;

  await schedule(async () => {
    const current = await loadEntityHosts();
    const next = addEntityHosts(current, pairs);
    if (next === current) return;
    await chrome.storage.local.set({ [ENTITY_HOSTS_KEY]: next });
    await reconcileEntityRules(await loadSettings());
  });
}
