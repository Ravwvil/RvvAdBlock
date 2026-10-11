// Когда content script просит service worker обновить значок вкладки (src/background/action.ts).
//
// Вид значка вкладки Chrome сбрасывает при каждом переходе, а service worker узнаёт о новой
// странице только из сообщения её content script. Обычно таким сообщением служит запрос косметики
// из главного фрейма. Отдельный запрос нужен в трёх случаях:
// - now: значок по умолчанию для страницы неверен, а запроса косметики с неё не будет (сайт из
//   белого списка в режиме «везде»);
// - страница загружена заранее и только теперь показана: её запрос косметики пришёл до показа,
//   когда она ещё не была страницей вкладки;
// - страница возвращена из кэша переходов «назад/вперёд»: content script заново не запускается.

/** Документ: свойства prerendering в типах DOM пока нет. */
type PageDocument = EventTarget & { readonly prerendering?: boolean };

export function watchAction(
  now: boolean,
  refresh: () => void,
  doc: PageDocument,
  win: EventTarget,
): void {
  if (doc.prerendering === true) {
    doc.addEventListener('prerenderingchange', refresh, { once: true });
  } else if (now) {
    refresh();
  }
  win.addEventListener('pageshow', (event) => {
    if ((event as PageTransitionEvent).persisted) refresh();
  });
}
