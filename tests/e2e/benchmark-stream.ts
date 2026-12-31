import type { SurveyRequest, SurveyResponse } from '../../src/shared/messages.ts';
import { expect, test, type ExtensionHandle } from './helpers/extension.ts';

const runs = Number(process.env.RVV_BENCH_RUNS ?? 20);
const host = process.env.RVV_BENCH_PATHS === '1' ? 'paths.localhost' : 'site.localhost';
if (!Number.isSafeInteger(runs) || runs < 1) {
  throw new Error('RVV_BENCH_RUNS должно быть положительным целым числом');
}

// Каждый селектор встречается впервые. Неравные интервалы уменьшают зависимость
// результата от совпадения периода вставок с паузой между отправками.
const probes: [number, string][] = [
  [15, '.late-ad'],
  [41, '.shared-ad'],
  [63, '#late-id'],
  [90, '.late-nested-ad'],
  [109, '.clobber-ad'],
  [138, '.clobber-child-ad'],
  [159, '.base-only-ad'],
  [192, '.ru-test-ad'],
];

async function observe(extension: ExtensionHandle, tabId: number, countReads = false, run = 0) {
  // Сдвигаем вставки на −5…+4 кадра одинаково для двух режимов worker.
  // Последняя остаётся в кадре 192, чтобы дождаться отправки всей серии.
  const shift = ((run * 3 + 5) % 10) - 5;
  const schedule = probes.map(([frame, selector], i): [number, string] => [
    i === probes.length - 1 ? frame : frame + shift,
    selector,
  ]);
  return extension.evaluate(
    async ({ tabId, probes, countReads }) => {
      // В том же изолированном мире, где выполняется content script. Ни код
      // расширения, ни ответы worker в тестовой сборке менять не приходится.
      const [frame] = await chrome.scripting.executeScript({
        target: { tabId },
        args: [probes, countReads],
        func: async (probes: [number, string][], countReads: boolean) => {
          const sent: number[] = [];
          let tokens = 0;
          let bytes = 0;
          let waiting = 0;
          let errors = 0;
          let roundTripMs = 0;
          let reads = 0;
          // eslint-disable-next-line @typescript-eslint/unbound-method -- ниже задаём this через Reflect.apply
          const getAttribute = Element.prototype.getAttribute;
          if (countReads) {
            // startSurvey уже сохранил ссылку на метод при старте документа.
            // Считаем вызовы именно через getAttribute.call и только в отдельной серии.
            Object.defineProperty(getAttribute, 'call', {
              configurable: true,
              value(element: Element, name: string) {
                if (name === 'class' || name === 'id') reads++;
                return Reflect.apply(getAttribute, element, [name]);
              },
            });
          }
          const runtime = chrome.runtime;
          const send = runtime.sendMessage.bind(runtime);
          runtime.sendMessage = new Proxy(send, {
            apply(target, _self, args: [SurveyRequest]) {
              const start = performance.now();
              const reply = target<SurveyRequest, SurveyResponse>(...args);
              const [request] = args;
              if (request.type === 'cosmetic:survey') {
                sent.push(start);
                tokens += request.tokens.length;
                bytes += new TextEncoder().encode(JSON.stringify(request)).length;
                waiting++;
                // Включает доставку и ожидание асинхронных API, это не время CPU.
                const done = () => {
                  roundTripMs += performance.now() - start;
                  waiting--;
                };
                void reply.then(done, () => {
                  errors++;
                  done();
                });
              }
              return reply;
            },
          });

          try {
            const content = document.querySelector<HTMLElement>('#content')!;
            const cards: HTMLElement[] = [];
            const ads: { node: HTMLElement; start: number; delay: number | null }[] = [];
            const last = probes.at(-1)![0];
            const nextFrame = () =>
              new Promise<number>((resolve) => requestAnimationFrame(resolve));
            const start = performance.now();
            let controlsVisible = true;
            for (let i = 1; ; i++) {
              await nextFrame();
              if (i <= last) {
                content.className = 'loading';
                content.className = 'feed-' + i;
                content.id = 'step-' + i;
                const card = document.createElement('article');
                card.id = 'card-' + i;
                card.className = 'item item-' + i;
                card.textContent = 'Карточка ' + i;
                cards.push(card);
                document.body.append(card);

                const probe = probes[ads.length];
                if (probe && i === probe[0]) {
                  const node = document.createElement('div');
                  const selector = probe[1];
                  node.textContent = selector;
                  if (selector.startsWith('#')) node.id = selector.slice(1);
                  else node.className = selector.slice(1);
                  ads.push({ node, start: performance.now(), delay: null });
                  card.append(node);
                }
              }

              controlsVisible &&= content.checkVisibility() && cards.at(-1)!.checkVisibility();
              for (const ad of ads) {
                if (ad.delay !== null) continue;
                const elapsed = performance.now() - ad.start;
                if (elapsed <= 2000 && getComputedStyle(ad.node).display === 'none') {
                  ad.delay = elapsed;
                }
              }
              if (i < last) continue;
              if (waiting === 0 && ads.every((ad) => ad.delay !== null)) break;
              if (performance.now() - ads.at(-1)!.start >= 2000) break;
            }
            return {
              delays: ads.map((ad) => ad.delay),
              visible: ads.filter((ad) => ad.node.checkVisibility()).length,
              controlsVisible: controlsVisible && cards.every((card) => card.checkVisibility()),
              duration: ads.at(-1)!.start - start,
              reads,
              sent,
              tokens,
              bytes,
              roundTripMs,
              errors,
              waiting,
            };
          } finally {
            runtime.sendMessage = send;
            if (countReads) Reflect.deleteProperty(getAttribute, 'call');
          }
        },
      });
      if (!frame?.result) throw new Error('Нет результата наблюдения за DOM');
      return frame.result;
    },
    { tabId, probes: schedule, countReads },
  );
}

type Sample = Awaited<ReturnType<typeof observe>>;

function summarize(worker: string, samples: Sample[]) {
  const times = samples
    .flatMap((s) => s.delays)
    .filter((t) => t !== null)
    .sort((a, b) => a - b);
  const mean = (read: (sample: Sample) => number) =>
    (samples.reduce((sum, s) => sum + read(s), 0) / samples.length).toFixed(2);
  const n = times.length;
  const median = n === 0 ? null : (times[Math.floor((n - 1) / 2)]! + times[Math.floor(n / 2)]!) / 2;
  const peak = samples.map(({ sent }) =>
    Math.max(0, ...sent.map((t) => sent.filter((s) => s >= t && s < t + 1000).length)),
  );
  return {
    worker,
    серий: samples.length,
    'поток, мс': mean((s) => s.duration),
    'медиана, мс': median?.toFixed(2) ?? '—',
    'p95, мс': times[Math.ceil(n * 0.95) - 1]?.toFixed(2) ?? '—',
    пропусков: samples.length * probes.length - n,
    сообщений: mean((s) => s.sent.length),
    'макс. за 1 с': Math.max(...peak),
    токенов: mean((s) => s.tokens),
    'JSON, байт': mean((s) => s.bytes),
    'сумма ожиданий, мс': mean((s) => s.roundTripMs),
  };
}

test('Длинная серия изменений DOM', async ({ fresh, server }) => {
  test.setTimeout(30_000 + runs * 20_000);
  const page = await fresh.context.newPage();
  await page.goto(server.origin(host) + '/benchmark.html?static');
  const tabId = await fresh.tabIdOf(page);
  const control = await observe(fresh, tabId);
  expect(control.controlsVisible).toBe(true);
  expect(control.visible).toBe(probes.length);
  expect(control.delays.every((t) => t === null)).toBe(true);
  expect(control.sent).toEqual([]);

  expect(await fresh.rpc({ type: 'setMode', mode: 'all' })).toMatchObject({ ok: true });
  const cold: Sample[] = [];
  const warm: Sample[] = [];
  for (let i = 0; i < runs; i++) {
    for (const samples of [cold, warm]) {
      await page.reload();
      // Дожидаемся первой пачки документа. Холодный запуск относится
      // к потоку изменений, а не к предшествующей ему загрузке страницы.
      await expect(page.locator('#generic')).toHaveCSS('display', 'none');
      if (samples === cold) await fresh.stopServiceWorker();
      expect(await fresh.serviceWorkerRunning()).toBe(samples === warm);
      samples.push(await observe(fresh, tabId, false, i));
      expect(await fresh.serviceWorkerRunning()).toBe(true);
    }
  }

  console.log(
    host,
    await page.evaluate(() => navigator.userAgent),
    'Средние за серию и задержки по всем вставкам',
  );
  console.table([summarize('холодный', cold), summarize('прогретый', warm)]);
  await page.reload();
  await expect(page.locator('#generic')).toHaveCSS('display', 'none');
  const counted = await observe(fresh, tabId, true);
  console.log('Чтений class и id за отдельную серию:', counted.reads);
  expect(counted.reads).toBeGreaterThan(0);
  for (const sample of [...cold, ...warm, counted]) {
    expect(sample.controlsVisible).toBe(true);
    expect(sample.visible).toBe(0);
    expect(sample.delays).not.toContain(null);
    expect(sample.sent.length).toBeGreaterThan(0);
    expect(sample.errors + sample.waiting).toBe(0);
  }
});
