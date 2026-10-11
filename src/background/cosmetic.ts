// Косметическая фильтрация: по запросу content script вставляет CSS в документ-отправитель
// через chrome.scripting.insertCSS с origin: "USER". Такие стили не являются частью DOM,
// страница не может их удалить, а user-стили с !important нельзя перебить стилями страницы.
//
// Простые общие селекторы («.class», «#id») вставляются не все сразу, а по содержимому страницы:
// content script сообщает, какие class и id на ней появились (handleSurveyRequest).
//
// Данные (cosmetic/*) лежат в пакете расширения и подгружаются лениво, по шардам.
// Кэш в памяти — только оптимизация: после остановки service worker он строится заново.
import { isSiteProtected } from '../shared/allowlist.ts';
import {
  chainIntersects,
  COSMETIC_META_PATH,
  COSMETIC_SIMPLE_PATH,
  genericFilesFor,
  hideCss,
  lookupKeys,
  matchSimple,
  prepareSimpleIndex,
  shardIndex,
  shardPath,
  type CosmeticMeta,
  type GenericSimpleFile,
  type Shard,
  type SimpleIndex,
} from '../shared/cosmetic-format.ts';
import type { FilterListId } from '../shared/filter-lists.ts';
import type { SurveyResponse } from '../shared/messages.ts';
import { markerCss, PROCEDURAL_TOKEN_RE, type ProceduralFilter } from '../shared/procedural.ts';
import { enabledLists } from '../shared/settings.ts';
import type { SuffixList } from '../shared/psl.ts';
import { loadSuffixList } from './psl.ts';
import { documentHosts } from './sender.ts';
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

/** Ответ content script на cosmetic:request. */
export interface CosmeticResponse {
  readonly procedural: readonly ProceduralFilter[];
}

interface PreparedMeta {
  readonly meta: CosmeticMeta;
  readonly elemhide: ReadonlySet<string>;
  readonly generichide: ReadonlySet<string>;
}

let metaPromise: Promise<PreparedMeta> | null = null;
let simplePromise: Promise<SimpleIndex> | null = null;
const shardCache = new Map<string, Promise<Shard>>();

async function fetchJson<T>(path: string): Promise<T> {
  const response = await fetch(chrome.runtime.getURL(path));
  if (!response.ok) throw new Error(`Не удалось загрузить ${path}: ${response.status}`);
  return (await response.json()) as T;
}

function loadMeta(): Promise<PreparedMeta> {
  metaPromise ??= fetchJson<CosmeticMeta>(COSMETIC_META_PATH).then((meta) => ({
    meta,
    elemhide: new Set(meta.elemhide),
    generichide: new Set(meta.generichide),
  }));
  // Ошибку не кэшируем — следующий запрос попробует снова.
  metaPromise.catch(() => (metaPromise = null));
  return metaPromise;
}

function loadSimple(): Promise<SimpleIndex> {
  simplePromise ??= fetchJson<GenericSimpleFile>(COSMETIC_SIMPLE_PATH).then(prepareSimpleIndex);
  simplePromise.catch(() => (simplePromise = null));
  return simplePromise;
}

function loadShard(path: string): Promise<Shard> {
  let shard = shardCache.get(path);
  if (!shard) {
    shard = fetchJson<Shard>(path);
    shardCache.set(path, shard);
    shard.catch(() => shardCache.delete(path));
  }
  return shard;
}

/** Сбрасывает кэши (для тестов). */
export function resetCosmeticCache(): void {
  metaPromise = null;
  simplePromise = null;
  shardCache.clear();
}

interface CosmeticScope {
  readonly prepared: PreparedMeta;
  /** Ключи поиска записей хоста фрейма в шардах. */
  readonly keys: readonly string[];
  readonly lists: readonly FilterListId[];
  /** false — на хосте $generichide: общие селекторы не применяются. */
  readonly allowGeneric: boolean;
}

/** null — косметика на этой странице не применяется ($elemhide, $document). */
function scopeFor(
  prepared: PreparedMeta,
  suffixes: SuffixList,
  frameHost: string,
  topHost: string | null,
  lists: readonly FilterListId[],
): CosmeticScope | null {
  const hosts = topHost && topHost !== frameHost ? [frameHost, topHost] : [frameHost];
  if (hosts.some((host) => chainIntersects(host, prepared.elemhide, suffixes))) return null;
  const allowGeneric = !hosts.some((host) => chainIntersects(host, prepared.generichide, suffixes));
  const keys = lookupKeys(frameHost, suffixes, prepared.meta.patterns);
  return { prepared, keys, lists, allowGeneric };
}

/** Файлы с общими селекторами — известны сразу, без загрузки шардов. */
function genericFiles(scope: CosmeticScope): string[] {
  if (!scope.allowGeneric) return [];
  return genericFilesFor(scope.prepared.meta, scope.lists);
}

interface ListHostData {
  readonly hide: Set<string>;
  readonly except: Set<string>;
  readonly styles: Map<string, string>;
  readonly procedural: Map<string, ProceduralFilter>;
}

/** Записи списка для ключей хоста (сам хост, родительские домены, entity) — из его шардов. */
async function listHostData(scope: CosmeticScope, id: FilterListId): Promise<ListHostData> {
  const { keys } = scope;
  const { shardCount } = scope.prepared.meta;
  const pathOf = (key: string): string => shardPath(id, shardIndex(key, shardCount));
  const paths = [...new Set(keys.map(pathOf))];
  const shards = new Map(
    await Promise.all(paths.map(async (path) => [path, await loadShard(path)] as const)),
  );
  const data: ListHostData = {
    hide: new Set(),
    except: new Set(),
    styles: new Map(),
    procedural: new Map(),
  };
  for (const key of keys) {
    const entry = shards.get(pathOf(key))?.[key];
    entry?.h?.forEach((s) => data.hide.add(s));
    entry?.x?.forEach((s) => data.except.add(s));
    entry?.s?.forEach(([k, css]) => data.styles.set(k, css));
    entry?.p?.forEach(([k, filter]) => data.procedural.set(k, filter));
  }
  return data;
}

/** Доменные селекторы, общие селекторы с исключениями, стили и процедурные фильтры хоста. */
async function specificData(scope: CosmeticScope): Promise<Omit<CosmeticPlan, 'files'>> {
  const { meta } = scope.prepared;
  const selectors = new Set<string>();
  const specific = new Set<string>();
  const styles = new Map<string, string>();
  const procedural = new Map<string, ProceduralFilter>();
  for (const id of scope.lists) {
    const listMeta = meta.lists[id];
    if (!listMeta) continue;
    const {
      hide,
      except,
      styles: listStyles,
      procedural: listProcedural,
    } = await listHostData(scope, id);
    if (scope.allowGeneric) {
      for (const s of listMeta.conditional) if (!except.has(s)) selectors.add(s);
    }
    for (const s of hide) if (!except.has(s)) specific.add(s);
    for (const [k, css] of listStyles) if (!except.has(k)) styles.set(k, css);
    for (const [k, filter] of listProcedural) if (!except.has(k)) procedural.set(k, filter);
  }
  const styleCss = [...styles.keys()]
    .sort()
    .map((k) => `${styles.get(k) ?? ''}\n`)
    .join('');
  return {
    css: hideCss([...new Set([...selectors, ...specific])].sort()) + styleCss,
    procedural: [...procedural.keys()].sort().map((k) => procedural.get(k) as ProceduralFilter),
    specific: specific.size + styles.size + procedural.size,
  };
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
  const tabId = sender.tab?.id;
  const documentId = sender.documentId;
  if (tabId === undefined || tabId < 0 || !documentId) return NOTHING;

  // Параллельно: настройки, метаданные косметики и список публичных суффиксов (после «холодного»
  // старта SW это экономит время).
  const [settings, prepared, suffixes] = await Promise.all([
    loadSettings(),
    loadMeta(),
    loadSuffixList(),
  ]);

  // Защита включается и выключается для всей вкладки, включая фреймы, — как и правило
  // allowAllRequests: решает сайт вкладки (список включённых сайтов или белый список).
  const { own: frameHost, top: topHost } = documentHosts(sender, reportedTop);
  if (!isSiteProtected(settings, topHost)) return NOTHING;
  if (!frameHost) return NOTHING;

  const scope = scopeFor(prepared, suffixes, frameHost, topHost, enabledLists(settings));
  if (!scope) return NOTHING;

  const target = { tabId, documentIds: [documentId] };
  const injections: Promise<void>[] = [];
  // Общий CSS вставляем сразу, не дожидаясь шардов с доменными селекторами.
  const files = genericFiles(scope);
  if (files.length > 0) {
    injections.push(chrome.scripting.insertCSS({ target, files, origin: 'USER' }));
  }
  const { css, procedural } = await specificData(scope);
  const useProcedural = procedural.length > 0 && !!token && PROCEDURAL_TOKEN_RE.test(token);
  const markers = useProcedural
    ? markerCss(
        token,
        procedural.flatMap((f) => (f.action[0] === 'style' ? [f.action[1]] : [])),
      )
    : '';
  if (css || markers) {
    injections.push(chrome.scripting.insertCSS({ target, css: css + markers, origin: 'USER' }));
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
): Promise<SurveyResponse> {
  const tabId = sender.tab?.id;
  const documentId = sender.documentId;
  if (tabId === undefined || tabId < 0 || !documentId) return STOP;

  const [settings, prepared, suffixes, simple] = await Promise.all([
    loadSettings(),
    loadMeta(),
    loadSuffixList(),
    loadSimple(),
  ]);
  const { own: frameHost, top: topHost } = documentHosts(sender, reportedTop);
  if (!isSiteProtected(settings, topHost) || !frameHost) return STOP;
  const scope = scopeFor(prepared, suffixes, frameHost, topHost, enabledLists(settings));
  if (!scope?.allowGeneric) return STOP;

  const matched = matchSimple(simple, tokens, scope.lists, quirks);
  if (matched.size === 0) return CONTINUE;

  // Селектор скрывает, если хотя бы в одном включённом списке у него нет исключения для хоста.
  let used = 0;
  for (const mask of matched.values()) used |= mask;
  const bitOf = (id: FilterListId): number => simple.bits.get(id) ?? 0;
  const lists = scope.lists.filter((id) => (bitOf(id) & used) !== 0);
  const excepts = new Map(
    await Promise.all(
      lists.map(async (id) => [id, (await listHostData(scope, id)).except] as const),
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
    await chrome.scripting.insertCSS({
      target: { tabId, documentIds: [documentId] },
      css: hideCss(selectors.sort()),
      origin: 'USER',
    });
  } catch {
    // Документ мог уже исчезнуть (переход, закрытие вкладки) — это не ошибка.
  }
  return CONTINUE;
}
