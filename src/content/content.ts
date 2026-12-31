// Content script: просит service worker применить косметику к этому документу. Данных фильтров
// здесь нет: стили вставляет сам service worker через chrome.scripting.insertCSS, а в ответ
// присылает процедурные фильтры для этой страницы (если они есть) — их выполняет движок
// src/content/procedural.ts. Ещё скрипт сообщает, какие class и id встречаются на странице: по
// ним service worker подбирает общие селекторы скрытия (src/content/survey.ts).
//
// Скрипт работает в каждом фрейме каждого сайта, поэтому сначала сам читает настройки и на
// сайтах, где защита выключена, не делает ничего. В режиме «только выбранные» он там даже не
// будит service worker; в режиме «везде» страница сайта из белого списка присылает один запрос —
// сменить значок вкладки (src/content/action.ts).
//
// Ещё он запоминает последнее нажатие во фрейме — для закрытия всплывающих окон.
import {
  CLICK_RECORD_KEY,
  KEEP_POPUP,
  isPopupWatch,
  type ClickRecord,
  type PopupWatch,
} from '../shared/popup-click.ts';
import { isSiteProtected, type SiteScope } from '../shared/site-scope.ts';
import { httpHostOf } from '../shared/domain.ts';
import type {
  ActionRefreshRequest,
  CosmeticRequest,
  CosmeticResponse,
  SurveyRequest,
  SurveyResponse,
} from '../shared/messages.ts';
import { watchAction } from './action.ts';
import { startProcedural } from './procedural.ts';
import { startSurvey } from './survey.ts';
import { hideMode, isPathMessage, type HideMode } from '../shared/cosmetic-path.ts';

/** Случайное имя атрибута-маркера для процедурных фильтров этого документа. */
function randomToken(): string {
  const values = crypto.getRandomValues(new Uint32Array(3));
  return `rvv${Array.from(values, (v) => v.toString(36).padStart(7, '0')).join('')}`;
}

/** Сайт вкладки: для фрейма — самый внешний предок, для about:blank и srcdoc origin наследуется. */
function tabHost(): string | null {
  const ancestors = location.ancestorOrigins;
  return httpHostOf(ancestors.length > 0 ? ancestors[ancestors.length - 1] : location.origin);
}

/**
 * Настройки из хранилища без полной нормализации: нужны только поля области действия.
 * Service worker проверяет то же самое по нормализованным настройкам; здесь — быстрый отсев.
 */
function scopeOf(raw: unknown): SiteScope {
  const value = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const hosts = (list: unknown): string[] =>
    Array.isArray(list) ? list.filter((h): h is string => typeof h === 'string') : [];
  return {
    enabled: value.enabled !== false,
    mode: value.mode === 'all' ? 'all' : 'selected',
    sites: hosts(value.sites),
    allowlist: hosts(value.allowlist),
  };
}

/**
 * Запоминает последнее нажатие в этом фрейме. Service worker читает запись, когда страница
 * открывает новую вкладку (src/background/popups.ts): по ней видно, из какого фрейма она открыта
 * и не совпадает ли её адрес со ссылкой, на которую нажал пользователь, — такую вкладку закрывать
 * нельзя. Запись лежит в изолированном мире расширения: странице она недоступна.
 */
function trackClicks(): (watch: PopupWatch) => void {
  let candidate: PopupWatch | undefined;
  const remember = (event: Event): void => {
    if (!event.isTrusted) return;
    // Весь путь события, а не closest(): ссылка может быть снаружи shadow root, в котором нажали.
    const link = event
      .composedPath()
      .find(
        (node): node is HTMLAnchorElement =>
          node instanceof HTMLAnchorElement && node.hasAttribute('href'),
      );
    const record: ClickRecord = { time: Date.now(), href: link?.href ?? '' };
    (globalThis as Record<string, unknown>)[CLICK_RECORD_KEY] = record;
    // Уведомляем только для проверяемой вкладки, один раз и без адреса ссылки.
    // После навигации запись из прежнего документа уже может быть недоступна.
    if (candidate && record.time >= candidate.from) {
      const { until } = candidate;
      candidate = undefined;
      if (record.time <= until && chrome.runtime?.id) {
        chrome.runtime.sendMessage(KEEP_POPUP).catch(() => undefined);
      }
    }
  };
  // mousedown — любая кнопка мыши (средняя, правая с меню «Открыть в новой вкладке»),
  // click — ещё и нажатие с клавиатуры.
  addEventListener('mousedown', remember, true);
  addEventListener('click', remember, true);
  return (watch) => {
    candidate = watch;
  };
}

/** Просит service worker обновить значок вкладки (когда — см. src/content/action.ts). */
function refreshAction(): void {
  const request: ActionRefreshRequest = { type: 'action:refresh' };
  chrome.runtime.sendMessage(request).catch(() => {
    // Расширение перезагружено — обновлять нечего.
  });
}

interface TopState {
  mode?: HideMode;
  update?: () => void;
}

/** Смена пути не перезапускает скриптлеты и не требует повторной вставки стилей. */
function applyCosmetics(response: CosmeticResponse, token: string, parent?: TopState): void {
  const { paths, procedural } = response;
  if (!paths) {
    if (procedural.length) startProcedural(procedural, token);
    return;
  }
  const current = () => hideMode(paths.own, location.pathname, parent?.mode ?? paths.top);
  let mode = current();
  const attribute = token + '-path';
  const mark = (): void => {
    const root = document.documentElement;
    if (!root) return;
    if (mode === 'none') root.removeAttribute(attribute);
    else if (root.getAttribute(attribute) !== mode) root.setAttribute(attribute, mode);
  };
  // В document_start корневой элемент может ещё отсутствовать. При гидратации
  // страница может заменить его или удалить незнакомый атрибут.
  const observer = new MutationObserver(mark);
  const watchRoot = () => {
    observer.disconnect();
    const root = document.documentElement;
    if (root) observer.observe(root, { attributeFilter: [attribute] });
    mark();
  };
  watchRoot();
  new MutationObserver(watchRoot).observe(document, { childList: true });
  const refresh = procedural.length
    ? startProcedural(procedural, token, () => mode !== 'none')
    : undefined;
  const publish = () => {
    chrome.runtime.sendMessage({ type: 'cosmetic:path', mode }).catch(() => undefined);
  };
  const update = (): void => {
    const next = current();
    if (next === mode) return;
    const changed = mode === 'none' || next === 'none';
    mode = next;
    mark();
    if (changed) refresh?.();
    if (!parent) publish();
  };
  if (parent) parent.update = update;
  else {
    publish();
    document.addEventListener('prerenderingchange', publish, { once: true });
  }
  window.navigation.addEventListener('currententrychange', update);
  window.addEventListener('pageshow', (event) => {
    update();
    if (!parent && event.persisted) publish();
  });
}

async function start(): Promise<void> {
  // Ключ совпадает с SETTINGS_KEY (src/shared/settings.ts); сам модуль сюда не подключается,
  // чтобы content script оставался маленьким.
  const stored = await chrome.storage.local.get('settings');
  const scope = scopeOf(stored.settings);
  const top = tabHost();
  const isTabDocument = location.ancestorOrigins.length === 0;
  if (!isSiteProtected(scope, top)) {
    // В режиме «везде» значок по умолчанию говорит «защита работает»: страница сайта из белого
    // списка просит service worker показать обратное. В режиме «только выбранные» значок по
    // умолчанию уже верен, и service worker не будится.
    if (isTabDocument && scope.enabled && scope.mode === 'all') {
      watchAction(true, refreshAction, document, window);
    }
    return;
  }
  if (isTabDocument) watchAction(false, refreshAction, document, window);
  const token = randomToken();
  const watchClicks =
    (stored.settings as { popups?: unknown } | undefined)?.popups !== false
      ? trackClicks()
      : undefined;
  // Сайт страницы сообщают только фреймы: service worker использует его для фреймов страниц,
  // которые Chrome загружает заранее (см. src/background/sender.ts).
  const fromFrame = isTabDocument ? {} : { top };
  const request: CosmeticRequest = { type: 'cosmetic:request', token, ...fromFrame };
  startSurvey((tokens, quirks) => {
    const survey: SurveyRequest = {
      type: 'cosmetic:survey',
      token,
      tokens,
      ...(quirks ? { quirks } : {}),
      ...fromFrame,
    };
    return chrome.runtime.sendMessage<SurveyRequest, SurveyResponse | undefined>(survey);
  });
  // Главный документ мог успеть сменить путь во время чтения шардов.
  // Подписываемся до запроса и сразу снимаем подписку, если она не нужна.
  const parent: TopState = {};
  const receive = (message: unknown, sender: chrome.runtime.MessageSender) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return;
    if (isPopupWatch(message)) return watchClicks?.(message);
    if (isTabDocument || !isPathMessage(message) || !('host' in message) || message.host !== top)
      return;
    parent.mode = message.mode;
    parent.update?.();
  };
  if (!isTabDocument || watchClicks) chrome.runtime.onMessage.addListener(receive);
  const response = await chrome.runtime.sendMessage<CosmeticRequest, CosmeticResponse | undefined>(
    request,
  );
  if (isTabDocument || !response?.paths?.top) {
    chrome.runtime.onMessage.removeListener(receive);
    delete parent.mode;
  }
  if (response) applyCosmetics(response, token, isTabDocument ? undefined : parent);
}

start().catch(() => {
  // Расширение перезагружено или обновлено — контекст content script недействителен.
});
