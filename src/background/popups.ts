// Закрытие всплывающих окон с рекламой по фильтрам $popup встроенных списков.
//
// declarativeNetRequest вкладки не различает, поэтому здесь — событие создания вкладки. Вкладка,
// открытая страницей, остаётся кандидатом POPUP_WINDOW_MS: её адрес сверяется с таблицами
// popups/<список>.json и при совпадении вкладка закрывается. Вкладка, адрес которой совпал со
// ссылкой, на которую нажал пользователь, не закрывается (как в uBO).
//
// Кто открыл вкладку, chrome.tabs прямо не сообщает: openerTabId — это вкладка, которая была
// активной, и он есть не только у окон, открытых страницей, но и у новой вкладки по Ctrl+T, и у
// ссылки, открытой средней кнопкой мыши. Поэтому вкладка считается открытой страницей, только если
// - в событии создания она уже «загружена» (status: complete): страница создаёт окно пустым и
//   лишь потом переходит по адресу, а вкладку из адресной строки, закладок или меню «Открыть
//   ссылку в новой вкладке» браузер начинает загружать ещё до события (status: loading) —
//   проверено в Chromium 153, в документации этого нет;
// - в активной вкладке незадолго до этого было нажатие (его запоминает content script): без
//   действия пользователя Chrome сам не даёт странице открыть окно. Это страховка на случай,
//   если первый признак в другой версии Chrome поведёт себя иначе.
//
// Адрес берётся опросом chrome.tabs.get. Событие tabs.onUpdated сообщает его только после всех
// перенаправлений, а реклама обычно открывается адресом рекламной сети, который сразу ведёт на
// сайт рекламодателя: до этого исходный адрес виден только как pendingUrl. Заодно не нужен
// обработчик tabs.onUpdated — он будил бы service worker при каждом изменении любой вкладки.
//
// Состояние живёт только на время проверки одной вкладки: если service worker остановят раньше,
// вкладка просто не закроется.
import { httpHostOf } from '../shared/domain.ts';
import { CLICK_RECORD_KEY, type PopupWatch } from '../shared/popup-click.ts';
import {
  matchPopup,
  popupListPath,
  preparePopupList,
  type PreparedPopupList,
} from '../shared/popups.ts';
import { enabledLists, type Settings } from '../shared/settings.ts';
import {
  addClosedPopup,
  CLOSED_POPUPS_KEY,
  normalizeClosedPopups,
  type ClosedPopup,
} from '../shared/site-info.ts';
import { findAllowlistEntry, isSiteProtected } from '../shared/site-scope.ts';
import type { SuffixList } from '../shared/psl.ts';
import { packageFiles } from './package-files.ts';
import { loadSuffixList } from './psl.ts';
import type { Schedule } from './queue.ts';
import { loadSettings } from './settings-store.ts';

/**
 * Сколько вкладка, открытая страницей, остаётся кандидатом на закрытие. uBO отсчитывает те же
 * 10 секунд заново при каждой проверке; здесь срок — от создания вкладки: чем дольше вкладка под
 * наблюдением, тем вероятнее закрыть её после перехода, который сделал сам пользователь.
 */
const POPUP_WINDOW_MS = 10_000;
/**
 * Сколько нажатие «разрешает» странице открыть окно: столько в Chrome живёт user activation.
 * Вкладка, созданная позже, открыта не страницей.
 */
const CLICK_WINDOW_MS = 5000;
/**
 * Нажатие в новой вкладке считается переходом пользователя, только если случилось не раньше
 * этого срока после её создания: второй щелчок двойного нажатия приходится уже в открывшееся
 * окно. В первую секунду пользовательский переход ещё можно принять за такой щелчок.
 */
const CANDIDATE_CLICK_MIN_AGE_MS = 1000;
/**
 * Сколько ждать ответа вкладки о нажатии перед закрытием. Рекламная страница может не ответить
 * вовсе (alert при загрузке, долгая задача) — тогда считается, что нажатия не было.
 */
const CANDIDATE_CLICK_TIMEOUT_MS = 400;
/** Паузы между первыми опросами: адрес появляется через 5–25 мс после создания вкладки. */
const POLL_DELAYS_MS = [5, 10, 20, 40, 80, 150];
/** Дальше — реже: так ловятся переходы уже загруженной вкладки (about:blank → реклама). */
const POLL_INTERVAL_MS = 300;

// Только на время опроса. Никаких адресов и записей в storage.
const watching = new Map<number, PopupWatch>();

export function popupWatch(sender: chrome.runtime.MessageSender): PopupWatch | undefined {
  if (sender.id !== chrome.runtime.id || !sender.documentId || sender.tab?.id === undefined) return;
  return watching.get(sender.tab.id);
}

/** Уведомляем только обратившийся документ и не ждём вставки CSS. */
export function notifyPopupWatch(sender: chrome.runtime.MessageSender): Promise<void> | undefined {
  const watch = popupWatch(sender);
  if (!watch || !sender.documentId || sender.tab?.id === undefined) return;
  return chrome.tabs
    .sendMessage<PopupWatch, void>(sender.tab.id, watch, { documentId: sender.documentId })
    .catch(() => undefined); // Документ уже сменился.
}

/** Сигнал успевает пережить смену документа, в котором пользователь нажал ссылку. */
export function keepPopup(sender: chrome.runtime.MessageSender): void {
  const watch = popupWatch(sender);
  if (watch && sender.tab?.id !== undefined && Date.now() >= watch.from)
    watching.delete(sender.tab.id);
}

const loadPopupList = packageFiles(preparePopupList);
const popupListsFor = (settings: Settings) =>
  Promise.all(enabledLists(settings).map((id) => loadPopupList(popupListPath(id))));

interface FrameClick {
  readonly time: number;
  readonly href: string;
  readonly origin: string;
}

/**
 * Выполняется во фреймах вкладки-источника, в изолированном мире расширения: возвращает запись
 * content script о последнем нажатии. Функция сериализуется — снаружи доступны только аргументы.
 */
function readClickRecord(key: string): FrameClick | null {
  const record = (globalThis as Record<string, unknown>)[key] as
    { time?: unknown; href?: unknown } | undefined;
  if (!record || typeof record.time !== 'number') return null;
  return {
    time: record.time,
    href: typeof record.href === 'string' ? record.href : '',
    // У about:blank и srcdoc origin наследуется от родительского документа.
    origin: self.origin,
  };
}

/** Самое позднее нажатие во фреймах вкладки; null — нажатий не было или вкладка недоступна. */
async function lastClick(tabId: number): Promise<FrameClick | null> {
  try {
    const frames = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: readClickRecord,
      args: [CLICK_RECORD_KEY],
      // Иначе Chrome ждёт document_idle во всех фреймах: на ещё загружающейся странице ответ
      // пришёл бы через секунды, и окно закрылось бы поздно или не закрылось вовсе.
      injectImmediately: true,
    });
    let latest: FrameClick | null = null;
    for (const { result } of frames) {
      if (result && (!latest || result.time > latest.time)) latest = result;
    }
    return latest;
  } catch {
    return null;
  }
}

interface Opener {
  /** Хост страницы вкладки, из которой открыто окно. */
  readonly topHost: string;
  /** Хост документа, открывшего вкладку: фрейм, в котором нажал пользователь, или сама страница. */
  readonly sourceHost: string;
  /** Адрес ссылки, на которую нажал пользователь ('' — не на ссылку): такую вкладку не закрываем. */
  readonly trustedUrl: string;
  readonly lists: readonly PreparedPopupList[];
  readonly suffixes: SuffixList;
  readonly settings: Settings;
}

/**
 * Сведения о вкладке, которая была активной при создании новой (в момент created).
 * null — новую вкладку открыла не страница или закрывать её окна не нужно.
 */
async function openerContext(openerTabId: number, created: number): Promise<Opener | null> {
  const settings = await loadSettings();
  if (!settings.enabled || !settings.popups) return null;
  // Вкладка-источник могла закрыться сразу после открытия новой.
  const tab = await chrome.tabs.get(openerTabId).catch(() => undefined);
  const topHost = httpHostOf(tab?.url);
  if (!topHost || !isSiteProtected(settings, topHost)) return null;
  const [lists, suffixes, click] = await Promise.all([
    popupListsFor(settings),
    loadSuffixList(),
    lastClick(openerTabId),
  ]);
  if (!click || created - click.time > CLICK_WINDOW_MS) return null;
  return {
    topHost,
    sourceHost: httpHostOf(click.origin) ?? topHost,
    trustedUrl: click.href,
    lists,
    suffixes,
    settings,
  };
}

/** Тот же адрес без учёта схемы: браузер может сам заменить http на https. */
function sameAddress(a: string, b: string): boolean {
  const withoutScheme = (url: string): string => url.replace(/^[a-z][a-z0-9+.-]*:/i, '');
  return b !== '' && withoutScheme(a) === withoutScheme(b);
}

function shouldClose(opener: Opener, url: string): boolean {
  const host = httpHostOf(url);
  if (!host || sameAddress(url, opener.trustedUrl)) return false;
  const { mode, allowlist } = opener.settings;
  if (mode === 'all' && findAllowlistEntry(host, allowlist) !== null) return false;
  return matchPopup(opener.lists, { url, host, sourceHost: opener.sourceHost }, opener.suffixes);
}

/** За время наблюдения пользователь мог выключить защиту или изменить исключения. */
async function stillMatches(opener: Opener, url: string): Promise<boolean> {
  const settings = await loadSettings();
  if (settings === opener.settings) return true;
  if (!settings.popups || !isSiteProtected(settings, opener.topHost)) return false;
  return shouldClose({ ...opener, settings, lists: await popupListsFor(settings) }, url);
}

/**
 * Записывает закрытое окно в журнал для popup (см. CLOSED_POPUPS_KEY): иначе пользователь видит
 * только, что вкладка мелькнула и исчезла. Запись — через общую очередь: окна могут закрываться
 * одновременно.
 */
function recordClosed(schedule: Schedule, entry: ClosedPopup): Promise<void> {
  return schedule(async () => {
    const stored = await chrome.storage.session.get(CLOSED_POPUPS_KEY);
    const log = addClosedPopup(normalizeClosedPopups(stored[CLOSED_POPUPS_KEY]), entry);
    await chrome.storage.session.set({ [CLOSED_POPUPS_KEY]: log });
  });
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Результат promise или fallback, если он не готов за ms миллисекунд. */
async function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Обработчик chrome.tabs.onCreated: следит за вкладкой, открытой страницей, и закрывает её, если
 * её адрес подошёл под фильтр $popup. Завершается, когда вкладка закрыта или истёк срок.
 */
export async function handleTabCreated(tab: chrome.tabs.Tab, schedule: Schedule): Promise<void> {
  const { id: tabId, openerTabId } = tab;
  if (tabId === undefined || openerTabId === undefined) return;
  // Вкладку, которая уже загружается, открыл сам браузер (см. заголовок файла).
  if (tab.status !== 'complete') return;
  const created = Date.now();
  watching.set(tabId, {
    type: 'popup:watch',
    from: created + CANDIDATE_CLICK_MIN_AGE_MS,
    until: created + POPUP_WINDOW_MS,
  });
  try {
    await watchTab(tabId, openerTabId, tab.incognito, created, schedule);
  } finally {
    watching.delete(tabId);
  }
}

async function watchTab(
  tabId: number,
  openerTabId: number,
  incognito: boolean,
  created: number,
  schedule: Schedule,
): Promise<void> {
  // Сведения об источнике (настройки, таблицы, нажатие) готовятся параллельно с опросом: исходный
  // адрес вкладки виден считаные миллисекунды, пока его не сменило перенаправление.
  const source: { opener?: Opener | null } = {};
  const ready = openerContext(openerTabId, created).then((opener) => {
    source.opener = opener;
  });
  // Ошибка прекращает опрос, а наружу выходит в конце — через await ready.
  ready.catch(() => {
    source.opener = null;
  });

  const deadline = created + POPUP_WINDOW_MS;
  const seen = new Set<string>();
  const unchecked: string[] = [];
  for (let step = 0; ; step++) {
    let current: chrome.tabs.Tab;
    try {
      current = await chrome.tabs.get(tabId);
    } catch {
      break; // вкладку уже закрыли
    }
    for (const url of [current.pendingUrl, current.url]) {
      if (!url || seen.has(url)) continue;
      seen.add(url);
      unchecked.push(url);
    }
    const { opener } = source;
    if (opener === null || !watching.has(tabId)) break;
    const matched = opener
      ? unchecked.splice(0).find((url) => shouldClose(opener, url))
      : undefined;
    if (opener && matched !== undefined) {
      // Пользователь уже нажимал в этой вкладке — значит, это его переход, а не реклама (в uBO
      // для этого есть «последняя нажатая ссылка»). Запись читается, пока жив документ, в
      // котором нажали: адрес из фильтров в этот момент обычно ещё только загружается.
      const clicked = await withTimeout(lastClick(tabId), CANDIDATE_CLICK_TIMEOUT_MS, null);
      if (clicked === null || clicked.time < created + CANDIDATE_CLICK_MIN_AGE_MS) {
        if (!(await stillMatches(opener, matched)) || !watching.has(tabId)) break;
        // Вкладку могли закрыть за это время — это не ошибка, но и в журнал такое окно не идёт.
        const closed = await chrome.tabs.remove(tabId).then(
          () => true,
          () => false,
        );
        const host = httpHostOf(matched);
        // Окна инкогнито в журнал не попадают: он пережил бы закрытие такого окна.
        if (closed && host && !incognito) {
          await recordClosed(schedule, { tabId: openerTabId, source: opener.topHost, host });
        }
      }
      break;
    }
    const delay = POLL_DELAYS_MS[step] ?? POLL_INTERVAL_MS;
    if (Date.now() + delay > deadline) break;
    await sleep(delay);
  }
  await ready;
}
