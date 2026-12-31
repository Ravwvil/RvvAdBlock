import { expect, test } from './helpers/extension.ts';

const runs = Number(process.env.RVV_BENCH_RUNS ?? 20);
const host = process.env.RVV_BENCH_PATHS === '1' ? 'paths.localhost' : 'site.localhost';
if (!Number.isSafeInteger(runs) || runs < 1) {
  throw new Error('RVV_BENCH_RUNS должно быть положительным целым числом');
}

const scenarios = ['Статический DOM', 'Вставка после загрузки', 'Поток изменений классов'] as const;
type Scenario = (typeof scenarios)[number];
type Sample = { generic: number | null; specific: number | null };
type BenchmarkWindow = typeof window & { benchmarkResult: Promise<Sample> };

// Этот код запускается в самом документе до разбора разметки. Опрос Playwright
// мог бы пропустить первый кадр или добавить к замеру задержку между процессами.
function observe(scenario: Scenario): void {
  (window as BenchmarkWindow).benchmarkResult = new Promise((resolve) => {
    const sample: Sample = { generic: null, specific: null };
    let changes = 0;
    const frame = () => {
      if (scenario === 'Поток изменений классов' && document.readyState === 'complete') {
        document.querySelector('#content')!.className = 'card-' + ++changes;
      }

      let start = performance.getEntriesByName('added', 'mark')[0];
      if (!start) {
        // Один и тот же поток до вставки и во время скрытия. 32 кадра при 60 Гц
        // дают обзору время отправить несколько пачек новых классов.
        if (
          (scenario === 'Вставка после загрузки' && document.readyState === 'complete') ||
          changes === 32
        ) {
          const blocks = document.querySelector('template')!.content;
          start = performance.mark('added');
          document.body.append(blocks);
          // Если доменный CSS уже вставлен, блок скрыт в этом же кадре.
        } else {
          requestAnimationFrame(frame);
          return;
        }
      }

      const elapsed = performance.now() - start.startTime;
      for (const id of ['generic', 'specific'] as const) {
        const node = document.getElementById(id);
        if (node && sample[id] === null && getComputedStyle(node).display === 'none') {
          sample[id] = elapsed;
        }
      }
      // Окно наблюдения ограничено и для страницы без защиты. Пропуски считаем
      // отдельно, не подставляя вместо них длительность окна в статистику.
      if ((sample.generic !== null && sample.specific !== null) || elapsed >= 2000) {
        resolve(sample);
      } else {
        requestAnimationFrame(frame);
      }
    };
    requestAnimationFrame(frame);
  });
}

function summarize(worker: string, samples: Sample[]) {
  return (['generic', 'specific'] as const).map((id) => {
    const times = samples
      .map((s) => s[id])
      .filter((t) => t !== null)
      .sort((a, b) => a - b);
    const n = times.length;
    const median =
      n === 0 ? null : (times[Math.floor((n - 1) / 2)]! + times[Math.floor(n / 2)]!) / 2;
    return {
      worker,
      селектор: id === 'generic' ? 'общий' : 'доменный',
      повторов: samples.length,
      'медиана, мс': median?.toFixed(2) ?? '—',
      'p95, мс': times[Math.ceil(n * 0.95) - 1]?.toFixed(2) ?? '—',
      'осталось видимыми': samples.length - n,
    };
  });
}

for (const scenario of scenarios) {
  test(scenario, async ({ fresh, server }) => {
    test.setTimeout(30_000 + runs * 10_000);
    const page = await fresh.context.newPage();
    await page.addInitScript(observe, scenario);
    const read = async () => {
      const sample = await page.evaluate(() => (window as BenchmarkWindow).benchmarkResult);
      await expect(page.locator('#content')).toBeVisible();
      return sample;
    };

    // С теми же правилами и адресом в пустом selected оба блока должны остаться.
    const path = scenario === 'Статический DOM' ? '/benchmark.html?static' : '/benchmark.html';
    await page.goto(server.origin(host) + path);
    expect(await read()).toEqual({ generic: null, specific: null });
    await expect(page.locator('#generic')).toBeVisible();
    await expect(page.locator('#specific')).toBeVisible();

    expect(await fresh.rpc({ type: 'setMode', mode: 'all' })).toMatchObject({ ok: true });
    const cold: Sample[] = [];
    const warm: Sample[] = [];
    for (let i = 0; i < runs; i++) {
      await fresh.stopServiceWorker();
      expect(await fresh.serviceWorkerRunning()).toBe(false);
      await page.reload();
      cold.push(await read());
      expect(await fresh.serviceWorkerRunning()).toBe(true);
      await page.reload();
      warm.push(await read());
    }

    console.log(scenario, host, await page.evaluate(() => navigator.userAgent));
    const rows = [...summarize('холодный', cold), ...summarize('прогретый', warm)];
    console.table(rows);
    for (const row of rows) expect(row['осталось видимыми']).toBe(0);
  });
}
