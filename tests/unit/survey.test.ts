import { describe, expect, it } from 'vitest';
import {
  createSurveyor,
  SURVEY_BURST,
  SURVEY_DELAY_MS,
  SURVEY_FIRST_DELAY_MS,
  SURVEY_MAX_FAILURES,
  SURVEY_MAX_SEEN,
  SURVEY_RETRY_DELAY_MS,
  SURVEY_SLOW_DELAY_MS,
  SURVEY_WINDOW_MS,
} from '../../src/content/survey.ts';
import {
  SURVEY_MAX_TOKEN_LENGTH,
  SURVEY_MAX_TOKENS,
  type SurveyResponse,
} from '../../src/shared/messages.ts';

/** Обзор с ручными таймерами и ответами service worker. */
function harness(quirks = false) {
  const state = {
    now: 0,
    timers: [] as { run: () => void; ms: number }[],
    sent: [] as string[][],
    replies: [] as ((response?: SurveyResponse) => void)[],
    failures: [] as ((error: Error) => void)[],
    stopped: 0,
    alive: true,
  };
  const surveyor = createSurveyor({
    quirks,
    send: (tokens) => {
      state.sent.push(tokens);
      return new Promise((resolve, reject) => {
        state.replies.push(resolve);
        state.failures.push(reject);
      });
    },
    setTimer: (run, ms) => void state.timers.push({ run, ms }),
    now: () => state.now,
    alive: () => state.alive,
    onStop: () => void state.stopped++,
  });
  /** Срабатывает единственный ожидающий таймер; возвращает его задержку. */
  const fire = (): number => {
    expect(state.timers).toHaveLength(1);
    const timer = state.timers.shift();
    state.now += timer?.ms ?? 0;
    timer?.run();
    return timer?.ms ?? -1;
  };
  /** Отправка не удалась: service worker остановлен или расширение перезагружено. */
  const fail = async (): Promise<void> => {
    state.replies.shift();
    state.failures.shift()?.(new Error('The message port closed before a response was received.'));
    await Promise.resolve();
    await Promise.resolve();
  };
  /** Service worker ответил на последнюю отправку. */
  const reply = async (response?: SurveyResponse): Promise<void> => {
    state.replies.shift()?.(response);
    state.failures.shift();
    await Promise.resolve();
    await Promise.resolve();
  };
  return { state, surveyor, fire, reply, fail };
}

describe('обзор страницы: учёт class и id', () => {
  it('не отправляет имена, которые не попадают в таблицу простых селекторов', () => {
    const { state, surveyor, fire } = harness();
    surveyor.addClass('hover:bg-blue');
    surveyor.addClass('w-[120px]');
    surveyor.addId('12345');
    expect(state.timers).toEqual([]);
    surveyor.addId('ad-12345');
    fire();
    expect(state.sent).toEqual([['#ad-12345']]);
  });

  it('каждый class и id отправляется один раз, пачкой', async () => {
    const { state, surveyor, fire, reply } = harness();
    surveyor.addClass('ad');
    surveyor.addId('ad');
    surveyor.addClass('ad');
    surveyor.addClass('banner');
    // До срабатывания таймера ничего не уходит: пачка набирается.
    expect(state.sent).toEqual([]);
    expect(fire()).toBe(SURVEY_FIRST_DELAY_MS);
    expect(state.sent).toEqual([['.ad', '#ad', '.banner']]);
    await reply({});

    surveyor.addClass('banner');
    surveyor.addId('ad');
    expect(state.timers).toEqual([]);
    surveyor.addClass('new');
    fire();
    expect(state.sent[1]).toEqual(['.new']);
  });

  it('следующая пачка уходит только после ответа на предыдущую', async () => {
    const { state, surveyor, fire, reply } = harness();
    surveyor.addClass('a');
    fire();
    surveyor.addClass('b');
    surveyor.addClass('c');
    // Ответа ещё нет — таймер не заводится.
    expect(state.timers).toEqual([]);
    await reply({});
    fire();
    expect(state.sent).toEqual([['.a'], ['.b', '.c']]);
  });

  it('пустые и слишком длинные имена пропускаются', () => {
    const { state, surveyor, fire } = harness();
    surveyor.addClass('');
    surveyor.addId('');
    surveyor.addClass('x'.repeat(SURVEY_MAX_TOKEN_LENGTH));
    expect(state.timers).toEqual([]);
    surveyor.addClass('x'.repeat(SURVEY_MAX_TOKEN_LENGTH - 1));
    fire();
    expect(state.sent[0]?.[0]).toHaveLength(SURVEY_MAX_TOKEN_LENGTH);
  });

  it('режим совместимости: имена приводятся к нижнему регистру', () => {
    const { state, surveyor, fire } = harness(true);
    surveyor.addClass('AdBox');
    surveyor.addClass('adbox');
    surveyor.addId('TOP');
    fire();
    expect(state.sent).toEqual([['.adbox', '#top']]);
    // Без режима совместимости регистр сохраняется.
    const strict = harness(false);
    strict.surveyor.addClass('AdBox');
    strict.surveyor.addClass('adbox');
    strict.fire();
    expect(strict.state.sent).toEqual([['.AdBox', '.adbox']]);
  });

  it('большая страница отправляется несколькими сообщениями', async () => {
    const { state, surveyor, fire, reply } = harness();
    for (let i = 0; i < SURVEY_MAX_TOKENS + 5; i++) surveyor.addClass(`c${i}`);
    fire();
    expect(state.sent[0]).toHaveLength(SURVEY_MAX_TOKENS);
    await reply({});
    fire();
    expect(state.sent[1]).toEqual(
      Array.from({ length: 5 }, (_, i) => `.c${SURVEY_MAX_TOKENS + i}`),
    );
  });
});

describe('обзор страницы: темп отправок', () => {
  it('сокращает паузу только перед первой отправкой за всё время жизни документа', async () => {
    const { state, surveyor, fire, reply } = harness();
    expect(SURVEY_FIRST_DELAY_MS).toBeLessThan(SURVEY_DELAY_MS);
    for (let i = 0; i < SURVEY_BURST * 3; i++) {
      surveyor.addClass(`c${i}`);
      expect(fire()).toBe(i === 0 ? SURVEY_FIRST_DELAY_MS : SURVEY_DELAY_MS);
      state.now += 150;
      await reply({});
    }
  });

  it('после первых восьми отправок держит ровный темп до перерыва в потоке', async () => {
    const { state, surveyor, fire, reply } = harness();
    const delays: number[] = [];
    while (state.now < 3 * SURVEY_WINDOW_MS) {
      const i = delays.length;
      surveyor.addClass(`c${i}`);
      delays.push(fire());
      surveyor.addId(`id-${i}`);
      await reply({});
    }
    expect(delays[0]).toBe(SURVEY_FIRST_DELAY_MS);
    expect(delays.slice(1, SURVEY_BURST)).toEqual(
      Array<number>(SURVEY_BURST - 1).fill(SURVEY_DELAY_MS),
    );
    expect(new Set(delays.slice(SURVEY_BURST))).toEqual(new Set([SURVEY_SLOW_DELAY_MS]));
    expect(SURVEY_SLOW_DELAY_MS).toBeLessThan(SURVEY_RETRY_DELAY_MS);
    expect(state.sent.length).toBeLessThanOrEqual(SURVEY_BURST + 3 * 8);
    expect(state.sent.at(-1)).toEqual([`#id-${delays.length - 2}`, `.c${delays.length - 1}`]);
    fire();
    expect(state.sent.at(-1)).toEqual([`#id-${delays.length - 1}`]);
    await reply({});

    state.now += SURVEY_SLOW_DELAY_MS + 1;
    surveyor.addClass('later');
    expect(fire()).toBe(SURVEY_DELAY_MS);
  });

  it('ожидание ответа worker не считается перерывом, если имена продолжают поступать', async () => {
    const { state, surveyor, fire, reply } = harness();
    for (let i = 0; i < SURVEY_BURST; i++) {
      surveyor.addClass(`c${i}`);
      fire();
      await reply({});
    }
    surveyor.addId('early');
    expect(fire()).toBe(SURVEY_SLOW_DELAY_MS);
    state.now += SURVEY_WINDOW_MS;
    surveyor.addClass('late');
    await reply({});
    expect(fire()).toBe(SURVEY_SLOW_DELAY_MS);
    expect(state.sent.at(-1)).toEqual(['.late']);
  });
});

describe('обзор страницы: остановка', () => {
  it('ответ stop прекращает обзор', async () => {
    const { state, surveyor, fire, reply } = harness();
    surveyor.addClass('a');
    fire();
    surveyor.addClass('b');
    await reply({ stop: true });
    expect(state.stopped).toBe(1);
    surveyor.addClass('c');
    expect(state.timers).toEqual([]);
    expect(state.sent).toEqual([['.a']]);
  });

  it('расширение перезагружено (отправка не удалась) — обзор прекращается', async () => {
    const { state, surveyor, fire, fail } = harness();
    surveyor.addClass('a');
    fire();
    state.alive = false;
    await fail();
    expect(state.stopped).toBe(1);
    surveyor.addClass('b');
    expect(state.timers).toEqual([]);
  });

  it('service worker остановлен посреди отправки — пачка уходит снова, ничего не теряется', async () => {
    const { state, surveyor, fire, reply, fail } = harness();
    surveyor.addClass('a');
    fire();
    surveyor.addClass('b');
    await fail();
    expect(state.stopped).toBe(0);
    // Повтор — с длинной паузой, прежняя пачка впереди новых имён.
    expect(fire()).toBe(SURVEY_RETRY_DELAY_MS);
    expect(state.sent).toEqual([['.a'], ['.a', '.b']]);
    await reply({});
    surveyor.addClass('c');
    expect(fire()).toBe(SURVEY_DELAY_MS);
  });

  it('несколько неудач подряд — обзор прекращается', async () => {
    const { state, surveyor, fire, fail } = harness();
    surveyor.addClass('a');
    for (let i = 0; i < SURVEY_MAX_FAILURES; i++) {
      expect(state.stopped).toBe(0);
      fire();
      await fail();
    }
    expect(state.stopped).toBe(1);
    expect(state.timers).toEqual([]);
    expect(state.sent).toHaveLength(SURVEY_MAX_FAILURES);
  });

  it('ответа нет вовсе (service worker не ответил) — обзор продолжается', async () => {
    const { state, surveyor, fire, reply } = harness();
    surveyor.addClass('a');
    fire();
    await reply(undefined);
    expect(state.stopped).toBe(0);
    surveyor.addClass('b');
    fire();
    expect(state.sent).toHaveLength(2);
  });
});

describe('обзор страницы: память', () => {
  it('после предела список виденного очищается, обзор продолжается', async () => {
    const { state, surveyor, fire, reply } = harness();
    surveyor.addClass('first');
    for (let i = 1; i < SURVEY_MAX_SEEN; i++) surveyor.addId(`id-${i}`);
    // Предел достигнут: следующий новый токен очищает список, и «first» можно прислать снова.
    surveyor.addClass('overflow');
    surveyor.addClass('first');
    let total = 0;
    for (let guard = 0; guard < 100 && (state.timers.length > 0 || total === 0); guard++) {
      fire();
      total += state.sent.at(-1)?.length ?? 0;
      await reply({});
    }
    expect(total).toBe(SURVEY_MAX_SEEN + 2);
    expect(state.sent.flat().filter((token) => token === '.first')).toHaveLength(2);
    expect(state.stopped).toBe(0);
  });
});
