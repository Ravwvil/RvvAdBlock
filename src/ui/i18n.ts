// Локализация страниц расширения через chrome.i18n и data-атрибуты.
// Текст всегда подставляется через textContent/setAttribute — никакого HTML из строк.

/** Возвращает локализованную строку; если ключа нет — сам ключ (так пропуск заметен сразу). */
export function t(key: string, substitutions?: string | string[]): string {
  return chrome.i18n.getMessage(key, substitutions) || key;
}

/** «11 дней назад», «вчера», «сегодня» — на языке интерфейса (склонение делает Intl). */
export function relativeDays(days: number): string {
  return new Intl.RelativeTimeFormat(t('langCode'), { numeric: 'auto' }).format(-days, 'day');
}

const ATTRIBUTE_BINDINGS: readonly [dataKey: string, attribute: string][] = [
  ['i18nAriaLabel', 'aria-label'],
  ['i18nTitle', 'title'],
  ['i18nPlaceholder', 'placeholder'],
];

/** Локализует элементы с data-i18n (текст) и data-i18n-aria-label / -title / -placeholder. */
export function applyI18n(root: ParentNode = document): void {
  document.documentElement.lang = t('langCode');
  for (const el of root.querySelectorAll<HTMLElement>('[data-i18n]')) {
    const key = el.dataset.i18n;
    if (key) el.textContent = t(key);
  }
  for (const [dataKey, attribute] of ATTRIBUTE_BINDINGS) {
    const selector = `[data-${dataKey.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}]`;
    for (const el of root.querySelectorAll<HTMLElement>(selector)) {
      const key = el.dataset[dataKey];
      if (key) el.setAttribute(attribute, t(key));
    }
  }
}
