// Встроенный скрипт для страниц YouTube: убирает рекламу из данных плеера.
// Регистрируется service worker'ом (chrome.scripting.registerContentScripts) в мире MAIN
// на document_start — раньше любых скриптов страницы. Работает только на youtube.com и
// youtube-nocookie.com, в том числе во встроенных плеерах на других сайтах.
//
// Скрипт выполняется в контексте страницы: у него нет доступа к chrome.* и никакой связи
// с расширением. Он ничего не загружает и не отправляет, а только перехватывает три пути,
// которыми данные плеера попадают на страницу, и удаляет из них рекламные поля (см. prune.ts):
//   1. глобальная переменная ytInitialPlayerResponse (первая загрузка страницы);
//   2. JSON.parse и Response.prototype.json (переходы внутри сайта: fetch /youtubei/v1/player);
//   3. XMLHttpRequest с responseType = 'json'.
// Перехватчики — Proxy вокруг исходных функций: поведение и результат для страницы те же,
// только без рекламных полей.
import { pruneAds } from './prune.ts';

/** Переменные, в которые YouTube кладёт ответ плеера при первой загрузке страницы. */
const INITIAL_GLOBALS = ['ytInitialPlayerResponse', 'playerResponse'] as const;

/** Перехват присваивания глобальной переменной: `var ytInitialPlayerResponse = {…}`. */
function trapGlobal(name: string): void {
  let stored: unknown = Reflect.get(window, name);
  pruneAds(stored);
  try {
    // Для уже существующего свойства окна `var` в скрипте страницы не создаёт новое,
    // а вызывает сеттер.
    Object.defineProperty(window, name, {
      configurable: true,
      enumerable: true,
      get: () => stored,
      set: (value: unknown) => {
        pruneAds(value);
        stored = value;
      },
    });
  } catch {
    // Свойство уже неконфигурируемое — остаются перехваты JSON.parse и сети.
  }
}

function hookJsonParse(): void {
  JSON.parse = new Proxy(JSON.parse, {
    apply(target, thisArg: unknown, args: unknown[]): unknown {
      const result: unknown = Reflect.apply(target, thisArg, args);
      pruneAds(result);
      return result;
    },
  });
}

function hookResponseJson(): void {
  const proto = Response.prototype;
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Proxy вызывает метод через Reflect.apply с исходным this
  proto.json = new Proxy(proto.json, {
    apply(target, thisArg: unknown, args: unknown[]): Promise<unknown> {
      const result = Reflect.apply(target, thisArg, args) as Promise<unknown>;
      return result.then((data) => {
        pruneAds(data);
        return data;
      });
    },
  });
}

function hookXhrResponse(): void {
  const proto = XMLHttpRequest.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'response');
  // eslint-disable-next-line @typescript-eslint/unbound-method -- геттер вызывается через Reflect.apply с исходным this
  const getter = descriptor?.get;
  if (!descriptor || !getter) return;
  Object.defineProperty(proto, 'response', {
    ...descriptor,
    get: new Proxy(getter, {
      apply(target, thisArg: XMLHttpRequest, args: unknown[]): unknown {
        const value: unknown = Reflect.apply(target, thisArg, args);
        // Для 'json' браузер сам разбирает ответ и возвращает один и тот же объект.
        if (thisArg.responseType === 'json') pruneAds(value);
        return value;
      },
    }),
  });
}

for (const name of INITIAL_GLOBALS) trapGlobal(name);
hookJsonParse();
hookResponseJson();
hookXhrResponse();
