// Движок процедурных косметических фильтров (content script, изолированный мир расширения).
// Фильтры приходят от service worker уже скомпилированными (src/shared/procedural.ts): CSS-префикс,
// задачи, действие. Семантика задач — как в процедурном движке uBO (contentscript-extra.js).
// Скрытие и стили работают через атрибут-маркер со случайным именем: CSS для него service worker
// вставил через insertCSS (origin USER), поэтому страница не может его удалить.
import {
  HIDE_MARK,
  type ProceduralFilter,
  type ProceduralSelector,
  type ProceduralTask,
} from '../shared/procedural.ts';

type Context = Element | Document;

/** Элементы, которые :others() не трогает: невидимые сами по себе. */
const NON_VISUAL = new Set([
  'base',
  'head',
  'link',
  'meta',
  'noscript',
  'script',
  'style',
  'template',
  'title',
]);

/** Минимальный интервал между пересчётами при изменениях DOM. */
const RERUN_DELAY_MS = 50;

function regexOf(pattern: readonly [string, string]): RegExp {
  return new RegExp(pattern[0], pattern[1].replace(/g/g, ''));
}

/** Шаблон текста: «/re/flags» — регулярное выражение, иначе подстрока. */
function textMatcher(pattern: string): (text: string) => boolean {
  const m = /^\/(.+)\/([gimsuy]*)$/.exec(pattern);
  if (m?.[1] !== undefined) {
    const re = regexOf([m[1], m[2] ?? '']);
    return (text) => re.test(text);
  }
  return (text) => text.includes(pattern);
}

const isElement = (node: Context): node is Element => node.nodeType === Node.ELEMENT_NODE;

/**
 * Продолжение CSS относительно самого элемента, как в uBO: через родителя и :nth-child,
 * поэтому работают и «> a», и «.cls», и «+ div».
 */
function spath(node: Context, css: string): Element[] {
  if (!isElement(node)) {
    const trimmed = css.trim();
    return /^[>+~]/.test(trimmed) ? [] : Array.from(node.querySelectorAll(trimmed));
  }
  const parent = node.parentElement;
  if (!parent) return [];
  let position = 1;
  for (
    let sibling = node.previousElementSibling;
    sibling;
    sibling = sibling.previousElementSibling
  ) {
    position++;
  }
  return Array.from(parent.querySelectorAll(`:scope > :nth-child(${position})${css}`));
}

/** Стартовый набор: префикс относительно контекста (для подвыражений — относительно элемента). */
function prime(selector: string, input: Context): Context[] {
  if (selector === '') return [input];
  if (isElement(input)) {
    const first = selector[0];
    if (first === '+' || first === '~') return spath(input, selector);
    if (first === '>') return Array.from(input.querySelectorAll(`:scope ${selector}`));
  }
  return Array.from(input.querySelectorAll(selector));
}

/**
 * :others() — все видимые элементы, кроме найденных, их предков и потомков. Как в uBO: берутся
 * самые внешние цели, и по пути от каждой вверх до body выбираются соседние элементы.
 */
function others(targets: readonly Element[]): Element[] {
  const outer = targets.filter((t) => !targets.some((other) => other !== t && other.contains(t)));
  const kept = new Set<Element>();
  const result = new Set<Element>();
  const body = document.body;
  for (const target of outer) {
    let node: Element | null = target;
    while (node && node !== body) {
      kept.add(node);
      result.delete(node);
      for (let s = node.previousElementSibling; s; s = s.previousElementSibling) {
        if (!kept.has(s) && !NON_VISUAL.has(s.localName)) result.add(s);
      }
      for (let s = node.nextElementSibling; s; s = s.nextElementSibling) {
        if (!kept.has(s) && !NON_VISUAL.has(s.localName)) result.add(s);
      }
      node = node.parentElement;
    }
  }
  return [...result];
}

type NodeTask = Exclude<ProceduralTask, readonly ['matches-path' | 'watch-attr', string]>;

function applyTask(task: NodeTask, nodes: Context[]): Context[] {
  switch (task[0]) {
    case 'has-text': {
      const test = textMatcher(task[1]);
      return nodes.filter((node) => test(node.textContent ?? ''));
    }
    case 'upward': {
      const arg = task[1];
      return nodes.flatMap((node) => {
        if (!isElement(node)) return [];
        if (typeof arg === 'number') {
          let current: Element | null = node;
          for (let i = 0; i < arg && current; i++) current = current.parentElement;
          return current ? [current] : [];
        }
        const found = node.parentElement?.closest(arg);
        return found ? [found] : [];
      });
    }
    case 'xpath':
      return nodes.flatMap((node) => {
        const result = document.evaluate(
          task[1],
          node,
          null,
          XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
          null,
        );
        const out: Element[] = [];
        for (let i = 0; i < result.snapshotLength; i++) {
          const item = result.snapshotItem(i);
          if (item && item.nodeType === Node.ELEMENT_NODE) out.push(item as Element);
        }
        return out;
      });
    case 'matches-css': {
      const [, pseudo, property, value] = task;
      const re = regexOf(value);
      return nodes.filter(
        (node) =>
          isElement(node) &&
          re.test(getComputedStyle(node, pseudo ? `::${pseudo}` : null).getPropertyValue(property)),
      );
    }
    case 'matches-attr': {
      const name = regexOf(task[1]);
      const value = task[2][0] === '' ? null : regexOf(task[2]);
      return nodes.filter(
        (node) =>
          isElement(node) &&
          Array.from(node.attributes).some(
            (attr) => name.test(attr.name) && (value === null || value.test(attr.value)),
          ),
      );
    }
    case 'matches-media':
      return matchMedia(task[1]).matches ? nodes : [];
    case 'min-text-length':
      return nodes.filter((node) => (node.textContent ?? '').length >= task[1]);
    case 'others':
      return others(nodes.filter(isElement));
    case 'if':
      return nodes.filter((node) => run(task[1], node).length > 0);
    case 'if-not':
      return nodes.filter((node) => run(task[1], node).length === 0);
    case 'spath':
      return nodes.flatMap((node) => spath(node, task[1]));
  }
}

/** Выполняет выражение в контексте input; результат — элементы без повторов. */
function run(selector: ProceduralSelector, input: Context = document): Element[] {
  // Путь страницы от элементов не зависит: если он не подходит, DOM можно не обходить.
  for (const task of selector.tasks) {
    if (task[0] === 'matches-path' && !textMatcher(task[1])(location.pathname + location.search))
      return [];
  }
  let nodes = prime(selector.selector, input);
  for (const task of selector.tasks) {
    if (nodes.length === 0) return [];
    if (task[0] === 'matches-path' || task[0] === 'watch-attr') continue;
    const result = applyTask(task, nodes);
    // Только переход к другим узлам может создать повторы.
    nodes =
      task[0] === 'upward' || task[0] === 'xpath' || task[0] === 'spath'
        ? [...new Set(result)]
        : result;
  }
  return nodes.filter(isElement);
}

/** Добавить или убрать значение атрибута-маркера (список через пробел). */
function setMark(element: Element, token: string, value: string, on: boolean): void {
  const marks = (element.getAttribute(token) ?? '').split(' ').filter((m) => m !== '');
  const has = marks.includes(value);
  if (on === has) return;
  const next = on ? [...marks, value] : marks.filter((m) => m !== value);
  if (next.length > 0) element.setAttribute(token, next.join(' '));
  else element.removeAttribute(token);
}

function removeMatching(names: readonly string[], pattern: string, remove: (name: string) => void) {
  const test = textMatcher(pattern);
  for (const name of names) if (test(name)) remove(name);
}

/**
 * Запускает фильтры в документе: сразу после построения DOM и затем при его изменениях.
 * Помеченные элементы, которые перестали подходить, освобождаются от маркера.
 */
export function startProcedural(
  filters: readonly ProceduralFilter[],
  token: string,
  enabled: () => boolean = () => true,
): () => void {
  let styleIndex = 0;
  // Все скрывающие фильтры используют один маркер. Снимать его можно только после
  // проверки всех фильтров, иначе один отменит скрытие другого на том же элементе.
  let hidden = new Set<Element>();
  const prepared = filters.map((filter) => ({
    filter,
    style:
      filter.action[0] === 'style'
        ? { mark: `s${styleIndex++}`, marked: new Set<Element>() }
        : null,
  }));

  const runAll = (): void => {
    if (!enabled()) return;
    const nextHidden = new Set<Element>();
    for (const item of prepared) {
      let found: Element[];
      try {
        found = run(item.filter);
      } catch {
        continue; // некорректный селектор или XPath на этой странице
      }
      const action = item.filter.action;
      if (action[0] === 'hide') {
        for (const element of found) nextHidden.add(element);
      } else if (item.style) {
        const now = new Set(found);
        for (const element of item.style.marked) {
          if (!now.has(element)) setMark(element, token, item.style.mark, false);
        }
        for (const element of now) setMark(element, token, item.style.mark, true);
        item.style.marked = now;
      } else if (action[0] === 'remove') {
        for (const element of found) element.remove();
      } else if (action[0] === 'remove-attr') {
        for (const element of found) {
          removeMatching(element.getAttributeNames(), action[1], (n) => element.removeAttribute(n));
        }
      } else if (action[0] === 'remove-class') {
        for (const element of found) {
          removeMatching([...element.classList], action[1], (n) => element.classList.remove(n));
        }
      }
    }
    for (const element of hidden) {
      if (!nextHidden.has(element)) setMark(element, token, HIDE_MARK, false);
    }
    for (const element of nextHidden) setMark(element, token, HIDE_MARK, true);
    hidden = nextHidden;
  };

  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = (): void => {
    if (timer !== null || !enabled()) return;
    timer = setTimeout(() => {
      timer = null;
      runAll();
    }, RERUN_DELAY_MS);
  };

  const watched = new Set<string>();
  let watchText = false;
  let watchAllAttributes = false;
  const collect = (tasks: readonly ProceduralTask[]): void => {
    for (const task of tasks) {
      if (task[0] === 'has-text' || task[0] === 'min-text-length' || task[0] === 'xpath')
        watchText = true;
      if (task[0] === 'watch-attr') {
        if (!task[1]) watchAllAttributes = true;
        else for (const attr of task[1].split(',')) if (attr) watched.add(attr);
      }
      if (task[0] === 'if' || task[0] === 'if-not') collect(task[1].tasks);
      if (task[0] === 'matches-media') matchMedia(task[1]).addEventListener('change', schedule);
    }
  };
  for (const { filter } of prepared) collect(filter.tasks);

  const start = (): void => {
    runAll();
    const observer = new MutationObserver((records) => {
      // Свои изменения маркера пересчёта не требуют.
      if (records.every((r) => r.type === 'attributes' && r.attributeName === token)) return;
      schedule();
    });
    observer.observe(document, {
      childList: true,
      subtree: true,
      characterData: watchText,
      attributes: watchAllAttributes || watched.size > 0,
      ...(!watchAllAttributes && watched.size ? { attributeFilter: [...watched] } : {}),
    });
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
  return () => {
    if (enabled()) {
      if (document.readyState !== 'loading') runAll();
      return;
    }
    if (timer !== null) clearTimeout(timer);
    timer = null;
    for (const element of hidden) setMark(element, token, HIDE_MARK, false);
    hidden.clear();
    for (const { style } of prepared) {
      if (!style) continue;
      for (const element of style.marked) setMark(element, token, style.mark, false);
      style.marked.clear();
    }
  };
}
