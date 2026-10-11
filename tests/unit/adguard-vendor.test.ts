import { beforeAll, describe, expect, it } from 'vitest';
import {
  loadAdguardScriptlets,
  verifyAdguardVendor,
  withAdguardScriptlets,
} from '../../scripts/lib/adguard-vendor.ts';
import { loadScriptletLibrary, type ScriptletLibrary } from '../../scripts/lib/ubo-vendor.ts';

describe('код AdGuard Scriptlets в vendor/adguard', () => {
  it('файлы совпадают с meta.json', () => {
    const meta = verifyAdguardVendor();
    expect(meta.license).toBe('GPL-3.0');
    expect(meta.source).toBe(`https://github.com/AdguardTeam/Scriptlets/tree/${meta.version}`);
    expect(Object.keys(meta.files)).toContain('src/scriptlets/prevent-element-src-loading.js');
    expect(Object.keys(meta.files)).toContain('LICENSE');
  });

  it('скриптлеты находятся по именам и псевдонимам из исходников', () => {
    const scriptlets = loadAdguardScriptlets();
    expect(scriptlets.get('prevent-element-src-loading')).toMatchObject({
      name: 'prevent-element-src-loading',
      exportName: 'preventElementSrcLoading',
    });
    expect(scriptlets.get('hide-in-shadow-dom')?.module).toMatch(
      /vendor\/adguard\/src\/scriptlets\/hide-in-shadow-dom\.js$/,
    );
    // Псевдоним ведёт на тот же скриптлет.
    expect(scriptlets.get('ubo-nowoif.js')?.name).toBe('prevent-window-open');
  });

  it('не берутся скриптлеты, выполняющие строки, обёртки над заглушками и служебные модули', () => {
    const scriptlets = loadAdguardScriptlets();
    // log-eval оборачивает eval; amazon-apstag — обёртка над заглушкой из src/redirects.
    expect(scriptlets.has('log-eval')).toBe(false);
    expect(scriptlets.has('amazon-apstag')).toBe(false);
    expect([...scriptlets.values()].some((s) => /scriptlets-list|index\.ts$/.test(s.module))).toBe(
      false,
    );
  });
});

describe('общая библиотека скриптлетов', () => {
  let library: ScriptletLibrary;
  beforeAll(async () => {
    library = withAdguardScriptlets(await loadScriptletLibrary());
  });

  it('имя сначала ищется в uBO и только потом — в AdGuard', () => {
    // И у uBO, и у AdGuard есть set-constant: выполняется код uBO.
    expect(library.catalog.resolve('set-constant')).toEqual({
      name: 'set-constant.js',
      world: 'MAIN',
      requiresTrust: false,
    });
    expect(library.catalog.resolve('prevent-element-src-loading')).toEqual({
      name: 'prevent-element-src-loading',
      world: 'MAIN',
      requiresTrust: false,
    });
    expect(library.catalog.resolve('trusted-json-set')?.requiresTrust).toBe(true);
    expect(library.catalog.resolve('nope-scriptlet')).toBeNull();
    expect(library.catalog.resolve('log-eval')).toBeNull();
  });

  it('код для бандла: uBO — текстом, AdGuard — импортом модуля и обёрткой', () => {
    expect(library.functionName('set-constant.js')).toBe('setConstant');
    expect(library.functionName('hide-in-shadow-dom')).toBe('adguard_hideInShadowDom');
    const source = library.source(['set-constant.js', 'hide-in-shadow-dom']);
    expect(source).toContain('function setConstant(');
    expect(source).toMatch(
      /import \{ hideInShadowDom as adguard_hideInShadowDom_impl \} from ".*\/vendor\/adguard\/src\/scriptlets\/hide-in-shadow-dom\.js";/,
    );
    expect(source).toContain('function adguard_hideInShadowDom(...args) {');
    expect(library.credit(['set-constant.js'])).toMatch(/^uBlock Origin [\d.]+ /);
    expect(library.credit(['set-constant.js', 'hide-in-shadow-dom'])).toMatch(
      /^uBlock Origin .*; AdGuard Scriptlets v[\d.]+ \(GPL-3\.0\), vendor\/adguard\/src$/,
    );
  });
});
