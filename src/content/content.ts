// Content script: единственная задача — попросить service worker применить косметику
// к этому документу. Здесь нет ни данных фильтров, ни логики, ни доступа к DOM страницы:
// сами стили вставляет service worker через chrome.scripting.insertCSS.
const request = { type: 'cosmetic:request' } as const;

try {
  chrome.runtime.sendMessage(request).catch(() => {
    // Расширение перезагружено или обновлено — контекст content script недействителен.
  });
} catch {
  // То же, но синхронно (контекст уже недействителен).
}
