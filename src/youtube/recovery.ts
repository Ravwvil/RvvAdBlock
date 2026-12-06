// SPDX-License-Identifier: GPL-3.0-only
// Обход блокировки плеера YouTube и пропуск рекламы, вшитой в видеопоток (SSAP), на www.youtube.com.
//
// Перенос логики правил uBlock Origin «uBlock filters – Quick fixes» (октябрь 2026, GPL-3.0):
// rpnt для встроенного скрипта serverContract и trusted-edit-inbound-object для JSON.stringify.
//
// Как это работает. Если YouTube отвечает экраном «блокировщики рекламы запрещены» или плеер
// «зависает» без данных, в userAgent клиента (ytcfg.data_.INNERTUBE_CONTEXT.client.userAgent)
// ставится метка очередной стратегии, и ролик перезапрашивается (loadVideoById). Пока метка стоит,
// перехват JSON.stringify меняет запрос плеера так, как будто он пришёл со страницы канала, из
// встроенного плеера и т. п. — на такие запросы YouTube отвечает без рекламы и без блокировки.
// Стратегии перебираются по очереди. Если реклама всё же вшита в поток (в «Статистике для
// сисадминов» — «SSAP, AD»), плеер перематывается к концу рекламного фрагмента.
import { callOriginal, hookMethod } from './proxy.ts';

export const STRATEGIES = ['channel', 'lactmilli', 'inline', 'yahi'] as const;
export type Strategy = (typeof STRATEGIES)[number];

/**
 * Метки стратегий в userAgent (включая старые, которые uBO ещё учитывает в правилах). У «inline»
 * своей правки запроса нет: только метка #reloadxhr в referer, как у всех.
 */
const MARKERS_RE = /adunit|channel|lactmilli|instream|inline|yahi|eafg/;
/** Справка YouTube, на которую ссылается экран «блокировщики рекламы запрещены». */
const ADBLOCK_HELP_URL = 'https://support.google.com/youtube/answer/3037019';

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null;
}

/** value?.a?.b?.c без исключений для любых значений. */
function get(value: unknown, ...path: string[]): unknown {
  let current = value;
  for (const key of path) current = isObject(current) ? current[key] : undefined;
  return current;
}

/** «Mozilla/5.0 (Windows NT 10.0; Win64; x64) …» → «Mozilla/5.0 (Windows NT 10.0; Win64; x64; channel) …». */
export function userAgentWithStrategy(original: string, strategy: Strategy | null): string {
  if (!strategy) return original;
  const head = /Mozilla\/5\.0 \([^)]+/.exec(original)?.[0];
  return head ? original.replace(head, `${head}; ${strategy}`) : original;
}

/**
 * Правка тела запроса плеера (есть attestationRequest) по метке стратегии в userAgent.
 * Возвращает изменённую копию или null, если запрос не тот или метки нет.
 */
export function editPlayerRequest(
  body: unknown,
  now: number,
  clone: (value: unknown) => unknown,
): unknown {
  if (!isObject(body) || !body.attestationRequest) return null;
  const userAgent = get(body, 'context', 'client', 'userAgent');
  if (typeof userAgent !== 'string' || !MARKERS_RE.test(userAgent)) return null;
  const edited = clone(body);
  if (!isObject(edited)) return null;

  const client = get(edited, 'context', 'client');
  const playback = get(edited, 'playbackContext');
  const content = get(playback, 'contentPlaybackContext');
  if (userAgent.includes('channel') && isObject(client) && client.clientName === 'WEB') {
    client.clientScreen = 'CHANNEL';
  }
  if (userAgent.includes('lactmilli')) edited.params = '8AUB';
  if (userAgent.includes('yahi')) edited.params = 'YAHI';
  if (userAgent.includes('instream') && isObject(playback) && isObject(content)) {
    playback.adPlaybackContext = { adType: 'AD_TYPE_INSTREAM' };
  }
  if (/channel|lactmilli|instream/.test(userAgent) && isObject(content)) {
    content.lactMilliseconds = String(now);
  }
  if (isObject(content) && typeof content.referer === 'string') {
    content.referer = content.referer.replace(/(?:#reloadxhr)?$/, '#reloadxhr');
  }
  return edited;
}

export interface PlayerProgress {
  readonly current: number;
  readonly duration: number;
  readonly loaded: number;
}

/** Состояние плеера #movie_player в момент проверки. */
export interface PlayerSnapshot {
  readonly hasPlayer: boolean;
  /** Страница ролика (/watch?) или встроенный плеер (/embed/). */
  readonly onPlayerPage: boolean;
  readonly inPlaylistUrl: boolean;
  /** Позиция из параметра t адреса (parseInt, как в uBO): «90», «90s» → 90; нет — NaN. */
  readonly urlStart: number;
  /** getPlayerResponse(), getStatsForNerds(), getPlaylistId() — как есть. */
  readonly response: unknown;
  readonly stats: unknown;
  readonly playlistId: unknown;
  readonly progress: PlayerProgress | null;
  readonly buffering: boolean;
}

export interface RecoveryState {
  /** Стратегии, которые ещё можно попробовать; первая — следующая или текущая. */
  readonly remaining: readonly Strategy[];
  /** Плеер «завис» без данных — при следующей проверке включить стратегию. */
  readonly stuck: boolean;
}

export const INITIAL_STATE: RecoveryState = { remaining: STRATEGIES, stuck: false };

export type RecoveryAction =
  | { readonly type: 'none' }
  | {
      readonly type: 'strategy';
      readonly strategy: Strategy | null;
      readonly reload: { readonly videoId: string; readonly start: number } | null;
    }
  | { readonly type: 'seek'; readonly to: number }
  | { readonly type: 'restore-playlist' };

const NONE: RecoveryAction = { type: 'none' };

/** Экран «блокировщики рекламы запрещены» вместо видео (не капча и не иная ошибка). */
export function isAdblockWall(response: unknown): boolean {
  if (get(response, 'playabilityStatus', 'status') !== 'UNPLAYABLE') return false;
  const screen = get(response, 'playabilityStatus', 'errorScreen');
  if (get(screen, 'playerErrorMessageRenderer', 'playerCaptchaViewModel')) return false;
  const runs =
    get(screen, 'playerErrorMessageRenderer', 'subreason', 'runs') ||
    get(
      screen,
      'playerInterstitialRenderer',
      'content',
      'interstitialViewModel',
      'description',
      'commandRuns',
    );
  const text = JSON.stringify(runs) ?? '';
  return text.includes('WEB_PAGE_TYPE_UNKNOWN') && text.includes(ADBLOCK_HELP_URL);
}

/** Плеер буферизует, но данных нет совсем: 0 секунд в буфере и разрешение 0x0. */
function isStuck(snapshot: PlayerSnapshot, state: RecoveryState): boolean {
  return (
    snapshot.buffering &&
    get(snapshot.stats, 'buffer_health_seconds') === '0.00 s' &&
    get(snapshot.stats, 'resolution') === '0x0' &&
    state.remaining.length > 0
  );
}

/** Сигнал «плеер завис» (уведомление о перебоях или служебный пакет плеера). */
export function markStuck(snapshot: PlayerSnapshot, state: RecoveryState): RecoveryState {
  if (!snapshot.hasPlayer || !isStuck(snapshot, state)) return state;
  // Метка #reloadxhr в адресе статистики: текущая стратегия уже применена и не помогла.
  const tracking = get(snapshot.response, 'playbackTracking', 'videostatsPlaybackUrl', 'baseUrl');
  const failed = typeof tracking === 'string' && tracking.includes('reloadxhr');
  return { remaining: failed ? state.remaining.slice(1) : state.remaining, stuck: true };
}

/** Что делать при очередной проверке плеера (вызывается при изменениях страницы). */
export function decide(
  snapshot: PlayerSnapshot,
  state: RecoveryState,
): { state: RecoveryState; action: RecoveryAction } {
  if (!snapshot.hasPlayer || !snapshot.onPlayerPage) {
    return { state: { ...state, remaining: STRATEGIES }, action: NONE };
  }
  const progress = snapshot.progress;
  const playing =
    (progress !== null &&
      progress.duration > 0 &&
      (progress.loaded < progress.duration || progress.duration - progress.current > 1)) ||
    Boolean(get(snapshot.response, 'videoDetails', 'isLive'));

  const videoId = get(snapshot.response, 'videoDetails', 'videoId');
  const startValue = get(snapshot.response, 'playerConfig', 'playbackStartConfig', 'startSeconds');
  const start = (typeof startValue === 'number' && startValue) || snapshot.urlStart || 0;
  const reload = typeof videoId === 'string' ? { videoId, start } : null;

  // Экран «блокировщики рекламы запрещены» — независимо от прогресса: у плеера со стеной медиа
  // может не быть вовсе. Очередная стратегия ставится и перезапрашивает ролик; примененная
  // стратегия срезается после, а не до, иначе первая никогда не применится. Когда стратегий не
  // осталось — один раз возвращаем исходный userAgent и больше ролик не перезапрашиваем.
  if (isAdblockWall(snapshot.response)) {
    const next = state.remaining[0];
    if (next) {
      return {
        state: { remaining: state.remaining.slice(1), stuck: false },
        action: { type: 'strategy', strategy: next, reload },
      };
    }
    return {
      state: { ...state, stuck: false },
      action: { type: 'strategy', strategy: null, reload: null },
    };
  }

  // Без «Статистики для сисадминов» не понять, что происходит с плеером, — дальше ничего не делаем.
  if (!playing || !snapshot.stats) return { state, action: NONE };

  const debugInfo = get(snapshot.stats, 'debug_info');
  if (typeof debugInfo === 'string' && debugInfo.startsWith('SSAP, AD')) {
    // Идёт реклама, вшитая в поток: перематываем к концу рекламного фрагмента.
    return progress && progress.duration > 0
      ? { state, action: { type: 'seek', to: progress.duration } }
      : { state, action: NONE };
  }

  if (state.remaining.length === 0) {
    // Все стратегии перепробованы — возвращаем исходный userAgent.
    return {
      state: { ...state, stuck: false },
      action: { type: 'strategy', strategy: null, reload: null },
    };
  }
  const next = state.remaining[0];
  if (next && state.stuck && isStuck(snapshot, state)) {
    return {
      state: { ...state, stuck: false },
      action: { type: 'strategy', strategy: next, reload },
    };
  }
  if (
    !state.stuck &&
    progress !== null &&
    progress.current - start > 0.1 &&
    progress.current - start < 5 &&
    snapshot.inPlaylistUrl &&
    snapshot.playlistId === null
  ) {
    // После перезапроса ролик теряет плейлист — восстанавливаем панель плейлиста.
    return { state, action: { type: 'restore-playlist' } };
  }
  return { state, action: NONE };
}

/** Служебный пакет плеера, после которого uBO проверяет, не завис ли плеер. */
export function isStuckSignal(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  try {
    // Proxy страницы может бросить при чтении constructor или length — тогда это не наш сигнал.
    if ((value as { constructor?: { name?: unknown } }).constructor?.name !== 'Uint8Array') {
      return false;
    }
    const bytes = value as Uint8Array;
    return (
      bytes.buffer.byteLength === bytes.length && (bytes.length === 104 || bytes.length === 105)
    );
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// Связь с плеером на странице.

function playerElement(): HTMLElement | null {
  return document.getElementById('movie_player');
}

/** Вызов метода API плеера (если он есть) без исключений. */
function callPlayer(player: Element | null, name: string, ...args: unknown[]): unknown {
  const method: unknown = player ? Reflect.get(player, name) : undefined;
  if (typeof method !== 'function') return undefined;
  try {
    return Reflect.apply(method, player, args) as unknown;
  } catch {
    return undefined;
  }
}

function toProgress(value: unknown): PlayerProgress | null {
  const current = get(value, 'current');
  const duration = get(value, 'duration');
  const loaded = get(value, 'loaded');
  return typeof current === 'number' && typeof duration === 'number' && typeof loaded === 'number'
    ? { current, duration, loaded }
    : null;
}

function takeSnapshot(): PlayerSnapshot {
  const player = playerElement();
  return {
    hasPlayer: player !== null,
    onPlayerPage: location.href.includes('/watch?') || location.href.includes('/embed/'),
    inPlaylistUrl: location.href.includes('&list='),
    urlStart: parseInt(new URLSearchParams(location.search).get('t') ?? '', 10),
    response: callPlayer(player, 'getPlayerResponse'),
    stats: callPlayer(player, 'getStatsForNerds'),
    playlistId: callPlayer(player, 'getPlaylistId'),
    progress: toProgress(callPlayer(player, 'getProgressState')),
    buffering: Boolean(get(callPlayer(player, 'getPlayerStateObject'), 'isBuffering')),
  };
}

/** У подписчиков YouTube Premium рекламы нет — там ничего не делаем. */
function isPremium(): boolean {
  const logo = get(
    Reflect.get(window, 'ytInitialData'),
    'topbar',
    'desktopTopbarRenderer',
    'logo',
    'topbarLogoRenderer',
    'iconImage',
    'iconType',
  );
  return (
    logo === 'YOUTUBE_PREMIUM_LOGO' ||
    document.getElementById('masthead')?.getAttribute('logo-type') === 'YOUTUBE_PREMIUM_LOGO'
  );
}

let originalUserAgent: string | null = null;

function setStrategy(strategy: Strategy | null): void {
  const client = get(Reflect.get(window, 'ytcfg'), 'data_', 'INNERTUBE_CONTEXT', 'client');
  if (!isObject(client) || typeof client.userAgent !== 'string') return;
  originalUserAgent ??= client.userAgent;
  client.userAgent = userAgentWithStrategy(originalUserAgent, strategy);
}

function perform(action: RecoveryAction): void {
  const player = playerElement();
  switch (action.type) {
    case 'none':
      return;
    case 'strategy':
      setStrategy(action.strategy);
      if (action.reload)
        callPlayer(player, 'loadVideoById', action.reload.videoId, action.reload.start);
      return;
    case 'seek':
      callPlayer(player, 'seekTo', action.to);
      return;
    case 'restore-playlist': {
      const manager = document.querySelector('yt-playlist-manager');
      const data = callPlayer(manager, 'getPlaylistData');
      if (data) {
        callPlayer(manager, 'setPlaylistData', data);
        callPlayer(manager, 'setPlayerPlaybackControlData', {
          playlistPanelRenderer: data,
        });
      }
      return;
    }
  }
}

/** Перехват JSON.stringify: правка запросов плеера по метке стратегии. */
function hookRequestEditing(): void {
  const nativeParse = JSON.parse;
  hookMethod(JSON, 'stringify', (target, thisArg, args) => {
    const edited = editPlayerRequest(args[0], Date.now(), (value) =>
      nativeParse(callOriginal(target, JSON, [value]) as string),
    );
    if (edited !== null) args[0] = edited;
    return callOriginal(target, thisArg, args);
  });
}

/** Запуск на www.youtube.com, в том числе во встроенном плеере (кроме YouTube TV). */
export function startRecovery(): void {
  let state = INITIAL_STATE;
  let premium = false;
  const mark = (): void => {
    if (!premium) state = markStuck(takeSnapshot(), state);
  };

  hookRequestEditing();
  hookMethod(Map.prototype, 'has', (target, thisArg, args) => {
    if (args[0] === 'onSnackbarMessage' && !state.stuck) mark();
    return callOriginal(target, thisArg, args);
  });
  hookMethod(Array.prototype, 'push', (target, thisArg, args) => {
    if (isStuckSignal(args[0])) mark();
    return callOriginal(target, thisArg, args);
  });

  document.addEventListener('DOMContentLoaded', () => {
    // Перезапрос по стратегии — повод для контрольного тика: настоящий плеер после него
    // перерисовывается (это даст мутацию), но если стена на месте и DOM не изменился, без
    // контрольного тика автомат остановился бы на первой стратегии.
    const RETRY_MS = 1000;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const tick = (): void => {
      premium ||= isPremium();
      if (premium) {
        observer.disconnect();
        return;
      }
      const result = decide(takeSnapshot(), state);
      state = result.state;
      perform(result.action);
      if (result.action.type === 'strategy' && result.action.reload) {
        clearTimeout(retryTimer);
        retryTimer = setTimeout(tick, RETRY_MS);
      }
    };
    const observer = new MutationObserver(tick);
    tick();
    if (!premium) observer.observe(document, { childList: true, subtree: true });
  });
}
