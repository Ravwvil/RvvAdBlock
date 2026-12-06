import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileList } from '../../src/converter/compile.ts';
import type { ScriptletTable } from '../../src/scriptlets/runner.ts';
import { writeScriptletBundles } from '../../scripts/lib/scriptlet-bundles.ts';
import { withAdguardScriptlets } from '../../scripts/lib/adguard-vendor.ts';
import { loadScriptletLibrary, type ScriptletLibrary } from '../../scripts/lib/ubo-vendor.ts';

let library: ScriptletLibrary;
let dir: string;

beforeAll(async () => {
  library = withAdguardScriptlets(await loadScriptletLibrary());
  dir = mkdtempSync(join(tmpdir(), 'rvv-sl-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const filters = (text: string) =>
  compileList(text, { scriptlets: { catalog: library.catalog, trusted: true } }).scriptlets;

/**
 * Таблица вызовов из готового бандла: строковый литерал в runScriptlets(…, JSON.parse('…')).
 * Кавычки литерала выбирает esbuild, поэтому значение литерала вычисляет node:vm.
 */
function tableOf(file: string): ScriptletTable {
  const text = readFileSync(join(dir, file), 'utf8');
  const literal =
    /runScriptlets\(\[[^\]]*\], JSON\.parse\(('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")\)\)/.exec(
      text,
    )?.[1];
  if (!literal) throw new Error(`Не найдена таблица в ${file}`);
  return JSON.parse(String(runInNewContext(literal))) as ScriptletTable;
}

describe('writeScriptletBundles', () => {
  it('бандл на скриптлет, общий «all», entity в «dyn-»; исключения между списками', async () => {
    const { meta, stats } = await writeScriptletBundles(
      dir,
      [
        {
          id: 'ublock',
          filters: filters(
            [
              'a.com,b.com##+js(set, x, 1)',
              'a.com##+js(aopr, y)',
              '##+js(nowoif)',
              'site.*##+js(set, z, 2)',
              'a.com##+js(rc, ad, .b)',
            ].join('\n'),
          ),
        },
        // Исключение из другого списка действует на вызов из ublock.
        { id: 'adguardru', filters: filters('sub.b.com#@#+js(set, x, 1)\nbank.com#@#+js()') },
      ],
      library,
      { excludedHosts: ['youtube.com'] },
    );

    expect(meta.excludedHosts).toEqual(['youtube.com']);
    // Последнее поле — скриптлет бандла; у бандла общих правил его нет.
    expect(meta.bundles.map((b) => [b.id, b.world, b.hosts, b.scriptlet])).toEqual([
      ['rvv-sl-ublock-main-all', 'MAIN', ['*'], undefined],
      ['rvv-sl-ublock-main-abort-on-property-read', 'MAIN', ['a.com'], 'abort-on-property-read'],
      ['rvv-sl-ublock-main-set-constant', 'MAIN', ['a.com', 'b.com'], 'set-constant'],
      ['rvv-sl-ublock-isolated-remove-class', 'ISOLATED', ['a.com'], 'remove-class'],
    ]);
    expect(stats.get('ublock')?.bundles).toEqual({ all: 1, hosts: 3, dynamic: 1 });
    // Правило с entity — в отдельном бандле, который внедряет service worker.
    expect(meta.dynamic).toEqual([
      {
        id: 'rvv-sl-ublock-main-dyn-set-constant',
        list: 'ublock',
        world: 'MAIN',
        file: 'scriptlets/ublock/main-dyn-set-constant.js',
        keys: ['site.*'],
        scriptlet: 'set-constant',
      },
    ]);
    expect(existsSync(join(dir, 'scriptlets/ublock/main-dyn-set-constant.js'))).toBe(true);
    // Скрипты-помощники: сообщают бандлу entity длину публичного суффикса хоста.
    const helper = (n: number): string => `scriptlets/ublock/main-dyn-set-constant.psl${n}.js`;
    expect(readFileSync(join(dir, helper(2)), 'utf8')).toContain(
      'Object.defineProperty(globalThis, "__rvvSuffixLabels", { value: 2, configurable: true',
    );
    expect(existsSync(join(dir, helper(1)))).toBe(true);
    expect(existsSync(join(dir, helper(4)))).toBe(true);
    expect(existsSync(join(dir, helper(5)))).toBe(false);
    // У обычных бандлов помощников нет: правил entity в них нет.
    expect(existsSync(join(dir, 'scriptlets/ublock/main-set-constant.psl1.js'))).toBe(false);
    expect(tableOf('scriptlets/ublock/main-dyn-set-constant.js').args).toEqual(['z', '2']);

    const set = tableOf('scriptlets/ublock/main-set-constant.js');
    expect(set.calls).toHaveLength(1);
    expect(set.args).toEqual(['x', '1']);
    expect(Object.fromEntries(set.hosts)).toEqual({
      'a.com': [0],
      'b.com': [0],
      'sub.b.com': [~0],
    });
    expect(set.off).toEqual(['bank.com']);

    const all = tableOf('scriptlets/ublock/main-all.js');
    expect(all.generic).toEqual([0]);
    const code = readFileSync(join(dir, 'scriptlets/ublock/main-all.js'), 'utf8');
    expect(code).toContain('function noWindowOpenIf(');
    // Код других скриптлетов в общий бандл не попадает.
    expect(code).not.toContain('function setConstant(');
  });

  it('исключение с ключом entity попадает и в статический бандл того же скриптлета', async () => {
    // Вызов — с обычным хостом, исключение — «site.*#@#+js(…)»: dyn-части нет, и без
    // исключения в статическом бандле вызов на example.com остался бы, вопреки uBO.
    const { meta } = await writeScriptletBundles(
      dir,
      [
        { id: 'ublock', filters: filters('example.com##+js(set, x, 1)') },
        { id: 'adguardru', filters: filters('example.*#@#+js(set, x, 1)') },
      ],
      library,
      { excludedHosts: [] },
    );
    expect(meta.dynamic).toEqual([]);
    const set = tableOf('scriptlets/ublock/main-set-constant.js');
    expect(Object.fromEntries(set.hosts)).toEqual({ 'example.com': [0], 'example.*': [~0] });
  });
});

describe('скриптлеты AdGuard, которых нет в uBO', () => {
  it('собираются в те же бандлы: код AdGuard как есть, заголовок называет оба источника', async () => {
    const { meta } = await writeScriptletBundles(
      dir,
      [
        {
          id: 'adguardbase',
          filters: filters(
            [
              "a.com#%#//scriptlet('prevent-element-src-loading', 'script', 'ads.js')",
              "a.com#%#//scriptlet('set-constant', 'x', '1')",
              "site.*#%#//scriptlet('hide-in-shadow-dom', '.ad')",
            ].join('\n'),
          ),
        },
      ],
      library,
      { excludedHosts: [] },
    );
    expect(meta.bundles.map((b) => [b.id, b.world, b.scriptlet])).toEqual([
      [
        'rvv-sl-adguardbase-main-prevent-element-src-loading',
        'MAIN',
        'prevent-element-src-loading',
      ],
      ['rvv-sl-adguardbase-main-set-constant', 'MAIN', 'set-constant'],
    ]);
    expect(meta.dynamic.map((b) => b.scriptlet)).toEqual(['hide-in-shadow-dom']);

    const file = 'scriptlets/adguardbase/main-prevent-element-src-loading.js';
    const code = readFileSync(join(dir, file), 'utf8');
    expect(code.split('\n')[0]).toMatch(
      /Код скриптлетов — AdGuard Scriptlets v[\d.]+ \(GPL-3\.0\)/,
    );
    expect(code).toContain('function preventElementSrcLoading(source, tagName, match)');
    // Обёртка передаёт функции AdGuard описание вызова и аргументы из списка.
    expect(code).toContain(
      'return preventElementSrcLoading({ name: "prevent-element-src-loading", args, engine: "extension"',
    );
    expect(tableOf(file)).toMatchObject({ args: ['script', 'ads.js'], hosts: [['a.com', [0]]] });
    // Бандл скриптлета uBO кода AdGuard не содержит, и заголовок у него свой.
    const ubo = readFileSync(join(dir, 'scriptlets/adguardbase/main-set-constant.js'), 'utf8');
    expect(ubo.split('\n')[0]).toMatch(
      /Код скриптлетов — uBlock Origin [\d.]+ \(GPL-3\.0-or-later\)/,
    );
    expect(ubo).not.toContain('vendor/adguard');
  });
});
