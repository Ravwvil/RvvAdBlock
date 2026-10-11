// Файлы данных из пакета расширения (JSON): таблицы скрытия, бандлов, всплывающих окон, список
// публичных суффиксов. Кэш в памяти service worker — только оптимизация: после его остановки
// файлы читаются заново.

async function fetchJson(path: string): Promise<unknown> {
  const response = await fetch(chrome.runtime.getURL(path));
  if (!response.ok) throw new Error(`Не удалось загрузить ${path}: ${response.status}`);
  return response.json();
}

/**
 * Загрузчик файлов пакета с кэшем по пути. Файл читается при первой надобности; prepare
 * превращает его содержимое (формат известен: файл собран вместе с расширением) в рабочий вид.
 * Ошибка не запоминается — следующий вызов попробует снова.
 */
export function packageFiles<F, T>(prepare: (file: F) => T): (path: string) => Promise<T> {
  const cache = new Map<string, Promise<T>>();
  return (path) => {
    let loading = cache.get(path);
    if (!loading) {
      loading = fetchJson(path).then((file) => prepare(file as F));
      cache.set(path, loading);
      loading.catch(() => cache.delete(path));
    }
    return loading;
  };
}
