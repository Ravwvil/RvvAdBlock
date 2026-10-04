// Список публичных суффиксов из пакета (psl.json, формат — src/shared/psl.ts). Загружается лениво:
// он нужен только там, где сверяются entity («site.*») и «свой/чужой» сайт. Кэш в памяти — только
// оптимизация: после остановки service worker он строится заново.
import {
  prepareSuffixList,
  PSL_PATH,
  type SuffixList,
  type SuffixListFile,
} from '../shared/psl.ts';

let listPromise: Promise<SuffixList> | null = null;

export function loadSuffixList(): Promise<SuffixList> {
  listPromise ??= fetch(chrome.runtime.getURL(PSL_PATH)).then(async (response) => {
    if (!response.ok) throw new Error(`Не удалось загрузить ${PSL_PATH}: ${response.status}`);
    return prepareSuffixList((await response.json()) as SuffixListFile);
  });
  // Ошибку не кэшируем — следующий вызов попробует снова.
  listPromise.catch(() => (listPromise = null));
  return listPromise;
}

/** Сбрасывает кэш (для тестов). */
export function resetSuffixListCache(): void {
  listPromise = null;
}
