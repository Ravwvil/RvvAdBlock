import { describe, expect, it } from 'vitest';
import {
  decide,
  editPlayerRequest,
  INITIAL_STATE,
  isAdblockWall,
  isStuckSignal,
  markStuck,
  STRATEGIES,
  userAgentWithStrategy,
  type PlayerSnapshot,
  type RecoveryState,
} from '../../../src/youtube/recovery.ts';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36,gzip(gfe)';
const clone = (value: unknown): unknown => structuredClone(value);

describe('userAgentWithStrategy', () => {
  it('добавляет метку стратегии в скобки с платформой', () => {
    expect(userAgentWithStrategy(UA, 'channel')).toBe(UA.replace('x64)', 'x64; channel)'));
  });

  it('сохраняет платформу macOS и вставляет метку только в первую пару скобок', () => {
    const mac =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)';
    expect(userAgentWithStrategy(mac, 'inline')).toBe(mac.replace('10_15_7)', '10_15_7; inline)'));
  });

  it('без стратегии — исходный userAgent', () => {
    expect(userAgentWithStrategy(UA, null)).toBe(UA);
    expect(userAgentWithStrategy('нестандартный', 'yahi')).toBe('нестандартный');
  });
});

describe('editPlayerRequest', () => {
  // Метка — не обязательно текущая стратегия: правила uBO ещё учитывают прежнюю «instream».
  const request = (marker: string | null) => ({
    attestationRequest: { omitBotguardData: true },
    context: {
      client: {
        clientName: 'WEB',
        userAgent: marker ? UA.replace('x64)', `x64; ${marker})`) : UA,
      },
    },
    playbackContext: {
      contentPlaybackContext: {
        referer: 'https://www.youtube.com/watch?v=abc',
        lactMilliseconds: '-1',
      },
    },
    videoId: 'abc',
  });

  it('без метки стратегии и не для запроса плеера — ничего не меняет', () => {
    expect(editPlayerRequest(request(null), 1, clone)).toBeNull();
    const { attestationRequest, ...notPlayer } = request('channel');
    expect(editPlayerRequest(notPlayer, 1, clone)).toBeNull();
    expect(editPlayerRequest('строка', 1, clone)).toBeNull();
  });

  it('channel: запрос как со страницы канала, исходный объект не меняется', () => {
    const original = request('channel');
    const edited = editPlayerRequest(original, 1790000000000, clone);
    expect(edited).toMatchObject({
      context: { client: { clientScreen: 'CHANNEL' } },
      playbackContext: {
        contentPlaybackContext: {
          lactMilliseconds: '1790000000000',
          referer: 'https://www.youtube.com/watch?v=abc#reloadxhr',
        },
      },
    });
    expect(original.context.client).not.toHaveProperty('clientScreen');
  });

  it.each([
    ['lactmilli', { params: '8AUB' }],
    ['yahi', { params: 'YAHI' }],
    ['instream', { playbackContext: { adPlaybackContext: { adType: 'AD_TYPE_INSTREAM' } } }],
  ] as const)('%s', (strategy, expected) => {
    expect(editPlayerRequest(request(strategy), 1, clone)).toMatchObject(expected);
  });

  it('inline: только метка #reloadxhr в referer', () => {
    const edited = editPlayerRequest(request('inline'), 1, clone);
    expect(edited).toMatchObject({
      playbackContext: {
        contentPlaybackContext: {
          lactMilliseconds: '-1',
          referer: 'https://www.youtube.com/watch?v=abc#reloadxhr',
        },
      },
    });
    expect(edited).not.toHaveProperty('params');
    expect(edited).not.toHaveProperty('context.client.clientScreen');
    expect(edited).not.toHaveProperty('playbackContext.adPlaybackContext');
  });

  it('метка #reloadxhr не дублируется', () => {
    const body = request('yahi');
    body.playbackContext.contentPlaybackContext.referer += '#reloadxhr';
    expect(editPlayerRequest(body, 1, clone)).toMatchObject({
      playbackContext: {
        contentPlaybackContext: { referer: 'https://www.youtube.com/watch?v=abc#reloadxhr' },
      },
    });
  });
});

/** Ответ плеера с экраном «блокировщики рекламы запрещены». */
const ADBLOCK_WALL = {
  videoDetails: { videoId: 'abc' },
  playerConfig: { playbackStartConfig: { startSeconds: 12 } },
  playabilityStatus: {
    status: 'UNPLAYABLE',
    errorScreen: {
      playerErrorMessageRenderer: {
        subreason: {
          runs: [
            {
              text: 'Подробнее',
              navigationEndpoint: {
                commandMetadata: { webCommandMetadata: { webPageType: 'WEB_PAGE_TYPE_UNKNOWN' } },
                urlEndpoint: { url: 'https://support.google.com/youtube/answer/3037019' },
              },
            },
          ],
        },
      },
    },
  },
};

const snapshot = (patch: Partial<PlayerSnapshot> = {}): PlayerSnapshot => ({
  hasPlayer: true,
  onPlayerPage: true,
  inPlaylistUrl: false,
  urlStart: NaN,
  response: { videoDetails: { videoId: 'abc' } },
  stats: { debug_info: '', buffer_health_seconds: '10.00 s', resolution: '1920x1080' },
  playlistId: 'PL',
  progress: { current: 30, duration: 200, loaded: 60 },
  buffering: false,
  ...patch,
});

const STUCK: Partial<PlayerSnapshot> = {
  buffering: true,
  stats: { buffer_health_seconds: '0.00 s', resolution: '0x0' },
};

describe('isAdblockWall', () => {
  it('узнаёт экран «блокировщики рекламы запрещены»', () => {
    expect(isAdblockWall(ADBLOCK_WALL)).toBe(true);
  });

  it('капча и прочие ошибки — не он', () => {
    const captcha = structuredClone(ADBLOCK_WALL);
    Object.assign(captcha.playabilityStatus.errorScreen.playerErrorMessageRenderer, {
      playerCaptchaViewModel: {},
    });
    expect(isAdblockWall(captcha)).toBe(false);
    expect(isAdblockWall({ playabilityStatus: { status: 'UNPLAYABLE' } })).toBe(false);
    expect(isAdblockWall({ playabilityStatus: { status: 'OK' } })).toBe(false);
  });
});

describe('decide', () => {
  it('экран блокировки: первая стратегия и перезапрос ролика с той же позиции', () => {
    const { state, action } = decide(snapshot({ response: ADBLOCK_WALL }), INITIAL_STATE);
    expect(action).toEqual({
      type: 'strategy',
      strategy: 'channel',
      reload: { videoId: 'abc', start: 12 },
    });
    expect(state.remaining).toEqual(['lactmilli', 'inline', 'yahi']);
  });

  it('стойкая стена: каждая стратегия применяется по разу, затем исходный userAgent и стоп', () => {
    let state: RecoveryState = INITIAL_STATE;
    const applied: (typeof STRATEGIES)[number][] = [];
    // Стена не уходит: каждый тик плеер показывает её снова.
    for (let tick = 0; tick < 12; tick++) {
      const result = decide(snapshot({ response: ADBLOCK_WALL }), state);
      state = result.state;
      const action = result.action;
      if (action.type !== 'strategy')
        throw new Error(`Ожидалась стратегия, получено ${action.type}`);
      if (action.strategy === null) {
        // Стратегии исчерпаны: вернуть userAgent и больше ролик не перезапрашивать.
        expect(action.reload).toBeNull();
        // Все дальнейшие тики — то же самое, без перезапроса.
        expect(decide(snapshot({ response: ADBLOCK_WALL }), state).action).toEqual(action);
        break;
      }
      expect(action.reload).toEqual({ videoId: 'abc', start: 12 });
      applied.push(action.strategy);
    }
    expect(applied).toEqual([...STRATEGIES]);
  });

  it('экран блокировки обходится и без прогресса плеера (холодное открытие ролика)', () => {
    const cold = snapshot({ response: ADBLOCK_WALL, progress: null });
    expect(decide(cold, INITIAL_STATE).action).toMatchObject({
      type: 'strategy',
      strategy: 'channel',
    });
  });

  it('вшитая реклама (SSAP): перемотка к концу фрагмента', () => {
    const ssap = snapshot({
      stats: { debug_info: 'SSAP, AD 1/2' },
      progress: { current: 3, duration: 15, loaded: 15 },
    });
    expect(decide(ssap, INITIAL_STATE).action).toEqual({ type: 'seek', to: 15 });
  });

  it('зависание: сначала отметка, при следующей проверке — стратегия и перезапрос', () => {
    const stuck = snapshot(STUCK);
    const marked = markStuck(stuck, INITIAL_STATE);
    expect(marked).toEqual({ remaining: STRATEGIES, stuck: true });
    const { state, action } = decide(stuck, marked);
    expect(action).toEqual({
      type: 'strategy',
      strategy: 'channel',
      reload: { videoId: 'abc', start: 0 },
    });
    expect(state.stuck).toBe(false);
  });

  it('зависание после уже применённой стратегии (#reloadxhr) — она пропускается', () => {
    const stuck = snapshot({
      ...STUCK,
      response: {
        playbackTracking: { videostatsPlaybackUrl: { baseUrl: 'https://s/?r=#reloadxhr' } },
      },
    });
    expect(markStuck(stuck, INITIAL_STATE).remaining).toEqual(['lactmilli', 'inline', 'yahi']);
  });

  it('обычное воспроизведение и досмотренное видео — ничего не делаем', () => {
    expect(decide(snapshot(), INITIAL_STATE).action).toEqual({ type: 'none' });
    const ended = snapshot({ progress: { current: 200, duration: 200, loaded: 200 } });
    expect(decide(ended, INITIAL_STATE).action).toEqual({ type: 'none' });
    expect(markStuck(snapshot(), INITIAL_STATE)).toBe(INITIAL_STATE);
  });

  it('после перезапроса в плейлисте восстанавливает панель плейлиста', () => {
    const lost = snapshot({
      inPlaylistUrl: true,
      playlistId: null,
      progress: { current: 1, duration: 200, loaded: 30 },
    });
    expect(decide(lost, INITIAL_STATE).action).toEqual({ type: 'restore-playlist' });
  });

  it('уход со страницы ролика сбрасывает перебор стратегий', () => {
    const state: RecoveryState = { remaining: ['yahi'], stuck: false };
    expect(decide(snapshot({ onPlayerPage: false }), state).state.remaining).toEqual(STRATEGIES);
  });

  it('без «Статистики для сисадминов» нет ни перемотки, ни стратегий по зависанию', () => {
    const ssap = snapshot({ stats: null, progress: { current: 3, duration: 15, loaded: 15 } });
    expect(decide(ssap, INITIAL_STATE).action).toEqual({ type: 'none' });
    const stuck = snapshot({ ...STUCK, stats: undefined });
    expect(decide(stuck, { ...INITIAL_STATE, stuck: true }).action).toEqual({ type: 'none' });
  });

  it('позиция перезапроса: startSeconds, иначе параметр t адреса, иначе 0', () => {
    const wall = (startSeconds: number, urlStart: number) =>
      decide(
        snapshot({
          response: { ...ADBLOCK_WALL, playerConfig: { playbackStartConfig: { startSeconds } } },
          urlStart,
        }),
        INITIAL_STATE,
      ).action;
    expect(wall(12, 90)).toMatchObject({ reload: { start: 12 } });
    expect(wall(0, 90)).toMatchObject({ reload: { start: 90 } });
    expect(wall(0, NaN)).toMatchObject({ reload: { start: 0 } });
  });

  it('плейлист не восстанавливается, пока ролик не сдвинулся с позиции старта', () => {
    const atStart = snapshot({
      inPlaylistUrl: true,
      playlistId: null,
      progress: { current: 0.05, duration: 200, loaded: 30 },
    });
    expect(decide(atStart, INITIAL_STATE).action).toEqual({ type: 'none' });
  });
});

describe('isStuckSignal', () => {
  it('служебный пакет 104/105 байт', () => {
    expect(isStuckSignal(new Uint8Array(104))).toBe(true);
    expect(isStuckSignal(new Uint8Array(105))).toBe(true);
    expect(isStuckSignal(new Uint8Array(new ArrayBuffer(200), 0, 104))).toBe(false);
    expect(isStuckSignal(new Uint8Array(10))).toBe(false);
    expect(isStuckSignal([1, 2])).toBe(false);
    expect(isStuckSignal(null)).toBe(false);
  });
});

describe('isStuckSignal: не бросает на чужих объектах', () => {
  it('Proxy с бросающей ловушкой и объект с бросающим геттером — false, а не исключение', () => {
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error('boom');
        },
      },
    );
    expect(isStuckSignal(hostile)).toBe(false);
    const getter = Object.defineProperty({}, 'length', {
      get() {
        throw new Error('boom');
      },
    });
    expect(isStuckSignal(getter)).toBe(false);
  });
});
