// Ответы плеера, приходящие по сети (fetch и XMLHttpRequest).
// Как в правилах uBO для www.youtube.com (trusted-replace-fetch-response, json-prune-xhr-response):
// ответ переписывается целиком до того, как его прочитает страница, поэтому неважно, как именно
// плеер его разбирает — json(), text() + JSON.parse или поток.
import { pruneAdSlotItems, pruneAds, pruneShorts, RESPONSE_AD_KEYS } from './prune.ts';
import { callOriginal, hookGetter, hookMethod } from './proxy.ts';

/** Адреса с данными плеера: /player, /get_watch, /playlist?, watch?v= (XHR). */
const PLAYER_DATA_URL_RE = /\/(?:player|get_watch)(?:\?|$)|\/playlist\?|\/watch\?[tv]=/;
/** Лента Shorts. */
const REEL_URL_RE = /\/reel_watch_sequence(?:\?|$)/;

export function isPlayerDataUrl(url: string): boolean {
  return PLAYER_DATA_URL_RE.test(url);
}

export function isReelUrl(url: string): boolean {
  return REEL_URL_RE.test(url);
}

/**
 * Переименовывает рекламные поля прямо в тексте ответа: «"adPlacements"» → «"no_ads"». Плеер не
 * видит рекламы, а остальной ответ не меняется ни на байт. Экранированные кавычки внутри строк
 * (\"adPlacements\") не совпадают с шаблоном. Двоеточие после ключа отличает его от
 * строкового значения с таким же текстом.
 */
export function renameAdKeys(text: string): string {
  return text.replace(/"(?:adPlacements|adSlots)"(?=\s*:)/g, '"no_ads"');
}

type TextRewriter = (text: string) => string;

/** Переписывает текст JSON через разбор: для правок, которые нельзя сделать заменой строк. */
function jsonRewriter(prune: (value: unknown) => boolean): TextRewriter {
  const parse = JSON.parse;
  const stringify = JSON.stringify;
  return (text) => {
    try {
      const value: unknown = parse(text);
      return prune(value) ? stringify(value) : text;
    } catch {
      return text;
    }
  };
}

const pruneShortsText = jsonRewriter(pruneShorts);
const pruneAdSlotsText = jsonRewriter(pruneAdSlotItems);

/**
 * Как переписать ответ с этим адресом, или null — ответ не трогаем. adSlots — убрать ещё и
 * рекламные карточки из ответа /get_watch (fetch на m.youtube.com).
 */
export function rewriterFor(url: string, adSlots = false): TextRewriter | null {
  if (adSlots && url.includes('/get_watch')) {
    return isPlayerDataUrl(url) ? (text) => pruneAdSlotsText(renameAdKeys(text)) : pruneAdSlotsText;
  }
  // /^\W+$/ — адрес без букв и цифр: так в правилах uBO помечен ещё один запрос плеера.
  if (isPlayerDataUrl(url) || /^\W+$/.test(url)) return renameAdKeys;
  if (isReelUrl(url)) return pruneShortsText;
  return null;
}

function requestUrl(input: unknown): string {
  if (typeof input === 'string') return input;
  if (input instanceof Request) return input.url;
  return String(input);
}

/** Новый Response с другим текстом, но теми же статусом, заголовками, url и type. */
async function rewriteResponse(response: Response, rewrite: TextRewriter): Promise<Response> {
  try {
    const before = await response.clone().text();
    const after = rewrite(before);
    if (after === before) return response;
    const replaced = new Response(after, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
    Object.defineProperties(replaced, {
      ok: { value: response.ok },
      redirected: { value: response.redirected },
      type: { value: response.type },
      url: { value: response.url },
    });
    return replaced;
  } catch {
    return response;
  }
}

export function hookFetch(adSlots: boolean): void {
  hookMethod(window, 'fetch', (target, thisArg, args) => {
    const result = callOriginal(target, thisArg, args) as Promise<Response>;
    const rewrite = rewriterFor(requestUrl(args[0]), adSlots);
    return rewrite ? result.then((response) => rewriteResponse(response, rewrite)) : result;
  });
}

interface XhrState {
  url: string;
  /** Исходный и переписанный текст — чтобы не переписывать при каждом чтении. */
  source?: string;
  result?: string;
}

export function hookXhr(): void {
  const proto = XMLHttpRequest.prototype;
  const states = new WeakMap<XMLHttpRequest, XhrState>();

  hookMethod(proto, 'open', (target, thisArg, args) => {
    if (thisArg instanceof XMLHttpRequest) states.set(thisArg, { url: String(args[1]) });
    return callOriginal(target, thisArg, args);
  });

  const rewrittenText = (xhr: XMLHttpRequest, text: string): string => {
    const state = states.get(xhr);
    const rewrite = state && xhr.readyState === XMLHttpRequest.DONE ? rewriterFor(state.url) : null;
    if (!state || !rewrite) return text;
    if (state.source !== text) {
      state.source = text;
      state.result = rewrite(text);
    }
    return state.result ?? text;
  };

  hookGetter(proto, 'responseText', (target, thisArg, args) => {
    const text = callOriginal(target, thisArg, args);
    return thisArg instanceof XMLHttpRequest && typeof text === 'string'
      ? rewrittenText(thisArg, text)
      : text;
  });

  hookGetter(proto, 'response', (target, thisArg, args) => {
    const value = callOriginal(target, thisArg, args);
    if (!(thisArg instanceof XMLHttpRequest)) return value;
    if (typeof value === 'string') return rewrittenText(thisArg, value);
    // responseType = 'json': браузер сам разбирает ответ и отдаёт один и тот же объект.
    const url = states.get(thisArg)?.url ?? '';
    if (thisArg.responseType === 'json') {
      if (isPlayerDataUrl(url)) pruneAds(value, RESPONSE_AD_KEYS);
      else if (isReelUrl(url)) pruneShorts(value);
    }
    return value;
  });
}
