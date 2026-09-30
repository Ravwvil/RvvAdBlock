// Регистрация бандлов скриптлетов (scriptlets/meta.json) как content scripts: Chrome сам внедряет
// их на document_start, до скриптов страницы, только на хостах бандла. Регистрация переживает
// перезапуск браузера (persistAcrossSessions), reconcile лишь сверяет её с настройками.
import {
  SCRIPTLET_SCRIPT_PREFIX,
  SCRIPTLETS_META_PATH,
  scriptletRegistrations,
  type ScriptletsMeta,
} from '../shared/scriptlets.ts';
import type { Settings } from '../shared/settings.ts';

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

/** Приводит зарегистрированные бандлы в соответствие с настройками. */
export async function reconcileScriptlets(settings: Settings): Promise<void> {
  const desired =
    settings.enabled && settings.scriptlets
      ? scriptletRegistrations(await loadScriptletsMeta(), settings)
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
