import { describe, expect, it } from 'vitest';
import { defaultSettings, type Settings } from '../../../src/shared/settings.ts';
import { TEST_PSL } from '../helpers/psl.ts';
import {
  hostPatterns,
  scriptletRegistrations,
  type ScriptletsMeta,
} from '../../../src/shared/scriptlets.ts';

const meta: ScriptletsMeta = {
  bundles: [
    {
      id: 'rvv-sl-ublock-main-all',
      list: 'ublock',
      world: 'MAIN',
      file: 'scriptlets/ublock/main-all.js',
      hosts: ['*'],
    },
    {
      id: 'rvv-sl-ublock-main-set-constant',
      list: 'ublock',
      world: 'MAIN',
      file: 'scriptlets/ublock/main-set-constant.js',
      hosts: ['vk.com', 'rutube.ru', '1.2.3.4'],
    },
    {
      id: 'rvv-sl-adguardru-isolated-remove-class',
      list: 'adguardru',
      world: 'ISOLATED',
      file: 'scriptlets/adguardru/isolated-remove-class.js',
      hosts: ['ok.ru'],
    },
  ],
  dynamic: [],
  excludedHosts: ['nodoc.com'],
};

const settings = (patch: Partial<Settings> = {}): Settings => ({
  ...defaultSettings(),
  mode: 'all',
  ...patch,
});

describe('шаблоны хостов', () => {
  it('хост с поддоменами, IPv4 без маски, «*» — все http/https', () => {
    expect(hostPatterns(['vk.com', '1.2.3.4'])).toEqual(['*://*.vk.com/*', '*://1.2.3.4/*']);
    expect(hostPatterns(['*'])).toEqual(['http://*/*', 'https://*/*']);
    expect(hostPatterns([])).toEqual([]);
  });
});

describe('scriptletRegistrations', () => {
  it('регистрация: document_start, все фреймы, мир бандла, переживает перезапуск', () => {
    const [all, set] = scriptletRegistrations(meta, settings(), [], TEST_PSL);
    expect(set).toEqual({
      id: 'rvv-sl-ublock-main-set-constant',
      js: ['scriptlets/ublock/main-set-constant.js'],
      matches: ['*://*.rutube.ru/*', '*://*.vk.com/*', '*://1.2.3.4/*'],
      excludeMatches: [],
      runAt: 'document_start',
      allFrames: true,
      matchOriginAsFallback: true,
      world: 'MAIN',
      persistAcrossSessions: true,
    });
    // Общий бандл не работает на страницах с @@…$document и — пока там встроенный скрипт — на YouTube.
    expect(all?.excludeMatches).toEqual([
      '*://*.nodoc.com/*',
      '*://*.youtube-nocookie.com/*',
      '*://*.youtube.com/*',
    ]);
  });

  it('белый список исключается только из бандлов, которых он касается', () => {
    const regs = scriptletRegistrations(
      meta,
      settings({ allowlist: ['m.vk.com', 'other.org'] }),
      [],
      TEST_PSL,
    );
    const byId = new Map(regs.map((r) => [r.id, r]));
    expect(byId.get('rvv-sl-ublock-main-set-constant')?.excludeMatches).toEqual([
      '*://*.m.vk.com/*',
    ]);
    expect(byId.get('rvv-sl-adguardru-isolated-remove-class')?.excludeMatches).toEqual([]);
    expect(byId.get('rvv-sl-ublock-main-all')?.excludeMatches).toEqual([
      '*://*.m.vk.com/*',
      '*://*.nodoc.com/*',
      '*://*.other.org/*',
      '*://*.youtube-nocookie.com/*',
      '*://*.youtube.com/*',
    ]);
    // Хост бандла, который белый список покрывает целиком, шаблона не получает: бандл только
    // для таких хостов не регистрируется, у остальных хост просто выпадает из matches.
    const parent = scriptletRegistrations(meta, settings({ allowlist: ['ru'] }), [], TEST_PSL);
    expect(parent.find((r) => r.id.endsWith('remove-class'))).toBeUndefined();
    expect(parent.find((r) => r.id.endsWith('set-constant'))).toMatchObject({
      matches: ['*://*.vk.com/*', '*://1.2.3.4/*'],
      excludeMatches: [],
    });
  });

  it('выключенный список, выключенные скриптлеты и глобальное выключение', () => {
    const noUblock = scriptletRegistrations(
      meta,
      settings({ rulesets: { ...defaultSettings().rulesets, ublock: false } }),
      [],
      TEST_PSL,
    );
    expect(noUblock.map((r) => r.id)).toEqual(['rvv-sl-adguardru-isolated-remove-class']);
    expect(scriptletRegistrations(meta, settings({ scriptlets: false }), [], TEST_PSL)).toEqual([]);
    expect(scriptletRegistrations(meta, settings({ enabled: false }), [], TEST_PSL)).toEqual([]);
  });
});
