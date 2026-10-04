// Динамические правила DNR для entity-доменов («site.*» в $domain=). Шаблоны правил лежат в
// пакете (entity-rules.json). Заранее создать правила нельзя: неизвестно, на каких доменах верхнего
// уровня живёт сайт. Поэтому хост, подходящий под entity, запоминается при первом визите (по
// запросу content script), и для него создаётся динамическое правило — оно начинает действовать
// через несколько десятков миллисекунд, а со следующего визита работает с самого начала.
//
// Правила переживают перезапуск браузера и обновление расширения; reconcileEntityRules лишь
// сверяет их с шаблонами, настройками и запомненными хостами.
import {
  addEntityHosts,
  ENTITY_HOSTS_KEY,
  ENTITY_RULE_ID_BASE,
  ENTITY_RULES_PATH,
  entityDynamicRules,
  isExactEntityMatch,
  isPermissiveTemplate,
  matchEntities,
  normalizeEntityHosts,
  type EntityHosts,
  type EntityRulesFile,
} from '../shared/entity-rules.ts';
import { enabledLists, type Settings } from '../shared/settings.ts';
import { isSiteProtected } from '../shared/site-scope.ts';
import { stableStringify } from '../shared/stable-json.ts';
import type { Schedule } from './queue.ts';
import { documentHosts } from './sender.ts';
import { loadSettings } from './settings-store.ts';

interface PreparedEntityRules {
  readonly file: EntityRulesFile;
  /** Все entity из шаблонов — чтобы быстро понять, нужен ли хост вообще. */
  readonly entities: ReadonlySet<string>;
  /** Entity разрешающих шаблонов: им годится и неточное совпадение с хостом. */
  readonly permissive: ReadonlySet<string>;
}

let filePromise: Promise<PreparedEntityRules> | null = null;

function loadEntityRules(): Promise<PreparedEntityRules> {
  filePromise ??= fetch(chrome.runtime.getURL(ENTITY_RULES_PATH)).then(async (response) => {
    if (!response.ok) {
      throw new Error(`Не удалось загрузить ${ENTITY_RULES_PATH}: ${response.status}`);
    }
    const file = (await response.json()) as EntityRulesFile;
    return {
      file,
      entities: new Set(file.templates.flatMap((t) => t.entities)),
      permissive: new Set(file.templates.filter(isPermissiveTemplate).flatMap((t) => t.entities)),
    };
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
  // Сравнение по смыслу: Chrome может вернуть правило с другим порядком полей.
  const currentById = new Map(current.map((rule) => [rule.id, stableStringify(rule)]));
  const desiredIds = new Set(desired.map((rule) => rule.id));

  const addRules = desired.filter((rule) => currentById.get(rule.id) !== stableStringify(rule));
  const removeRuleIds = [
    ...current.filter((rule) => !desiredIds.has(rule.id)).map((rule) => rule.id),
    ...addRules.filter((rule) => currentById.has(rule.id)).map((rule) => rule.id),
  ];
  if (addRules.length === 0 && removeRuleIds.length === 0) return;
  // Удаление и добавление в одном вызове — атомарно.
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });
}

/**
 * Запоминает хост документа-отправителя, если он подходит под entity из шаблонов и ещё не
 * запомнен, и создаёт для него правила. Вызывается по запросу content script, то есть только на
 * сайтах с включённой защитой. Хосты из окна инкогнито не запоминаются: запись в хранилище и
 * правило пережили бы его закрытие.
 */
export async function handleEntityHost(
  sender: chrome.runtime.MessageSender,
  schedule: Schedule,
  reportedTop?: string | null,
): Promise<void> {
  if (sender.tab?.incognito) return;
  const { own, top } = documentHosts(sender, reportedTop);
  if (!own) return;

  const [settings, prepared] = await Promise.all([loadSettings(), loadEntityRules()]);
  if (!isSiteProtected(settings, top)) return;
  // Запоминаются только пары, по которым будет создано хотя бы одно правило.
  const pairs = matchEntities(own, prepared.entities).filter(
    ([entity, domain]) => isExactEntityMatch(entity, domain) || prepared.permissive.has(entity),
  );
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
