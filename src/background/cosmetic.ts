// Косметическая фильтрация: по запросу content script вставляет CSS в документ-отправитель
// через chrome.scripting.insertCSS с origin: "USER". Такие стили не являются частью DOM,
// страница не может их удалить, а user-стили с !important нельзя перебить стилями страницы.
//
// Простые общие селекторы («.class», «#id») вставляются не все сразу, а по содержимому страницы:
// content script сообщает, какие class и id на ней появились (handleSurveyRequest).
//
// Данные (cosmetic/*) лежат в пакете расширения и подгружаются лениво, по шардам.
import {
  cosmeticHash,
  COSMETIC_META_PATH,
  COSMETIC_SIMPLE_PATH,
  genericFilesFor,
  hideCss,
  lookupKeys,
  matchSimple,
  mayHaveDomain,
  prepareSimpleIndex,
  shardPath,
  type CosmeticMeta,
  type Shard,
  type ShardEntry,
  type SimpleIndex,
} from '../shared/cosmetic-format.ts';
import type { FilterListId } from '../shared/filter-lists.ts';
import { hideMode, type PathException, type PathMessage } from '../shared/cosmetic-path.ts';
import { hostnameChain, httpHostOf } from '../shared/domain.ts';
import type { CosmeticResponse, SurveyResponse } from '../shared/messages.ts';
import { markerCss, PROCEDURAL_TOKEN_RE, type ProceduralFilter } from '../shared/procedural.ts';
import { enabledLists } from '../shared/settings.ts';
import { isSiteProtected } from '../shared/site-scope.ts';
import { hostKeys, type SuffixList } from '../shared/psl.ts';
import { loadSuffixList } from './psl.ts';
import { packageFiles } from './package-files.ts';
import { senderDocument } from './sender.ts';
import { loadSettings } from './settings-store.ts';

export interface CosmeticPlan {
  /** CSS-файлы из пакета (общие селекторы списков). */
  readonly files: string[];
  /** CSS-строка: доменные селекторы, общие селекторы с исключениями и стили. */
  readonly css: string;
  /** Процедурные фильтры для content script. */
  readonly procedural: ProceduralFilter[];
  /** Сколько правил написано именно для этого сайта: скрытие, стили и процедурные фильтры. */
  readonly specific: number;
}

interface PreparedMeta {
  readonly meta: CosmeticMeta;
  readonly elemhide: ReadonlySet<string>;
  readonly generichide: ReadonlySet<string>;
  /** Общий CSS без доменных поправок, только для последнего набора списков. */
  genericCss?: { lists: string; css: string };
}

const loadMetaFile = packageFiles((meta: CosmeticMeta): PreparedMeta => ({
  meta,
  elemhide: new Set(meta.elemhide),
  generichide: new Set(meta.generichide),
}));
const loadMeta = (): Promise<PreparedMeta> => loadMetaFile(COSMETIC_META_PATH);
const loadSimpleFile = packageFiles(prepareSimpleIndex);
const loadSimple = (): Promise<SimpleIndex> => loadSimpleFile(COSMETIC_SIMPLE_PATH);
const loadShard = packageFiles((shard: Shard) => shard);
const loadCss = packageFiles((css: string) => css, 'text');

interface CosmeticScope {
  readonly prepared: PreparedMeta;
  /** Ключи поиска записей хоста фрейма в шардах. */
  readonly keys: readonly { key: string; hash: number }[];
  readonly lists: readonly FilterListId[];
  /** false — на хосте $generichide: общие селекторы не применяются. */
  readonly allowGeneric: boolean;
  readonly paths?: { own: PathException[]; top: PathException[] };
}

function pathRules(
  meta: CosmeticMeta,
  keys: readonly string[],
  lists: readonly FilterListId[],
): PathException[] {
  const result: PathException[] = [];
  if (meta.paths) {
    for (const key of keys) {
      if (!Object.hasOwn(meta.paths, key)) continue;
      for (const rule of meta.paths[key] ?? []) if (lists.includes(rule.list)) result.push(rule);
    }
  }
  return result;
}

/** null — косметика на этой странице не применяется ($elemhide, $document). */
function scopeFor(
  prepared: PreparedMeta,
  suffixes: SuffixList,
  frameHost: string,
  topHost: string | null,
  lists: readonly FilterListId[],
): CosmeticScope | null {
  // Одно вычисление цепочки доменов и entity на хост для всех видов исключений и шардов.
  const frame = lookupKeys(frameHost, suffixes, prepared.meta.patterns);
  const page = topHost && topHost !== frameHost ? hostKeys(topHost, suffixes) : frame;
  const matches = (domains: ReadonlySet<string>) =>
    frame.some((key) => domains.has(key)) ||
    (page !== frame && page.some((key) => domains.has(key)));
  if (matches(prepared.elemhide)) return null;
  const allowGeneric = !matches(prepared.generichide);
  const keys = frame.map((key) => ({
    key,
    hash: cosmeticHash(key),
  }));
  const own = pathRules(prepared.meta, frame, lists);
  const top = page === frame ? own : pathRules(prepared.meta, page, lists);
  return {
    prepared,
    keys,
    lists,
    allowGeneric,
    ...(own.length || top.length ? { paths: { own, top } } : {}),
  };
}

/** Файлы с общими селекторами — известны сразу, без загрузки шардов. */
function genericFiles(scope: CosmeticScope): string[] {
  if (!scope.allowGeneric) return [];
  return genericFilesFor(scope.prepared.meta, scope.lists);
}

/** Один промис на файл в packageFiles, даже если несколько ключей попали в один шард. */
async function listEntries(scope: CosmeticScope, id: FilterListId): Promise<ShardEntry[]> {
  const { lists, shardCount } = scope.prepared.meta;
  const index = lists[id]?.domainIndex;
  if (!index?.length) return [];
  const matches = scope.keys.filter(({ hash }) => mayHaveDomain(index, hash));
  if (!matches.length) return [];
  const entries = await Promise.all(
    matches.map(async ({ key, hash }) => {
      const shard = await loadShard(shardPath(id, hash % shardCount));
      return Object.hasOwn(shard, key) ? shard[key] : undefined;
    }),
  );
  return entries.filter((entry): entry is ShardEntry => entry !== undefined);
}

function exceptionsOf(entries: readonly ShardEntry[]): ReadonlySet<string> {
  return new Set(entries.flatMap((entry) => entry.x ?? []));
}

/** Доменные селекторы, общие селекторы с исключениями, стили и процедурные фильтры хоста. */
async function specificData(
  scope: CosmeticScope,
  separate = false,
): Promise<Omit<CosmeticPlan, 'files'> & { conditional?: string }> {
  const { meta } = scope.prepared;
  // Начинаем чтение сразу для всех списков. Объединяем в исходном порядке приоритетов.
  const byList = await Promise.all(
    scope.lists.map(async (id) => [id, await listEntries(scope, id)] as const),
  );
  // Без доменных записей и исключений одни и те же сотни селекторов можно собрать
  // и отсортировать один раз для всех документов. Хосты в кэш не попадают.
  const cacheKey =
    !separate && scope.allowGeneric && byList.every(([, entries]) => entries.length === 0)
      ? scope.lists.join(',')
      : null;
  const cached = scope.prepared.genericCss;
  if (cached?.lists === cacheKey) return { css: cached.css, procedural: [], specific: 0 };

  const selectors = new Set<string>();
  const specific = new Set<string>();
  const styles = new Map<string, string>();
  const procedural = new Map<string, ProceduralFilter>();
  for (const [id, entries] of byList) {
    const listMeta = meta.lists[id];
    if (!listMeta) continue;
    const except = exceptionsOf(entries);
    if (scope.allowGeneric) {
      for (const s of listMeta.conditional) if (!except.has(s)) selectors.add(s);
    }
    for (const entry of entries) {
      for (const s of entry.h ?? []) if (!except.has(s)) specific.add(s);
      for (const [k, css] of entry.s ?? []) if (!except.has(k)) styles.set(k, css);
      for (const [k, filter] of entry.p ?? []) if (!except.has(k)) procedural.set(k, filter);
    }
  }
  const styleCss = [...styles.keys()]
    .sort()
    .map((k) => `${styles.get(k) ?? ''}\n`)
    .join('');
  const css =
    hideCss(separate ? [...specific].sort() : [...new Set([...selectors, ...specific])].sort()) +
    styleCss;
  if (cacheKey !== null) scope.prepared.genericCss = { lists: cacheKey, css };
  return {
    css,
    ...(separate ? { conditional: hideCss([...selectors].sort()) } : {}),
    procedural: [...procedural.keys()].sort().map((k) => procedural.get(k) as ProceduralFilter),
    specific: specific.size + styles.size + procedural.size,
  };
}

/**
 * Вставка CSS в документ. Пока читаются остальные данные, документ может исчезнуть (переход,
 * закрытие вкладки) — отказ до allSettled не должен остаться необработанным, поэтому промис
 * никогда не отклоняется.
 */
function insertCss(injection: chrome.scripting.CSSInjection): Promise<void> {
  return chrome.scripting.insertCSS({ ...injection, origin: 'USER' }).catch(() => undefined);
}

/**
 * Какие стили вставить в документ с хостом frameHost внутри вкладки с хостом topHost.
 * Возвращает null, если косметика на этой странице не применяется.
 */
export async function planCosmetics(
  frameHost: string,
  topHost: string | null,
  lists: readonly FilterListId[],
): Promise<CosmeticPlan | null> {
  const [prepared, suffixes] = await Promise.all([loadMeta(), loadSuffixList()]);
  const scope = scopeFor(prepared, suffixes, frameHost, topHost, lists);
  if (!scope) return null;
  return { files: genericFiles(scope), ...(await specificData(scope)) };
}

const NOTHING: CosmeticResponse = { procedural: [] };

/** Два уровня стилей для SPA. Только проверенное имя атрибута, ни одного адреса в CSS. */
function scopedCss(token: string, generic: string, specific = ''): string {
  const attr = `${token}-path`;
  return (
    (generic ? `@scope (:root[${attr}="all"]) {\n${generic}\n}\n` : '') +
    (specific ? `@scope (:root[${attr}]) {\n${specific}\n}\n` : '')
  );
}

/** Только главный документ защищённой вкладки может обновить режим её фреймов. */
export async function forwardPathMode(
  sender: chrome.runtime.MessageSender,
  message: PathMessage,
): Promise<void> {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0) return;
  const doc = senderDocument(sender);
  if (!doc || doc.own !== httpHostOf(sender.tab?.url)) return;
  const settings = await loadSettings();
  if (!isSiteProtected(settings, doc.own)) return;
  if (!pathRules((await loadMeta()).meta, hostnameChain(doc.own), enabledLists(settings)).length)
    return;
  await chrome.tabs
    .sendMessage(doc.target.tabId, { type: 'cosmetic:path', mode: message.mode, host: doc.own })
    .catch(() => undefined);
}

/**
 * Обрабатывает запрос content script: решает, нужна ли косметика, вставляет CSS и возвращает
 * процедурные фильтры. token — имя атрибута-маркера, выбранное content script: CSS для него
 * (скрытие и стили процедурных фильтров) вставляется здесь же.
 */
export async function handleCosmeticRequest(
  sender: chrome.runtime.MessageSender,
  token?: string,
  reportedTop?: string | null,
): Promise<CosmeticResponse> {
  const doc = senderDocument(sender, reportedTop);
  if (!doc) return NOTHING;

  // Параллельно: настройки, метаданные косметики и список публичных суффиксов (после «холодного»
  // старта SW это экономит время).
  const [settings, prepared, suffixes] = await Promise.all([
    loadSettings(),
    loadMeta(),
    loadSuffixList(),
  ]);

  // Защита включается и выключается для всей вкладки, включая фреймы, — как и правило
  // allowAllRequests: решает сайт вкладки (список включённых сайтов или белый список).
  if (!isSiteProtected(settings, doc.top)) return NOTHING;
  const scope = scopeFor(prepared, suffixes, doc.own, doc.top, enabledLists(settings));
  if (!scope) return NOTHING;

  const { target } = doc;
  const injections: Promise<void>[] = [];
  // Общий CSS вставляем сразу, не дожидаясь шардов с доменными селекторами.
  const files = genericFiles(scope);
  const paths = scope.paths;
  if (paths && (!token || !PROCEDURAL_TOKEN_RE.test(token))) return NOTHING;
  if (files.length > 0 && !paths) {
    injections.push(insertCss({ target, files }));
  }
  const [{ css, procedural, conditional }, sheets] = await Promise.all([
    specificData(scope, !!paths),
    paths ? Promise.all(files.map(loadCss)) : [],
  ]);
  const useProcedural = procedural.length > 0 && !!token && PROCEDURAL_TOKEN_RE.test(token);
  const markers = useProcedural
    ? markerCss(
        token,
        procedural.flatMap((f) => (f.action[0] === 'style' ? [f.action[1]] : [])),
      )
    : '';
  if (paths && token) {
    const styles = scopedCss(token, sheets.join('\n') + (conditional ?? ''), css + markers);
    if (styles) await insertCss({ target, css: styles });
    const subframe = sender.frameId !== 0 && reportedTop !== undefined;
    const url = sender.tab?.url;
    // У пререндера tab.url относится к другой странице. Дождёмся режима при активации.
    const top =
      subframe && paths.top.length
        ? sender.documentLifecycle !== 'prerender' && url && httpHostOf(url) === doc.top
          ? hideMode(paths.top, new URL(url).pathname)
          : 'none'
        : undefined;
    return { procedural, paths: { own: paths.own, ...(top ? { top } : {}) } };
  }
  if (css || markers) {
    injections.push(insertCss({ target, css: css + markers }));
  }
  // Документ мог уже исчезнуть (переход, закрытие вкладки) — это не ошибка.
  await Promise.allSettled(injections);
  return useProcedural ? { procedural } : NOTHING;
}

const STOP: SurveyResponse = { stop: true };
const CONTINUE: SurveyResponse = {};

/**
 * Обрабатывает обзор страницы от content script: tokens — «.class» и «#id», которые на ней
 * появились. Вставляет CSS для простых общих селекторов, которые им соответствуют. Текст токенов
 * в CSS не попадает: вставляются только селекторы из таблицы пакета. Ответ stop — общие
 * селекторы на этой странице не применяются вовсе.
 */
export async function handleSurveyRequest(
  sender: chrome.runtime.MessageSender,
  tokens: readonly string[],
  quirks: boolean,
  reportedTop?: string | null,
  token?: string,
): Promise<SurveyResponse> {
  const doc = senderDocument(sender, reportedTop);
  if (!doc) return STOP;

  const settings = await loadSettings();
  if (!isSiteProtected(settings, doc.top)) return STOP;
  const [prepared, suffixes] = await Promise.all([loadMeta(), loadSuffixList()]);
  const scope = scopeFor(prepared, suffixes, doc.own, doc.top, enabledLists(settings));
  if (!scope?.allowGeneric) return STOP;
  if (scope.paths && (!token || !PROCEDURAL_TOKEN_RE.test(token))) return STOP;

  const simple = await loadSimple();
  const matched = matchSimple(simple, tokens, scope.lists, quirks);
  if (matched.size === 0) return CONTINUE;

  // Селектор скрывает, если хотя бы в одном включённом списке у него нет исключения для хоста.
  let used = 0;
  for (const mask of matched.values()) used |= mask;
  const bitOf = (id: FilterListId): number => simple.bits.get(id) ?? 0;
  const lists = scope.lists.filter((id) => (bitOf(id) & used) !== 0);
  const excepts = new Map(
    await Promise.all(
      lists.map(async (id) => {
        const entries = await listEntries(scope, id);
        return [id, exceptionsOf(entries)] as const;
      }),
    ),
  );
  const selectors: string[] = [];
  for (const [selector, mask] of matched) {
    const hides = lists.some(
      (id) => (bitOf(id) & mask) !== 0 && excepts.get(id)?.has(selector) !== true,
    );
    if (hides) selectors.push(selector);
  }
  if (selectors.length === 0) return CONTINUE;
  try {
    const css = hideCss(selectors.sort());
    await chrome.scripting.insertCSS({
      target: doc.target,
      css: scope.paths && token ? scopedCss(token, css) : css,
      origin: 'USER',
    });
  } catch {
    // Документ мог уже исчезнуть (переход, закрытие вкладки) — это не ошибка.
  }
  return CONTINUE;
}
