// Динамические правила DNR для entity-доменов («site.*» в $domain=). Шаблоны правил лежат в
// пакете (entity-rules.json). Заранее создать правила нельзя: неизвестно, на каких доменах верхнего
// уровня живёт сайт. Поэтому хост, подходящий под entity, запоминается при первом визите (по
// запросу content script), и для него создаётся динамическое правило — оно начинает действовать
// через несколько десятков миллисекунд, а со следующего визита работает с самого начала.
//
// Правила переживают перезапуск браузера и обновление расширения; reconcileEntityRules лишь
// сверяет их с шаблонами, настройками и запомненными хостами.
import {
  ENTITY_HOSTS_KEY,
  ENTITY_RULE_ID_BASE,
  ENTITY_RULES_PATH,
  entityDynamicRules,
  matchEntities,
  type EntityRulesFile,
} from '../shared/entity-rules.ts';
import { addHostPairs } from '../shared/host-pairs.ts';
import { enabledLists, type Settings } from '../shared/settings.ts';
import { isSiteProtected } from '../shared/site-scope.ts';
import { stableStringify } from '../shared/stable-json.ts';
import { hostStore } from './host-store.ts';
import { packageFiles } from './package-files.ts';
import { loadSuffixList } from './psl.ts';
import type { Schedule } from './queue.ts';
import { senderDocument } from './sender.ts';
import { loadSettings } from './settings-store.ts';

const hosts = hostStore(ENTITY_HOSTS_KEY);
const load = packageFiles((file: EntityRulesFile) => ({
  file,
  /** Все entity из шаблонов — чтобы быстро понять, нужен ли хост вообще. */
  entities: new Set(file.templates.flatMap((t) => t.entities)),
}));
const loadEntityRules = () => load(ENTITY_RULES_PATH);

type Rule = chrome.declarativeNetRequest.Rule;

/**
 * Приводит динамические правила для entity в соответствие с настройками и запомненными хостами.
 * Трогает только свои правила (id от ENTITY_RULE_ID_BASE) и только те, что изменились.
 */
export async function reconcileEntityRules(settings: Settings): Promise<void> {
  const known = settings.enabled ? await hosts.load() : [];
  let desired: Rule[] = [];
  if (known.length > 0) {
    const [{ file }, suffixes] = await Promise.all([loadEntityRules(), loadSuffixList()]);
    desired = entityDynamicRules(file, enabledLists(settings), known, suffixes) as Rule[];
  }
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
  const doc = senderDocument(sender, reportedTop);
  if (!doc || doc.incognito) return;

  const [settings, prepared, suffixes] = await Promise.all([
    loadSettings(),
    loadEntityRules(),
    loadSuffixList(),
  ]);
  if (!isSiteProtected(settings, doc.top)) return;
  const pairs = matchEntities(doc.own, prepared.entities, suffixes);
  if (pairs.length === 0) return;
  // Чаще всего хост уже запомнен — тогда очередь не нужна.
  const known = await hosts.load();
  if (addHostPairs(known, pairs) === known) return;

  await schedule(async () => {
    const current = await loadSettings();
    if (isSiteProtected(current, doc.top) && (await hosts.remember(pairs))) {
      await reconcileEntityRules(current);
    }
  });
}
