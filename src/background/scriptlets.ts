// Регистрация бандлов скриптлетов (scriptlets/meta.json) как content scripts: Chrome сам внедряет
// их на document_start, до скриптов страницы, только на хостах бандла. Регистрация переживает
// перезапуск браузера (persistAcrossSessions), reconcile лишь сверяет её с настройками.
//
// Бандлы правил с entity («site.*») и «host>>» регистрироваться заранее не могут: шаблоны Chrome
// их не выражают. Их внедряет handleDynamicScriptlets по запросу content script (при первом
// визите — с небольшим опозданием) и запоминает хост, после чего бандл регистрируется и на нём.
//
// В режиме «только на выбранных сайтах» регистрация есть лишь для хостов включённых сайтов.
// Во фрейм другого сайта во включённой вкладке (встроенный плеер) бандлы его хоста тем же
// способом внедряет handleDynamicScriptlets — каждый раз, без запоминания.
import {
  addLearnedHosts,
  dynamicBundlesFor,
  isRegisteredHost,
  LEARNED_HOSTS_KEY,
  normalizeLearnedHosts,
  staticBundlesFor,
  SCRIPTLET_SCRIPT_PREFIX,
  SCRIPTLETS_META_PATH,
  scriptletRegistrations,
  type LearnedHosts,
  type ScriptletsMeta,
  type ScriptletWorld,
} from '../shared/scriptlets.ts';
import type { Settings } from '../shared/settings.ts';
import { isSiteProtected } from '../shared/site-scope.ts';
import { loadSettings } from './settings-store.ts';

let metaPromise: Promise<ScriptletsMeta> | null = null;

export function loadScriptletsMeta(): Promise<ScriptletsMeta> {
  metaPromise ??= fetch(chrome.runtime.getURL(SCRIPTLETS_META_PATH)).then(async (response) => {
    if (!response.ok)
      throw new Error(`Не удалось загрузить ${SCRIPTLETS_META_PATH}: ${response.status}`);
    return (await response.json()) as ScriptletsMeta;
  });
  // Ошибку не кэшируем — следующий вызов попробует снова.
  metaPromise.catch(() => (metaPromise = null));
  return metaPromise;
}

/** Сбрасывает кэш (для тестов). */
export function resetScriptletsCache(): void {
  metaPromise = null;
}

export async function loadLearnedHosts(): Promise<LearnedHosts> {
  const stored = await chrome.storage.local.get(LEARNED_HOSTS_KEY);
  return normalizeLearnedHosts(stored[LEARNED_HOSTS_KEY]);
}

type Registration = chrome.scripting.RegisteredContentScript;

/** Сравнение по смыслу: Chrome возвращает шаблоны отсортированными и может опустить поля. */
export function sameRegistration(a: Registration, b: Registration): boolean {
  const set = (value: readonly string[] | undefined): string =>
    JSON.stringify([...(value ?? [])].sort());
  return (
    JSON.stringify(a.js ?? []) === JSON.stringify(b.js ?? []) &&
    set(a.matches) === set(b.matches) &&
    set(a.excludeMatches) === set(b.excludeMatches) &&
    (a.runAt ?? 'document_idle') === (b.runAt ?? 'document_idle') &&
    !!a.allFrames === !!b.allFrames &&
    !!a.matchOriginAsFallback === !!b.matchOriginAsFallback &&
    (a.world ?? 'ISOLATED') === (b.world ?? 'ISOLATED')
  );
}

/** Приводит зарегистрированные бандлы в соответствие с настройками и запомненными хостами. */
export async function reconcileScriptlets(settings: Settings): Promise<void> {
  const desired =
    settings.enabled && settings.scriptlets
      ? scriptletRegistrations(await loadScriptletsMeta(), settings, await loadLearnedHosts())
      : [];
  const current = (await chrome.scripting.getRegisteredContentScripts()).filter((script) =>
    script.id.startsWith(SCRIPTLET_SCRIPT_PREFIX),
  );
  const currentById = new Map(current.map((script) => [script.id, script]));
  const desiredIds = new Set(desired.map((script) => script.id));

  const stale = current.filter((script) => !desiredIds.has(script.id)).map((script) => script.id);
  if (stale.length > 0) await chrome.scripting.unregisterContentScripts({ ids: stale });

  const toRegister: Registration[] = [];
  const toUpdate: Registration[] = [];
  for (const script of desired) {
    const existing = currentById.get(script.id);
    if (!existing) toRegister.push(script);
    else if (!sameRegistration(existing, script)) toUpdate.push(script);
  }
  if (toRegister.length > 0) await chrome.scripting.registerContentScripts(toRegister);
  if (toUpdate.length > 0) await chrome.scripting.updateContentScripts(toUpdate);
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

/** Последовательное выполнение изменений регистраций (та же очередь, что у настроек). */
export type Schedule = (task: () => Promise<void>) => Promise<void>;

/**
 * Внедряет бандлы entity и «host>>», подходящие документу-отправителю, и запоминает его хост.
 * Для уже запомненного хоста бандл зарегистрирован и сработал сам — внедрять повторно нельзя.
 */
export async function handleDynamicScriptlets(
  sender: chrome.runtime.MessageSender,
  schedule: Schedule,
): Promise<void> {
  const tabId = sender.tab?.id;
  const documentId = sender.documentId;
  if (tabId === undefined || tabId < 0 || !documentId) return;
  // Для about:blank и подобных фреймов берём origin документа.
  const own = hostOf(sender.url) ?? hostOf(sender.origin);
  if (!own) return;
  const top = sender.frameId === 0 ? own : hostOf(sender.tab?.url);

  const [settings, meta, learned] = await Promise.all([
    loadSettings(),
    loadScriptletsMeta(),
    loadLearnedHosts(),
  ]);
  if (!isSiteProtected(settings, top)) return;
  // На зарегистрированном хосте обычные бандлы и запомненные бандлы entity Chrome внедрил сам.
  const registered = isRegisteredHost(settings, own);
  const dynamic = dynamicBundlesFor(meta, settings, own, top).filter(
    (bundle) => !(registered && learned.some(([id, host]) => id === bundle.id && host === own)),
  );
  const matched = [...(registered ? [] : staticBundlesFor(meta, settings, own)), ...dynamic];
  if (matched.length === 0) return;

  const worlds: ScriptletWorld[] = ['MAIN', 'ISOLATED'];
  const injections = worlds.map(async (world) => {
    const files = matched.filter((b) => b.world === world).map((b) => b.file);
    if (files.length === 0) return;
    await chrome.scripting.executeScript({
      target: { tabId, documentIds: [documentId] },
      files,
      world,
      injectImmediately: true,
    });
  });
  // Документ мог уже исчезнуть (переход, закрытие вкладки) — это не ошибка.
  await Promise.allSettled(injections);

  // Запоминать хост есть смысл, только если на нём возможна регистрация.
  if (!registered || dynamic.length === 0) return;
  await schedule(async () => {
    const current = await loadLearnedHosts();
    const next = addLearnedHosts(
      current,
      dynamic.map((b) => b.id),
      own,
    );
    if (next === current) return;
    await chrome.storage.local.set({ [LEARNED_HOSTS_KEY]: next });
    await reconcileScriptlets(await loadSettings());
  });
}
