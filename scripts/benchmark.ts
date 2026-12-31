// Микротесты регистраций и подбора стилей по данным сборки. Только локальные файлы.
// Время загрузки страницы и вызовов API браузера сюда не входит.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_ALLOWLIST_ENTRIES } from '../src/shared/allowlist.ts';
import {
  chainIntersects,
  cosmeticHash,
  COSMETIC_META_PATH,
  lookupKeys,
  mayHaveDomain,
  shardPath,
  type CosmeticMeta,
  type Shard,
} from '../src/shared/cosmetic-format.ts';
import { isPatternKey } from '../src/shared/domain.ts';
import { prepareSuffixList, PSL_PATH, type SuffixListFile } from '../src/shared/psl.ts';
import {
  SCRIPTLETS_META_PATH,
  scriptletRegistrations,
  type ScriptletsMeta,
} from '../src/shared/scriptlets.ts';
import { defaultSettings, enabledLists, type Settings } from '../src/shared/settings.ts';
import { ROOT } from './lib/paths.ts';
import { sha256 } from './lib/vendor.ts';

const read = (file: string): unknown => JSON.parse(readFileSync(join(ROOT, 'dist', file), 'utf8'));
const meta = read(SCRIPTLETS_META_PATH) as ScriptletsMeta;
const suffixes = prepareSuffixList(read(PSL_PATH) as SuffixListFile);
const sample = [
  'vk.com',
  'youtube.com',
  'aniliberty.top',
  'music.yandex.ru',
  'animego.me',
  'ok.ru',
];
const large = Array.from(
  { length: MAX_ALLOWLIST_ENTRIES },
  (_, i) => sample[i] ?? `site-${i}.example`,
);

function measure(settings: Settings) {
  const run = () => scriptletRegistrations(meta, settings, [], suffixes);
  const registrations = run();
  const times = Array.from({ length: 7 }, () => {
    const start = performance.now();
    run();
    return performance.now() - start;
  }).sort((a, b) => a - b);
  return {
    режим: settings.mode,
    сайтов: settings.mode === 'selected' ? settings.sites.length : settings.allowlist.length,
    регистраций: registrations.length,
    'медиана, мс': times[3]?.toFixed(2),
    'SHA-256 результата': sha256(Buffer.from(JSON.stringify(registrations))).slice(0, 16),
  };
}

const defaults = defaultSettings();
console.table([
  measure({ ...defaults, sites: sample }),
  measure({ ...defaults, mode: 'all' }),
  measure({ ...defaults, sites: large }),
  measure({ ...defaults, mode: 'all', allowlist: large }),
]);

// Считаем уникальные файлы JSON, нужные для доменных правил при пустом кэше.
// В обоих случаях учитываем метаданные и PSL. Сайты не открываем.
function measureCosmetics() {
  const data = read(COSMETIC_META_PATH) as CosmeticMeta;
  const lists = enabledLists(defaults);
  const excluded = new Set(data.elemhide);
  const hosts = new Set(['www.example.test', ...sample]);
  // По одному ключу из каждой сотни в стабильном порядке сборки.
  for (const id of lists) {
    for (let i = 0; i < data.shardCount; i++) {
      const keys = Object.keys(read(shardPath(id, i)) as Shard);
      keys.forEach((key, j) => {
        if (j % 100 === 0 && !isPatternKey(key)) hosts.add(key.replace(/\.\*$/, '.com'));
      });
    }
  }
  const sizes = new Map<string, number>();
  const size = (file: string): number => {
    const bytes = sizes.get(file) ?? statSync(join(ROOT, 'dist', file)).size;
    sizes.set(file, bytes);
    return bytes;
  };
  const rows = [...hosts].map((host) => {
    const all = new Set([COSMETIC_META_PATH, PSL_PATH]);
    const indexed = new Set(all);
    if (!chainIntersects(host, excluded, suffixes)) {
      for (const key of lookupKeys(host, suffixes, data.patterns)) {
        const hash = cosmeticHash(key);
        for (const id of lists) {
          const path = shardPath(id, hash % data.shardCount);
          all.add(path);
          if (mayHaveDomain(data.lists[id].domainIndex, hash)) indexed.add(path);
        }
      }
    }
    return {
      full: all.size,
      indexed: indexed.size,
      bytes: [...indexed].reduce((n, file) => n + size(file), 0),
    };
  });
  const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  return {
    хостов: rows.length,
    'файлов без индекса, медиана': median(rows.map((r) => r.full)),
    'файлов с индексом, медиана': median(rows.map((r) => r.indexed)),
    'байтов с индексом, медиана': median(rows.map((r) => r.bytes)),
  };
}
console.table([measureCosmetics()]);

// Прогретый worker. Подменяем только источники данных в этом процессе Node:
// загрузчик читает dist/ вместо chrome-extension://, подписка на настройки не нужна.
async function measurePlans() {
  Object.assign(globalThis, {
    chrome: {
      runtime: { getURL: (file: string) => file },
      storage: { onChanged: { addListener() {} } },
    },
    fetch: (file: string) => Promise.resolve({ ok: true, json: () => read(file) }),
  });
  const { planCosmetics } = await import('../src/background/cosmetic.ts');
  const lists = enabledLists(defaults);
  const plain = Array.from({ length: 100 }, (_, i) => `local-${i}.example.test`);
  const mixed = plain.flatMap((host, i) => [host, sample[i % sample.length]!]);
  const rows = [];
  for (const [name, hosts] of [
    ['без доменных записей', plain],
    ['контрольные хосты', sample],
    ['смешанные 50/50', mixed],
  ] as const) {
    const calls = 1200;
    const times = [];
    // Хешируем полные планы вне измерения, включая исключения и процедурные фильтры.
    const plans = [];
    for (const host of hosts) plans.push(await planCosmetics(host, host, lists));
    for (let round = 0; round < 11; round++) {
      const start = performance.now();
      for (let i = 0; i < calls; i++) {
        const host = hosts[i % hosts.length]!;
        await planCosmetics(host, host, lists);
      }
      if (round >= 2) times.push(performance.now() - start);
    }
    rows.push({
      сценарий: name,
      вызовов: calls,
      'медиана, мс': times.sort((a, b) => a - b)[4]?.toFixed(2),
      'SHA-256 результата': sha256(Buffer.from(JSON.stringify(plans))).slice(0, 16),
    });
  }
  return rows;
}
console.table(await measurePlans());
