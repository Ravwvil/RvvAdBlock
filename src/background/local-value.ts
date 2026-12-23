// Кэш одного значения storage.local на время жизни service worker. Незавершённое чтение
// разделяют все запросы. После ошибки, изменения или удаления читаем хранилище заново.
interface Entry<T> {
  readonly value: T;
  readonly exists: boolean;
}

export function localValue<T>(key: string, normalize: (raw: unknown) => T) {
  let cache: Promise<Entry<T>> | undefined;

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && Object.hasOwn(changes, key)) cache = undefined;
  });

  function read(): Promise<Entry<T>> {
    if (cache) return cache;
    const loading = chrome.storage.local.get(key).then((items) => ({
      value: normalize(items[key]),
      exists: items[key] !== undefined,
    }));
    cache = loading;
    loading.catch(() => {
      // Более позднее чтение уже могло начаться после события onChanged.
      if (cache === loading) cache = undefined;
    });
    return loading;
  }

  // Записи выполняются в общей очереди service worker.
  async function save(value: T): Promise<T> {
    await chrome.storage.local.set({ [key]: value });
    cache = Promise.resolve({ value, exists: true });
    return value;
  }

  return { read, save, load: async () => (await read()).value };
}
