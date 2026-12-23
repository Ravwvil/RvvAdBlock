// Сборка бандлов скриптлетов: для каждого списка и мира (MAIN / ISOLATED) — самодостаточные IIFE
// с кодом нужных скриптлетов как есть (uBlock Origin — vendor/ubo; чего в нём нет — AdGuard
// Scriptlets, vendor/adguard) и таблицей «хост → вызовы».
// Выбор вызовов в рантайме — src/scriptlets/runner.ts, регистрация — src/background/scriptlets.ts.
//
// Бандлы делятся так, чтобы на страницу попадал только код нужных скриптлетов:
// - «all» — правила без доменов («##+js(…)»), регистрируются на всех сайтах;
// - по одному бандлу на скриптлет (например, main-set-constant) с правилами для конкретных
//   хостов; регистрируются только на этих хостах. Исключения вызова всегда в бандле его
//   скриптлета;
// - «dyn-<скриптлет>» — правила с entity («site.*»), выражением («/…/») и «host>>»: в шаблоны
//   регистрации они не выражаются, такие бандлы внедряет service worker
//   (src/background/scriptlets.ts).
import { build } from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ScriptletReport } from '../../src/converter/report.ts';
import type { ScriptletFilter } from '../../src/converter/scriptlet.ts';
import type { ScriptletTable } from '../../src/scriptlets/runner.ts';
import type { FilterListId } from '../../src/shared/filter-lists.ts';
import { isPatternKey } from '../../src/shared/domain.ts';
import { SUFFIX_LABELS_KEY } from '../../src/shared/scriptlet-keys.ts';
import {
  ALL_HOSTS,
  MAX_SUFFIX_LABELS,
  SCRIPTLET_SCRIPT_PREFIX,
  SCRIPTLETS_DIR,
  SCRIPTLETS_META_PATH,
  suffixHelperFile,
  type ScriptletBundle,
  type ScriptletDynamicBundle,
  type ScriptletsMeta,
  type ScriptletWorld,
} from '../../src/shared/scriptlets.ts';
import { ESBUILD_TARGET, SRC_DIR } from './paths.ts';
import type { ScriptletLibrary } from './ubo-vendor.ts';

const RUNNER_PATH = join(SRC_DIR, 'scriptlets', 'runner.ts').replaceAll('\\', '/');
const WORLDS: readonly ScriptletWorld[] = ['MAIN', 'ISOLATED'];

/** Код, выполняющий строки, в бандле недопустим (проверка сборки). */
export const DYNAMIC_CODE_RE = /\beval\s*\(|\bnew\s+Function\b|(?<![.\w$])Function\s*\(/;

/**
 * Место таблицы в собранном коде. Проверка ищет eval только в коде: аргументы из списков — данные
 * и могут содержать такой текст («abort-current-inline-script, atob, eval(…»).
 */
const TABLE_PLACEHOLDER = '__RVV_SCRIPTLET_TABLE__';

export interface ScriptletListInput {
  readonly id: FilterListId;
  readonly filters: readonly ScriptletFilter[];
}

export interface ScriptletBuildOutput {
  readonly meta: ScriptletsMeta;
  readonly stats: ReadonlyMap<FilterListId, ScriptletReport>;
}

interface Call {
  readonly name: string;
  readonly args: readonly string[];
}

/** Таблица одного списка в одном мире до разбиения на бандлы. */
class WorldTable {
  readonly calls: Call[] = [];
  private readonly index = new Map<string, number>();
  readonly hosts = new Map<string, Set<number>>();
  readonly generic = new Set<number>();
  /** Вызовы, отключённые общим исключением без доменов. */
  readonly disabled = new Set<number>();

  call(name: string, args: readonly string[]): number {
    const key = JSON.stringify([name, ...args]);
    let i = this.index.get(key);
    if (i === undefined) {
      i = this.calls.length;
      this.calls.push({ name, args });
      this.index.set(key, i);
    }
    return i;
  }

  find(name: string, args: readonly string[]): number | undefined {
    return this.index.get(JSON.stringify([name, ...args]));
  }

  ref(key: string, ref: number): void {
    let set = this.hosts.get(key);
    if (!set) this.hosts.set(key, (set = new Set()));
    set.add(ref);
  }
}

const isDynamicKey = (key: string): boolean =>
  isPatternKey(key) || key.endsWith('>>') || key.endsWith('.*');

/** Часть таблицы для одного бандла: вызовы перенумерованы, лишние ссылки убраны. */
interface BundlePart {
  readonly suffix: string;
  /** Скриптлет части («set-constant»); у части общих правил — null. */
  readonly scriptlet: string | null;
  readonly hosts: readonly string[];
  readonly entries: Map<string, number[]>;
  readonly generic: number[];
  readonly off: string[];
}

function tableFor(
  part: BundlePart,
  source: WorldTable,
): { table: ScriptletTable; names: string[] } | null {
  const used = new Set<number>(part.generic);
  for (const refs of part.entries.values()) for (const ref of refs) if (ref >= 0) used.add(ref);
  if (used.size === 0) return null;
  const order = [...used].sort((a, b) => a - b);
  const renumber = new Map(order.map((old, i) => [old, i]));
  const names = [...new Set(order.map((i) => source.calls[i]?.name ?? ''))].sort();
  const fnIndex = new Map(names.map((n, i) => [n, i]));
  const args: string[] = [];
  const argIndex = new Map<string, number>();
  const calls = order.map((old) => {
    const call = source.calls[old] ?? { name: '', args: [] };
    return [
      fnIndex.get(call.name) ?? 0,
      ...call.args.map((arg) => {
        let i = argIndex.get(arg);
        if (i === undefined) {
          i = args.length;
          args.push(arg);
          argIndex.set(arg, i);
        }
        return i;
      }),
    ];
  });
  const mapRef = (ref: number): number | null => {
    const target = renumber.get(ref >= 0 ? ref : ~ref);
    if (target === undefined) return null;
    return ref >= 0 ? target : ~target;
  };
  const hosts: [string, number[]][] = [];
  const patterns: [string, number[]][] = [];
  for (const [key, refs] of [...part.entries].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const mapped = refs.map(mapRef).filter((r): r is number => r !== null);
    if (mapped.length === 0) continue;
    (isPatternKey(key) ? patterns : hosts).push([key, [...new Set(mapped)].sort((a, b) => a - b)]);
  }
  return {
    table: {
      args,
      calls,
      hosts,
      ...(patterns.length > 0 ? { patterns } : {}),
      generic: part.generic.map((r) => renumber.get(r) ?? -1).filter((r) => r >= 0),
      off: [...part.off].sort(),
    },
    names,
  };
}

/** «set-constant.js» → «set-constant» (часть имени файла и id регистрации). */
const bundleSuffix = (name: string): string => name.replace(/\.js$/, '').replace(/[^\w.-]/g, '_');

/** Делит таблицу мира на бандлы «all», по бандлу на скриптлет и «dyn-<скриптлет>». */
function splitTable(source: WorldTable, offKeys: ReadonlySet<string>): BundlePart[] {
  const generic = [...source.generic].filter((i) => !source.disabled.has(i));
  const genericSet = new Set(generic);
  const isLive = (ref: number): boolean => !source.disabled.has(ref >= 0 ? ref : ~ref);
  const off = [...offKeys];

  const all: BundlePart = {
    suffix: 'all',
    scriptlet: null,
    hosts: [ALL_HOSTS],
    entries: new Map(),
    generic,
    off,
  };
  const byScriptlet = new Map<string, BundlePart>();
  const partFor = (ref: number, dynamic = false): BundlePart => {
    const name = source.calls[ref >= 0 ? ref : ~ref]?.name ?? '';
    const scriptlet = bundleSuffix(name);
    const suffix = `${dynamic ? 'dyn-' : ''}${scriptlet}`;
    let part = byScriptlet.get(suffix);
    if (!part) {
      part = { suffix, scriptlet, hosts: [], entries: new Map(), generic: [], off };
      byScriptlet.set(suffix, part);
    }
    return part;
  };
  const push = (part: BundlePart, key: string, ref: number): void => {
    const list = part.entries.get(key) ?? [];
    list.push(ref);
    part.entries.set(key, list);
  };

  for (const [key, refs] of source.hosts) {
    for (const ref of refs) {
      if (!isLive(ref)) continue;
      const target = ref >= 0 ? ref : ~ref;
      if (genericSet.has(target)) {
        // Общее правило уже действует везде: на хостах нужны только его исключения.
        if (ref < 0) push(all, key, ref);
        continue;
      }
      if (isDynamicKey(key)) {
        push(partFor(ref, true), key, ref);
        // Исключение с ключом entity, «/re/» или «host>>» нужно и статическому бандлу того же
        // скриптлета: вызов у него может быть только с обычными хостами, и тогда dyn-часть
        // пуста и отбрасывается — без этого исключение потерялось бы.
        if (ref < 0) push(partFor(ref), key, ref);
      } else {
        push(partFor(ref), key, ref);
        // Исключения (~host) для правил entity и «host>>» тоже нужны бандлу dyn.
        if (ref < 0) push(partFor(ref, true), key, ref);
      }
    }
  }
  const parts = [...byScriptlet.values()].sort((a, b) => (a.suffix < b.suffix ? -1 : 1));
  for (const part of parts) {
    const hosts = [...part.entries]
      .filter(([, refs]) => refs.some((ref) => ref >= 0))
      .map(([key]) => key);
    (part.hosts as string[]).push(...hosts.sort());
  }
  return [all, ...parts];
}

/** Код зависит только от упорядоченных имён функций. Данные каждого списка вставляем позже. */
async function bundleTemplate(
  names: readonly string[],
  library: ScriptletLibrary,
  header: string,
): Promise<string[]> {
  const functions = names.map((name) => library.functionName(name));
  const entry = [
    `import { runScriptlets } from ${JSON.stringify(RUNNER_PATH)};`,
    // Скриптлеты uBO обмениваются данными через scriptletGlobals (как в uBO Lite — пустой объект).
    'const scriptletGlobals = {};',
    library.source(names),
    // Таблица — строкой JSON: JSON.parse быстрее разбора такого же литерала JS, а на
    // document_start он ещё родной (скриптлеты вроде json-prune перехватывают его позже).
    `runScriptlets([${functions.join(', ')}], JSON.parse(${TABLE_PLACEHOLDER}));`,
  ].join('\n\n');
  const result = await build({
    stdin: {
      contents: entry,
      loader: 'js',
      resolveDir: SRC_DIR,
      sourcefile: 'scriptlets-entry.js',
    },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ESBUILD_TARGET,
    // Без tsconfig проекта: с его verbatimModuleSyntax импорты одних типов в исходниках AdGuard
    // остались бы импортами модулей, которых в vendor нет.
    tsconfigRaw: {},
    charset: 'utf8',
    minify: false,
    write: false,
    logLevel: 'error',
    legalComments: 'inline',
  });
  const code = result.outputFiles[0]?.text ?? '';
  if (DYNAMIC_CODE_RE.test(code)) {
    throw new Error(`В бандле скриптлетов найден код, выполняющий строки: ${header}`);
  }
  const parts = code.split(TABLE_PLACEHOLDER);
  if (parts.length !== 2) throw new Error(`Нет места для таблицы в бандле: ${header}`);
  return parts;
}

/**
 * Скрипты-помощники бандла правил entity («<бандл>.pslN.js»): сообщают ему, сколько меток хоста
 * занимает публичный суффикс (см. SUFFIX_LABELS_KEY в src/shared/scriptlet-keys.ts). Service
 * worker ставит нужный помощник прямо перед бандлом; бандл читает число и удаляет свойство.
 * Файлы у каждого бандла свои: один и тот же файл content script Chrome выполняет во фрейме
 * только один раз, и общий помощник достался бы лишь первому бандлу.
 */
function writeSuffixHelpers(outDir: string, bundleFile: string): number {
  let bytes = 0;
  for (let labels = 1; labels <= MAX_SUFFIX_LABELS; labels++) {
    const file = suffixHelperFile(bundleFile, labels);
    if (file === null) continue;
    const text =
      `// Длина публичного суффикса хоста для бандла ${bundleFile}: ${labels}. Сгенерировано ` +
      'scripts/lib/scriptlet-bundles.ts.\n' +
      `Object.defineProperty(globalThis, ${JSON.stringify(SUFFIX_LABELS_KEY)}, ` +
      `{ value: ${labels}, configurable: true, writable: true });\n`;
    writeFileSync(join(outDir, file), text);
    bytes += Buffer.byteLength(text);
  }
  return bytes;
}

/**
 * Собирает бандлы всех списков в outDir/scriptlets/ и meta.json. Исключения (#@#+js) действуют
 * между списками, как в uBO.
 */
export async function writeScriptletBundles(
  outDir: string,
  lists: readonly ScriptletListInput[],
  library: ScriptletLibrary,
  options: { readonly excludedHosts: readonly string[] },
): Promise<ScriptletBuildOutput> {
  const exceptions = lists.flatMap((l) => l.filters.filter((f) => f.exception));
  const offKeys = new Set(exceptions.filter((e) => e.scriptlet === null).flatMap((e) => e.include));

  const bundles: ScriptletBundle[] = [];
  const dynamic: ScriptletDynamicBundle[] = [];
  const stats = new Map<FilterListId, ScriptletReport>();
  // Кэш живёт только в пределах одной сборки с одной версией библиотеки.
  const templates = new Map<string, string[]>();

  for (const list of lists) {
    const listStats: ScriptletReport = {
      calls: 0,
      hosts: 0,
      bundles: { all: 0, hosts: 0, dynamic: 0 },
      bytes: 0,
    };
    const tables = new Map(WORLDS.map((w) => [w, new WorldTable()]));
    for (const filter of list.filters) {
      if (filter.exception || !filter.scriptlet) continue;
      const table = tables.get(filter.scriptlet.world);
      if (!table) continue;
      const i = table.call(filter.scriptlet.name, filter.args);
      if (filter.include.length === 0 || filter.include.includes(ALL_HOSTS)) table.generic.add(i);
      for (const key of filter.include) if (key !== ALL_HOSTS) table.ref(key, i);
      for (const key of filter.exclude) table.ref(key, ~i);
    }
    // Исключения из всех списков — к вызовам этого списка с тем же скриптлетом и аргументами.
    for (const e of exceptions) {
      if (!e.scriptlet) continue;
      const table = tables.get(e.scriptlet.world);
      const i = table?.find(e.scriptlet.name, e.args);
      if (!table || i === undefined) continue;
      if (e.include.length === 0) table.disabled.add(i);
      for (const key of e.include) table.ref(key, ~i);
    }

    for (const world of WORLDS) {
      const source = tables.get(world);
      if (!source || source.calls.length === 0) continue;
      listStats.calls += source.calls.length;
      listStats.hosts += source.hosts.size;
      for (const part of splitTable(source, offKeys)) {
        const built = tableFor(part, source);
        if (!built) continue;
        const name = `${world.toLowerCase()}-${part.suffix}`;
        const file = `${SCRIPTLETS_DIR}/${list.id}/${name}.js`;
        const header =
          `Скриптлеты списка ${list.id} (${world}, ${part.suffix}). Сгенерировано ` +
          `scripts/lib/scriptlet-bundles.ts. Код скриптлетов — ${library.credit(built.names)}.`;
        const key = JSON.stringify(built.names);
        let template = templates.get(key);
        if (!template) {
          template = await bundleTemplate(built.names, library, header);
          templates.set(key, template);
        }
        // Аргументы остаются JSON-данными. Комментарий с лицензией свой у каждого файла.
        const literal = JSON.stringify(JSON.stringify(built.table));
        const text = `// ${header}\n${template.join(literal)}`;
        const target = join(outDir, file);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, text);
        listStats.bytes += Buffer.byteLength(text);
        const id = `${SCRIPTLET_SCRIPT_PREFIX}${list.id}-${name}`;
        const { scriptlet } = part;
        if (scriptlet !== null && part.suffix.startsWith('dyn-')) {
          // Ключи, на которых бандл что-то выполняет (исключения внедрения не требуют).
          const keys = [...built.table.hosts, ...(built.table.patterns ?? [])]
            .filter(([key, refs]) => isDynamicKey(key) && refs.some((ref) => ref >= 0))
            .map(([key]) => key);
          dynamic.push({ id, list: list.id, world, file, keys, scriptlet });
          listStats.bundles.dynamic++;
          listStats.bytes += writeSuffixHelpers(outDir, file);
        } else {
          bundles.push({
            id,
            list: list.id,
            world,
            file,
            hosts: part.hosts,
            ...(scriptlet === null ? {} : { scriptlet }),
          });
          listStats.bundles[part.suffix === 'all' ? 'all' : 'hosts']++;
        }
      }
    }
    stats.set(list.id, listStats);
  }

  const meta: ScriptletsMeta = {
    bundles,
    dynamic,
    excludedHosts: [...options.excludedHosts].sort(),
  };
  mkdirSync(join(outDir, SCRIPTLETS_DIR), { recursive: true });
  writeFileSync(join(outDir, SCRIPTLETS_META_PATH), JSON.stringify(meta));
  return { meta, stats };
}
