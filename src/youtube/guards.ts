// Защита перехватов от обхода и штрафов YouTube для пользователей блокировщиков (www.youtube.com).
// Каждая функция — перенос одного правила uBlock Origin «uBlock filters – Quick fixes» (GPL-3.0),
// имя правила указано в комментарии.
import { callOriginal, functionSource, hookMethod } from './proxy.ts';

/** Задержка, которой YouTube откладывает запуск видео, если заподозрил блокировщик. */
export const PENALTY_DELAY_MS = 17_000;
const PENALTY_BOOST = 0.001;

/**
 * nano-stb, [native code], 17000, 0.001: таймер на 17 с со связанной (bound) функцией
 * срабатывает через 17 мс. Возвращает новую задержку или null, если таймер не тот.
 */
export function boostedDelay(callback: unknown, delay: unknown): number | null {
  if (delay !== PENALTY_DELAY_MS) return null;
  const source =
    typeof callback === 'function'
      ? functionSource(callback)
      : typeof callback === 'string'
        ? callback
        : '';
  return source.includes('[native code]') ? PENALTY_DELAY_MS * PENALTY_BOOST : null;
}

export function hookPenaltyTimer(): void {
  hookMethod(window, 'setTimeout', (target, thisArg, args) => {
    const boosted = boostedDelay(args[0], args[1]);
    if (boosted !== null) args[1] = boosted;
    return callOriginal(target, thisArg, args);
  });
}

/**
 * trusted-prevent-dom-bypass, Node.prototype.appendChild, fetch / Request / JSON.parse:
 * страница может создать пустой iframe и взять из него «чистые» fetch и JSON.parse мимо
 * перехватов. В такой iframe сразу подставляются функции этого окна.
 */
export function preventDomBypass(): void {
  hookMethod(Node.prototype, 'appendChild', (target, thisArg, args) => {
    const result = callOriginal(target, thisArg, args);
    for (const node of args) if (node instanceof HTMLElement) shareFunctions(node);
    return result;
  });
}

/** Что подставить в новое окно: путь к свойству от объекта окна. */
const SHARED_FUNCTIONS: readonly (readonly string[])[] = [
  ['fetch'],
  ['Request'],
  ['JSON', 'parse'],
];

function shareFunctions(element: HTMLElement): void {
  try {
    const frame: unknown = Reflect.get(element, 'contentWindow');
    if (String(frame) !== '[object Window]') return;
    const href = (frame as Window).location.href;
    // Только пустые и такие же, как эта страница: чужие окна недоступны и не нужны.
    if (href !== 'about:blank' && href !== location.href) return;
    for (const path of SHARED_FUNCTIONS) {
      let from: unknown = window;
      let to: unknown = frame;
      for (const key of path.slice(0, -1)) {
        from = Reflect.get(from as object, key);
        to = Reflect.get(to as object, key);
      }
      const last = path[path.length - 1] ?? '';
      Reflect.set(to as object, last, Reflect.get(from as object, last));
    }
  } catch {
    // Окно другого origin — у страницы тоже нет к нему доступа.
  }
}

/** Встроенный скрипт YouTube, который сохраняет «чистый» fetch в обход перехвата. */
const BYPASS_SCRIPT_NEEDLE = 'window,"fetch"';

/**
 * rmnt, script, window,"fetch": текст такого встроенного скрипта очищается до выполнения.
 * Парсер выполняет встроенный скрипт после микрозадач, в которых срабатывает MutationObserver.
 */
export function neuterBypassScripts(needle = BYPASS_SCRIPT_NEEDLE): void {
  const check = (text: Node | null): void => {
    if (
      text instanceof Text &&
      text.parentNode?.nodeName === 'SCRIPT' &&
      text.nodeValue?.includes(needle)
    ) {
      text.nodeValue = '';
    }
  };
  new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === 'characterData') check(mutation.target);
      for (const node of mutation.addedNodes) {
        if (node.nodeName === 'SCRIPT') node.childNodes.forEach(check);
        else check(node);
      }
    }
  }).observe(document, { childList: true, characterData: true, subtree: true });
}

/**
 * Promise.prototype.then с обработчиком onAbnormalityDetected (часть правила rpnt serverContract):
 * так YouTube реагирует на «аномалии» плеера — показывает ошибку или останавливает видео.
 * Такой обработчик заменяется пустой функцией.
 */
export function hookAbnormalityHandlers(): void {
  const verdicts = new WeakMap<object, boolean>();
  const isAbnormalityHandler = (fn: object): boolean => {
    let verdict = verdicts.get(fn);
    if (verdict === undefined) {
      verdict = functionSource(fn).includes('onAbnormalityDetected');
      verdicts.set(fn, verdict);
    }
    return verdict;
  };
  hookMethod(Promise.prototype, 'then', (target, thisArg, args) => {
    const onFulfilled = args[0];
    if (typeof onFulfilled === 'function' && isAbnormalityHandler(onFulfilled)) {
      args[0] = () => undefined;
    }
    return callOriginal(target, thisArg, args);
  });
}
