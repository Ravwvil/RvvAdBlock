// Косметическая фильтрация: по запросу content script вставляет CSS в документ-отправитель
// через chrome.scripting.insertCSS с origin: "USER". Такие стили не являются частью DOM,
// страница не может их удалить, а user-стили с !important нельзя перебить стилями страницы.
//
// Данные (cosmetic/*) лежат в пакете расширения и подгружаются лениво, по шардам.
// Кэш в памяти — только оптимизация: после остановки service worker он строится заново.
import { isSiteProtected } from '../shared/allowlist.ts';
import {
  chainIntersects,
  COSMETIC_META_PATH,
  hideCss,
  lookupKeys,
  shardIndex,
  shardPath,
  type CosmeticMeta,
  type Shard,
} from '../shared/cosmetic-format.ts';
import { FILTER_LIST_IDS, type FilterListId } from '../shared/filter-lists.ts';
import { markerCss, PROCEDURAL_TOKEN_RE, type ProceduralFilter } from '../shared/procedural.ts';
import type { Settings } from '../shared/settings.ts';
import { loadSettings } from './settings-store.ts';

export interface CosmeticPlan {
  /** CSS-файлы из пакета (общие селекторы списков). */
  readonly files: string[];
  /** CSS-строка: доменные селекторы, общие селекторы с исключениями и стили. */
  readonly css: string;
  /** Процедурные фильтры для content script. */
  readonly procedural: ProceduralFilter[];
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
  shardCache.clear();
}

interface CosmeticScope {
  readonly prepared: PreparedMeta;
  readonly frameHost: string;
  readonly lists: readonly FilterListId[];
  /** false — на хосте $generichide: общие селекторы не применяются. */
  readonly allowGeneric: boolean;
}

/** null — косметика на этой странице не применяется ($elemhide, $document). */
function scopeFor(
  prepared: PreparedMeta,
  frameHost: string,
  topHost: string | null,
  lists: readonly FilterListId[],
): CosmeticScope | null {
  const hosts = topHost && topHost !== frameHost ? [frameHost, topHost] : [frameHost];
  if (hosts.some((host) => chainIntersects(host, prepared.elemhide))) return null;
  const allowGeneric = !hosts.some((host) => chainIntersects(host, prepared.generichide));
  return { prepared, frameHost, lists, allowGeneric };
}

/** Файлы с общими селекторами — известны сразу, без загрузки шардов. */
function genericFiles(scope: CosmeticScope): string[] {
  if (!scope.allowGeneric) return [];
  return scope.lists.flatMap((id) => scope.prepared.meta.lists[id]?.genericFile ?? []);
}

/** Доменные селекторы, общие селекторы с исключениями, стили и процедурные фильтры хоста. */
async function specificData(
  scope: CosmeticScope,
): Promise<{ css: string; procedural: ProceduralFilter[] }> {
  const { meta } = scope.prepared;
  const keys = lookupKeys(scope.frameHost);
  const selectors = new Set<string>();
  const styles = new Map<string, string>();
  const procedural = new Map<string, ProceduralFilter>();
  for (const id of scope.lists) {
    const listMeta = meta.lists[id];
    if (!listMeta) continue;
    const pathOf = (key: string): string => shardPath(id, shardIndex(key, meta.shardCount));
    const paths = [...new Set(keys.map(pathOf))];
    const shards = new Map(
      await Promise.all(paths.map(async (path) => [path, await loadShard(path)] as const)),
    );
    const hide = new Set<string>();
    const except = new Set<string>();
    const listStyles = new Map<string, string>();
    const listProcedural = new Map<string, ProceduralFilter>();
    for (const key of keys) {
      const entry = shards.get(pathOf(key))?.[key];
      entry?.h?.forEach((s) => hide.add(s));
      entry?.x?.forEach((s) => except.add(s));
      entry?.s?.forEach(([k, css]) => listStyles.set(k, css));
      entry?.p?.forEach(([k, filter]) => listProcedural.set(k, filter));
    }
    if (scope.allowGeneric) {
      for (const s of listMeta.conditional) if (!except.has(s)) selectors.add(s);
    }
    for (const s of hide) if (!except.has(s)) selectors.add(s);
    for (const [k, css] of listStyles) if (!except.has(k)) styles.set(k, css);
    for (const [k, filter] of listProcedural) if (!except.has(k)) procedural.set(k, filter);
  }
  const styleCss = [...styles.keys()]
    .sort()
    .map((k) => `${styles.get(k) ?? ''}\n`)
    .join('');
  return {
    css: hideCss([...selectors].sort()) + styleCss,
    procedural: [...procedural.keys()].sort().map((k) => procedural.get(k) as ProceduralFilter),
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
  const scope = scopeFor(await loadMeta(), frameHost, topHost, lists);
  if (!scope) return null;
  return { files: genericFiles(scope), ...(await specificData(scope)) };
}

export function enabledLists(settings: Settings): FilterListId[] {
  return FILTER_LIST_IDS.filter((id) => settings.rulesets[id]);
}

function hostOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'http:' || protocol === 'https:' ? hostname.replace(/\.$/, '') : null;
  } catch {
    return null;
  }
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
): Promise<CosmeticResponse> {
  const tabId = sender.tab?.id;
  const documentId = sender.documentId;
  if (tabId === undefined || tabId < 0 || !documentId) return NOTHING;

  // Параллельно: настройки и метаданные косметики (после «холодного» старта SW это экономит время).
  const [settings, prepared] = await Promise.all([loadSettings(), loadMeta()]);

  // Защита включается и выключается для всей вкладки, включая фреймы, — как и правило
  // allowAllRequests: решает сайт вкладки (список включённых сайтов или белый список).
  const topHost = sender.frameId === 0 ? hostOf(sender.url) : hostOf(sender.tab?.url);
  if (!isSiteProtected(settings, topHost)) return NOTHING;

  // Для about:blank и подобных фреймов берём origin документа.
  const frameHost = hostOf(sender.url) ?? hostOf(sender.origin);
  if (!frameHost) return NOTHING;

  const scope = scopeFor(prepared, frameHost, topHost, enabledLists(settings));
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
