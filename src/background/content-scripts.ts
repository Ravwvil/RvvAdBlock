// Сверка зарегистрированных content scripts (бандлы скриптлетов, скрипт YouTube) с нужными.
// Регистрация переживает перезапуск браузера (persistAcrossSessions), поэтому её не создают
// заново, а только приводят в соответствие с настройками.

type Registration = chrome.scripting.RegisteredContentScript;

function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

/** Обычно оба массива уже отсортированы. Копии нужны только при другом порядке шаблонов. */
function samePatterns(a: readonly string[] = [], b: readonly string[] = []): boolean {
  return a.length === b.length && (sameStrings(a, b) || sameStrings([...a].sort(), [...b].sort()));
}

/** Сравнение по смыслу: Chrome возвращает шаблоны отсортированными и может опустить поля. */
function sameRegistration(a: Registration, b: Registration): boolean {
  return (
    sameStrings(a.js ?? [], b.js ?? []) &&
    samePatterns(a.matches, b.matches) &&
    samePatterns(a.excludeMatches, b.excludeMatches) &&
    (a.persistAcrossSessions ?? true) === (b.persistAcrossSessions ?? true) &&
    (a.runAt ?? 'document_idle') === (b.runAt ?? 'document_idle') &&
    !!a.allFrames === !!b.allFrames &&
    !!a.matchOriginAsFallback === !!b.matchOriginAsFallback &&
    (a.world ?? 'ISOLATED') === (b.world ?? 'ISOLATED')
  );
}

/**
 * Приводит регистрации с «своими» id (owned) к списку desired: лишние снимает, новые регистрирует,
 * изменившиеся обновляет. Чужие регистрации и те, что не изменились, не трогает.
 */
export async function syncContentScripts(
  owned: string | ((id: string) => boolean),
  desired: readonly Registration[],
): Promise<void> {
  // Для одного скрипта не запрашиваем у Chrome тысячи шаблонов всех остальных.
  const current =
    typeof owned === 'string'
      ? await chrome.scripting.getRegisteredContentScripts({ ids: [owned] })
      : (await chrome.scripting.getRegisteredContentScripts()).filter((script) => owned(script.id));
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
