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
import { CLICK_RECORD_KEY, type ClickRecord } from '../shared/popup-click.ts';
import { isSiteProtected, type SiteScope } from '../shared/site-scope.ts';
import type {
  ActionRefreshRequest,
  CosmeticRequest,
  SurveyRequest,
  SurveyResponse,
} from '../shared/messages.ts';
import type { ProceduralFilter } from '../shared/procedural.ts';
import { watchAction } from './action.ts';
import { startProcedural } from './procedural.ts';
import { startSurvey } from './survey.ts';

/** Случайное имя атрибута-маркера для процедурных фильтров этого документа. */
function randomToken(): string {
  const values = crypto.getRandomValues(new Uint32Array(3));
  return `rvv${Array.from(values, (v) => v.toString(36).padStart(7, '0')).join('')}`;
}

const token = randomToken();

function onResponse(response: unknown): void {
  const procedural = (response as { procedural?: unknown } | undefined)?.procedural;
  if (Array.isArray(procedural) && procedural.length > 0) {
    startProcedural(procedural as ProceduralFilter[], token);
  }
}

/** Хост из origin; null — не http(s) (about:blank верхнего уровня, file: и т. п.). */
function hostOfOrigin(origin: string | undefined): string | null {
  const m = /^https?:\/\/(\[[^\]]+\]|[^/:]+)/.exec(origin ?? '');
  return m?.[1] ? m[1].toLowerCase().replace(/\.$/, '') : null;
}

/** Сайт вкладки: для фрейма — самый внешний предок, для about:blank и srcdoc origin наследуется. */
function tabHost(): string | null {
  const ancestors = location.ancestorOrigins;
  return hostOfOrigin(ancestors.length > 0 ? ancestors[ancestors.length - 1] : location.origin);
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
function trackClicks(): void {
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
  };
  // mousedown — любая кнопка мыши (средняя, правая с меню «Открыть в новой вкладке»),
  // click — ещё и нажатие с клавиатуры.
  addEventListener('mousedown', remember, true);
  addEventListener('click', remember, true);
}

/** Просит service worker обновить значок вкладки (когда — см. src/content/action.ts). */
function refreshAction(): void {
  const request: ActionRefreshRequest = { type: 'action:refresh' };
  chrome.runtime.sendMessage(request).catch(() => {
    // Расширение перезагружено — обновлять нечего.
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
  if ((stored.settings as { popups?: unknown } | undefined)?.popups !== false) trackClicks();
  // Сайт страницы сообщают только фреймы: service worker использует его для фреймов страниц,
  // которые Chrome загружает заранее (см. src/background/sender.ts).
  const fromFrame = isTabDocument ? {} : { top };
  const request: CosmeticRequest = { type: 'cosmetic:request', token, ...fromFrame };
  startSurvey((tokens, quirks) => {
    const survey: SurveyRequest = {
      type: 'cosmetic:survey',
      tokens,
      ...(quirks ? { quirks } : {}),
      ...fromFrame,
    };
    return chrome.runtime.sendMessage<SurveyRequest, SurveyResponse | undefined>(survey);
  });
  onResponse(await chrome.runtime.sendMessage(request));
}

start().catch(() => {
  // Расширение перезагружено или обновлено — контекст content script недействителен.
});
