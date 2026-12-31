// Обзор страницы для общих селекторов скрытия. Простых общих селекторов («.class», «#id») в списках
// около 13 тысяч, а на отдельной странице из них встречаются единицы. Вставлять их все в каждый
// фрейм дорого: браузер разбирает такой CSS заново в каждом документе. Поэтому content script
// сообщает service worker, какие class и id есть на странице, и тот вставляет CSS только для
// совпавших (src/background/cosmetic.ts, handleSurveyRequest). Так же устроен uBO.
//
// Данных фильтров здесь нет. Каждый class и id отправляется один раз; новые собираются по мере
// построения и изменения DOM. Содержимое shadow DOM не просматривается: стили, вставленные
// через insertCSS, туда всё равно не проникают.
import { isSimpleSelector } from '../shared/cosmetic-format.ts';
import {
  SURVEY_MAX_TOKEN_LENGTH,
  SURVEY_MAX_TOKENS,
  type SurveyResponse,
} from '../shared/messages.ts';

/** Для первой пачки целевая пауза меньше кадра при 60 Гц. */
export const SURVEY_FIRST_DELAY_MS = 8;
/** Пауза при последующих изменениях DOM. */
export const SURVEY_DELAY_MS = 20;
/** Пауза, когда страница без остановки порождает новые class и id (счётчики в id и т. п.). */
export const SURVEY_SLOW_DELAY_MS = 125;
/** Пауза перед повторной отправкой после ошибки. */
export const SURVEY_RETRY_DELAY_MS = 250;
/** Столько отправок за SURVEY_WINDOW_MS идут с короткой паузой, следующие — с длинной. */
export const SURVEY_BURST = 8;
export const SURVEY_WINDOW_MS = 1000;
/** После стольких неудачных отправок подряд обзор прекращается. */
export const SURVEY_MAX_FAILURES = 3;
/** Больше стольких разных class и id не помним: список очищается, и они отправляются заново. */
export const SURVEY_MAX_SEEN = 50_000;
/** Столько разных значений атрибута class помним, чтобы не разбирать одинаковые повторно. */
const CLASS_ATTRIBUTE_CACHE = 20_000;

export interface SurveyorOptions {
  /** Страница в режиме совместимости: class и id сравниваются без учёта регистра. */
  readonly quirks: boolean;
  readonly send: (tokens: string[]) => Promise<SurveyResponse | undefined>;
  readonly setTimer: (run: () => void, ms: number) => void;
  readonly now: () => number;
  /** false — расширение перезагружено или обновлено: этот content script больше не нужен. */
  readonly alive: () => boolean;
  /** Обзор больше не нужен: общие селекторы на странице не применяются или расширение перезагружено. */
  readonly onStop: () => void;
}

export interface Surveyor {
  addClass(name: string): void;
  addId(id: string): void;
}

/** Учёт class и id страницы и их отправка пачками. От DOM не зависит. */
export function createSurveyor(options: SurveyorOptions): Surveyor {
  const seen = new Set<string>();
  let pending: string[] = [];
  let stopped = false;
  let scheduled = false;
  let sending = false;
  let windowEnd = -Infinity;
  let windowSends = 0;
  let failures = 0;

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    pending = [];
    seen.clear();
    options.onStop();
  };

  const flush = async (): Promise<void> => {
    scheduled = false;
    if (stopped || pending.length === 0) return;
    const batch = pending.splice(0, SURVEY_MAX_TOKENS);
    windowSends++;
    sending = true;
    try {
      if ((await options.send(batch))?.stop) stop();
      failures = 0;
    } catch {
      // Chrome остановил service worker посреди отправки — пачка возвращается в очередь, и
      // следующая отправка разбудит его снова. Если же расширение перезагружено или обновлено,
      // этот content script больше не нужен.
      failures++;
      if (!options.alive() || failures >= SURVEY_MAX_FAILURES) stop();
      else pending = batch.concat(pending);
    }
    sending = false;
    // В длинной серии не начинаем каждую секунду с новой очереди быстрых отправок.
    // Пауза в потоке отсчитывается от ответа: пока ждём worker, новые имена копятся.
    if (windowSends >= SURVEY_BURST) windowEnd = options.now() + SURVEY_SLOW_DELAY_MS;
    schedule();
  };

  // Следующая пачка уходит только после ответа на предыдущую.
  function schedule(): void {
    if (stopped || scheduled || sending || pending.length === 0) return;
    const now = options.now();
    const first = windowEnd === -Infinity;
    if (now > windowEnd) {
      windowEnd = now + SURVEY_WINDOW_MS;
      windowSends = 0;
    }
    scheduled = true;
    let delay = first ? SURVEY_FIRST_DELAY_MS : SURVEY_DELAY_MS;
    if (windowSends >= SURVEY_BURST) delay = SURVEY_SLOW_DELAY_MS;
    if (failures > 0) delay = SURVEY_RETRY_DELAY_MS;
    options.setTimer(() => void flush(), delay);
  }

  const add = (prefix: string, name: string): void => {
    if (stopped || name === '' || name.length >= SURVEY_MAX_TOKEN_LENGTH) return;
    const token = prefix + (options.quirks ? name.toLowerCase() : name);
    // В таблице нет составных селекторов и имён, требующих CSS-экранирования.
    if (seen.has(token) || !isSimpleSelector(token)) return;
    if (seen.size >= SURVEY_MAX_SEEN) seen.clear();
    seen.add(token);
    pending.push(token);
    schedule();
  };

  return {
    addClass: (name) => add('.', name),
    addId: (id) => add('#', id),
  };
}

const HTML_SPACE = /[\t\n\f\r ]+/;

/**
 * Начинает обзор документа: уже построенная часть DOM, затем добавленные элементы и новые class
 * и id. send получает пачку и признак режима совместимости (в нём имена — в нижнем регистре).
 */
export function startSurvey(
  send: (tokens: string[], quirks: boolean) => Promise<SurveyResponse | undefined>,
): void {
  let observer: MutationObserver | null = null;
  const quirks = document.compatMode === 'BackCompat';
  const surveyor = createSurveyor({
    quirks,
    send: (tokens) => send(tokens, quirks),
    setTimer: (run, ms) => void setTimeout(run, ms),
    now: () => performance.now(),
    // У content script перезагруженного расширения chrome.runtime.id не определён.
    alive: () => (chrome.runtime as { id?: string } | undefined)?.id !== undefined,
    onStop: () => observer?.disconnect(),
  });

  // Методы берутся из прототипов и вызываются через call: у формы свойства с именами её полей
  // (<input name="id">) заслоняют собственные, и form.id или form.querySelectorAll оказались бы
  // элементами.
  // eslint-disable-next-line @typescript-eslint/unbound-method -- см. комментарий выше
  const getAttribute = Element.prototype.getAttribute;
  // eslint-disable-next-line @typescript-eslint/unbound-method -- см. комментарий выше
  const querySelectorAll = Element.prototype.querySelectorAll;

  // Одинаковая разметка повторяется (карточки, строки списка): значение class, которое уже
  // разбирали, второй раз не разбирается.
  const classAttributes = new Set<string>();
  const visitId = (element: Element): void => {
    const id = getAttribute.call(element, 'id');
    if (id) surveyor.addId(id);
  };
  const visitClasses = (element: Element): void => {
    const classes = getAttribute.call(element, 'class');
    if (!classes || classAttributes.has(classes)) return;
    if (classAttributes.size >= CLASS_ATTRIBUTE_CACHE) classAttributes.clear();
    classAttributes.add(classes);
    if (!HTML_SPACE.test(classes)) surveyor.addClass(classes);
    else for (const name of classes.split(HTML_SPACE)) surveyor.addClass(name);
  };
  const visit = (element: Element): void => {
    visitId(element);
    visitClasses(element);
  };

  // Узлы, чьё поддерево уже обойдено при разборе текущей пачки изменений. Парсер сообщает о
  // каждом добавленном элементе отдельно, но к моменту разбора у родителя уже есть потомки, и
  // обход родителя их охватил: без этой отметки поддерево обходилось бы по разу на каждый
  // уровень вложенности. Записи идут в порядке добавления — родитель раньше потомка.
  const covered = new Set<Node>();
  const visitTree = (root: Element): void => {
    visit(root);
    if (!root.firstElementChild) return;
    const inside = querySelectorAll.call(root, '[id],[class]');
    for (let i = 0; i < inside.length; i++) visit(inside[i] as Element);
  };

  // Несколько записей одного атрибута за такт дают одно и то же итоговое значение.
  // Читаем его один раз, если элемент не попал в обзор при добавлении.
  const changedIds = new Set<Element>();
  const changedClasses = new Set<Element>();
  observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes') {
        const changed = record.attributeName === 'id' ? changedIds : changedClasses;
        changed.add(record.target as Element);
        continue;
      }
      const added = record.addedNodes;
      for (let i = 0; i < added.length; i++) {
        const node = added[i] as Node;
        if (node.nodeType !== Node.ELEMENT_NODE || !node.isConnected || covered.has(node)) continue;
        // Родитель обойдён вместе с поддеревом — значит, и этот элемент уже учтён.
        const parent = node.parentNode;
        if (parent === null || !covered.has(parent)) visitTree(node as Element);
        covered.add(node);
      }
    }
    for (const element of changedIds) {
      if (element.isConnected && !covered.has(element)) visitId(element);
    }
    for (const element of changedClasses) {
      if (element.isConnected && !covered.has(element)) visitClasses(element);
    }
    changedIds.clear();
    changedClasses.clear();
    covered.clear();
  });
  observer.observe(document, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'id'],
  });
  if (document.documentElement) visitTree(document.documentElement);
}
