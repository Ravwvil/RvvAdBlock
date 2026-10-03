// Запись о последнем нажатии во фрейме: content script её пишет, service worker читает через
// chrome.scripting.executeScript в том же изолированном мире (см. src/background/popups.ts).
// Модуль без зависимостей: его подключает content script, который должен оставаться маленьким.

/** Имя свойства глобального объекта изолированного мира, в котором лежит запись. */
export const CLICK_RECORD_KEY = '__rvvLastClick';

export interface ClickRecord {
  /** Date.now() в момент нажатия. */
  readonly time: number;
  /** Адрес ссылки, на которую нажали; '' — нажатие не на ссылку. */
  readonly href: string;
}
