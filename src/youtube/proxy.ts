// Перехват функций страницы через Proxy (мир MAIN).
// Для страницы перехваченная функция выглядит как исходная: те же name и length, а toString()
// возвращает исходный текст («function parse() { [native code] }»), как в scriptlets uBO.

// Функция с произвольной сигнатурой: перехватываются встроенные функции разных типов.
export type AnyFunction = (...args: never[]) => unknown;

/** Обработчик вызова: исходная функция, this и аргументы. */
export type ApplyHandler = (target: AnyFunction, thisArg: unknown, args: unknown[]) => unknown;

// Сохраняем до того, как страница успеет подменить Function.prototype.toString; вызывается
// только через call/bind с нужным this.
// eslint-disable-next-line @typescript-eslint/unbound-method -- см. комментарий выше
const nativeToString = Function.prototype.toString;

/** Исходный текст функции, как его вернул бы браузер (подмены страницы не учитываются). */
export function functionSource(fn: object): string {
  return nativeToString.call(fn);
}

/** Обёртка над fn: каждый вызов проходит через apply. */
export function proxied<F extends AnyFunction>(fn: F, apply: ApplyHandler): F {
  return new Proxy(fn, {
    apply: (target, thisArg: unknown, args: unknown[]): unknown => apply(target, thisArg, args),
    get(target, prop, receiver): unknown {
      if (prop === 'toString') return nativeToString.bind(target);
      return Reflect.get(target, prop, receiver);
    },
  });
}

/** Вызов исходной функции с теми же this и аргументами. */
export function callOriginal(target: AnyFunction, thisArg: unknown, args: unknown[]): unknown {
  return Reflect.apply(target, thisArg, args) as unknown;
}

/**
 * Заменяет метод owner[name] обёрткой. Возвращает false, если метода нет
 * (браузер или страница изменились) — тогда перехват просто не ставится.
 */
export function hookMethod(owner: object, name: string, apply: ApplyHandler): boolean {
  const original: unknown = Reflect.get(owner, name);
  if (typeof original !== 'function') return false;
  return Reflect.set(owner, name, proxied(original as AnyFunction, apply));
}

/** То же для геттера свойства (например, XMLHttpRequest.prototype.response). */
export function hookGetter(owner: object, name: string, apply: ApplyHandler): boolean {
  const descriptor = Object.getOwnPropertyDescriptor(owner, name);
  // Геттер вызывается через Reflect.apply с исходным this.
  // eslint-disable-next-line @typescript-eslint/unbound-method -- см. комментарий выше
  const getter = descriptor?.get;
  if (!descriptor || !getter) return false;
  Object.defineProperty(owner, name, { ...descriptor, get: proxied(getter, apply) });
  return true;
}
