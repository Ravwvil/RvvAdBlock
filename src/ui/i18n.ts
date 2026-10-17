// Локализация страниц расширения через chrome.i18n и data-атрибуты.
// Текст всегда подставляется через textContent/setAttribute — никакого HTML из строк.

/** Возвращает локализованную строку; если ключа нет — сам ключ (так пропуск заметен сразу). */
export function t(key: string, substitutions?: string | string[]): string {
  return chrome.i18n.getMessage(key, substitutions) || key;
}

/** Число с разделителями разрядов на языке интерфейса. */
export function formatNumber(value: number): string {
  return value.toLocaleString(t('langCode'));
}

/** «11 дней назад», «вчера», «сегодня» — на языке интерфейса (склонение делает Intl). */
export function relativeDays(days: number): string {
  return new Intl.RelativeTimeFormat(t('langCode'), { numeric: 'auto' }).format(-days, 'day');
}

/** Атрибуты, которые локализуются через data-i18n-<атрибут>. */
const LOCALIZED_ATTRIBUTES = ['aria-label', 'title', 'placeholder'] as const;

/** Локализует элементы с data-i18n (текст) и data-i18n-aria-label / -title / -placeholder. */
export function applyI18n(): void {
  document.documentElement.lang = t('langCode');
  for (const el of document.querySelectorAll<HTMLElement>('[data-i18n]')) {
    const key = el.dataset.i18n;
    if (key) el.textContent = t(key);
  }
  for (const attribute of LOCALIZED_ATTRIBUTES) {
    for (const el of document.querySelectorAll<HTMLElement>(`[data-i18n-${attribute}]`)) {
      const key = el.getAttribute(`data-i18n-${attribute}`);
      if (key) el.setAttribute(attribute, t(key));
    }
  }
}
