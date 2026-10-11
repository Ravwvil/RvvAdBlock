import { describe, expect, it } from 'vitest';
import { defaultSettings, type Settings } from '../../../src/shared/settings.ts';
import {
  dynamicBundlesFor,
  scriptletRegistrations,
  type ScriptletsMeta,
} from '../../../src/shared/scriptlets.ts';
import { TEST_PSL } from '../helpers/psl.ts';

const meta: ScriptletsMeta = {
  bundles: [],
  dynamic: [
    {
      id: 'rvv-sl-ublock-main-dyn-set-constant',
      list: 'ublock',
      world: 'MAIN',
      file: 'scriptlets/ublock/main-dyn-set-constant.js',
      keys: ['fmovies.*', 'anime.site>>'],
      scriptlet: 'set-constant',
    },
    {
      id: 'rvv-sl-adguardru-isolated-dyn-remove-class',
      list: 'adguardru',
      world: 'ISOLATED',
      file: 'scriptlets/adguardru/isolated-dyn-remove-class.js',
      keys: ['kino.*', '/^rezka\\d+\\.ag$/'],
      scriptlet: 'set-constant',
    },
  ],
  excludedHosts: ['youtube.com'],
};

const settings = (patch: Partial<Settings> = {}): Settings => ({
  ...defaultSettings(),
  mode: 'all',
  ...patch,
});
const ids = (list: { id: string }[]) => list.map((b) => b.id);

describe('dynamicBundlesFor', () => {
  it('entity — по хосту документа, «host>>» — по хосту вкладки для фрейма', () => {
    expect(
      ids(dynamicBundlesFor(meta, settings(), 'www.fmovies.to', 'www.fmovies.to', TEST_PSL)),
    ).toEqual(['rvv-sl-ublock-main-dyn-set-constant']);
    expect(ids(dynamicBundlesFor(meta, settings(), 'player.io', 'anime.site', TEST_PSL))).toEqual([
      'rvv-sl-ublock-main-dyn-set-constant',
    ]);
    // Сама страница anime.site под «anime.site>>» не подпадает.
    expect(dynamicBundlesFor(meta, settings(), 'anime.site', 'anime.site', TEST_PSL)).toEqual([]);
    expect(dynamicBundlesFor(meta, settings(), 'other.org', null, TEST_PSL)).toEqual([]);
  });

  it('выражение вместо домена — по хосту самого документа', () => {
    const match = (own: string, top: string | null = own) =>
      ids(dynamicBundlesFor(meta, settings(), own, top, TEST_PSL));
    expect(match('rezka12.ag')).toEqual(['rvv-sl-adguardru-isolated-dyn-remove-class']);
    expect(match('www.rezka12.ag')).toEqual([]);
    // Фрейм другого сайта на такой странице под выражение не подпадает.
    expect(match('player.io', 'rezka12.ag')).toEqual([]);
  });

  it('entity — сайт на любом публичном суффиксе, но не чужой поддомен с тем же именем', () => {
    const match = (own: string) => ids(dynamicBundlesFor(meta, settings(), own, own, TEST_PSL));
    expect(match('fmovies.co.uk')).toEqual(['rvv-sl-ublock-main-dyn-set-constant']);
    expect(match('www.fmovies.pp.ua')).toEqual(['rvv-sl-ublock-main-dyn-set-constant']);
    expect(match('fmovies.company.com')).toEqual([]);
    expect(match('kino.company.com')).toEqual([]);
  });

  it('белый список, исключённые хосты, выключенный список и скриптлеты', () => {
    expect(
      dynamicBundlesFor(
        meta,
        settings({ allowlist: ['fmovies.to'] }),
        'fmovies.to',
        null,
        TEST_PSL,
      ),
    ).toEqual([]);
    expect(
      dynamicBundlesFor(
        { ...meta, excludedHosts: ['fmovies.to'] },
        settings(),
        'a.fmovies.to',
        null,
        TEST_PSL,
      ),
    ).toEqual([]);
    const noUblock = settings({ rulesets: { ...defaultSettings().rulesets, ublock: false } });
    expect(dynamicBundlesFor(meta, noUblock, 'fmovies.to', null, TEST_PSL)).toEqual([]);
    expect(
      dynamicBundlesFor(meta, settings({ scriptlets: false }), 'fmovies.to', null, TEST_PSL),
    ).toEqual([]);
    expect(
      dynamicBundlesFor(meta, settings({ enabled: false }), 'fmovies.to', null, TEST_PSL),
    ).toEqual([]);
  });
});

describe('регистрация бандлов entity на запомненных хостах', () => {
  it('бандл entity регистрируется только на запомненных хостах, вместе со скриптом-помощником', () => {
    expect(scriptletRegistrations(meta, settings(), [], TEST_PSL)).toEqual([]);
    const regs = scriptletRegistrations(
      meta,
      settings({ allowlist: ['m.fmovies.to'] }),
      [
        ['rvv-sl-ublock-main-dyn-set-constant', 'fmovies.to'],
        ['rvv-sl-ublock-main-dyn-set-constant', 'fmovies.cc'],
        ['unknown-bundle', 'x.com'],
      ],
      TEST_PSL,
    );
    expect(regs).toEqual([
      expect.objectContaining({
        // «-s1» — хосты с публичным суффиксом из одной метки; помощник сообщает это бандлу.
        id: 'rvv-sl-ublock-main-dyn-set-constant-s1',
        js: [
          'scriptlets/ublock/main-dyn-set-constant.psl1.js',
          'scriptlets/ublock/main-dyn-set-constant.js',
        ],
        matches: ['*://*.fmovies.cc/*', '*://*.fmovies.to/*'],
        excludeMatches: ['*://*.m.fmovies.to/*'],
        world: 'MAIN',
        runAt: 'document_start',
      }),
    ]);
  });

  it('у каждого бандла свои помощники: общий файл Chrome выполнил бы во фрейме один раз', () => {
    const two: ScriptletsMeta = {
      ...meta,
      dynamic: [
        ...meta.dynamic,
        {
          id: 'rvv-sl-ublock-main-dyn-abort-on-property-read',
          list: 'ublock',
          world: 'MAIN',
          file: 'scriptlets/ublock/main-dyn-abort-on-property-read.js',
          keys: ['fmovies.*'],
          scriptlet: 'set-constant',
        },
      ],
    };
    const helpers = scriptletRegistrations(
      two,
      settings(),
      [
        ['rvv-sl-ublock-main-dyn-set-constant', 'fmovies.to'],
        ['rvv-sl-ublock-main-dyn-abort-on-property-read', 'fmovies.to'],
      ],
      TEST_PSL,
    ).map((r) => r.js?.[0]);
    expect(helpers).toEqual([
      'scriptlets/ublock/main-dyn-set-constant.psl1.js',
      'scriptlets/ublock/main-dyn-abort-on-property-read.psl1.js',
    ]);
    expect(new Set(helpers).size).toBe(helpers.length);
  });

  it('суффикс длиннее четырёх меток — помощника нет, бандл регистрируется без него', () => {
    // Иначе запомненный хост остался бы без бандла: по запросу его уже не внедряют. Правила
    // entity без помощника не применяются, правила с выражением и «host>>» — применяются.
    const deep = { ...TEST_PSL, rules: new Set([...TEST_PSL.rules, 'a.b.c.d.example']) };
    expect(
      scriptletRegistrations(
        meta,
        settings(),
        [['rvv-sl-ublock-main-dyn-set-constant', 'fmovies.a.b.c.d.example']],
        deep,
      ),
    ).toEqual([
      expect.objectContaining({
        id: 'rvv-sl-ublock-main-dyn-set-constant-s5',
        js: ['scriptlets/ublock/main-dyn-set-constant.js'],
        matches: ['*://*.fmovies.a.b.c.d.example/*'],
      }),
    ]);
  });

  it('хосты с суффиксами разной длины — отдельные регистрации со своими помощниками', () => {
    const regs = scriptletRegistrations(
      meta,
      settings(),
      [
        ['rvv-sl-ublock-main-dyn-set-constant', 'fmovies.to'],
        ['rvv-sl-ublock-main-dyn-set-constant', 'www.fmovies.co.uk'],
        ['rvv-sl-ublock-main-dyn-set-constant', 'fmovies.pp.ua'],
        ['rvv-sl-ublock-main-dyn-set-constant', '192.168.0.1'],
      ],
      TEST_PSL,
    );
    expect(regs.map((r) => [r.id, r.js, r.matches])).toEqual([
      [
        'rvv-sl-ublock-main-dyn-set-constant-s1',
        [
          'scriptlets/ublock/main-dyn-set-constant.psl1.js',
          'scriptlets/ublock/main-dyn-set-constant.js',
        ],
        ['*://*.fmovies.to/*'],
      ],
      [
        'rvv-sl-ublock-main-dyn-set-constant-s2',
        [
          'scriptlets/ublock/main-dyn-set-constant.psl2.js',
          'scriptlets/ublock/main-dyn-set-constant.js',
        ],
        ['*://*.fmovies.pp.ua/*', '*://*.www.fmovies.co.uk/*'],
      ],
      // У IP-адреса entity нет: «суффикс» — весь адрес (4 метки), бандл по entity не применит ничего.
      [
        'rvv-sl-ublock-main-dyn-set-constant-s4',
        [
          'scriptlets/ublock/main-dyn-set-constant.psl4.js',
          'scriptlets/ublock/main-dyn-set-constant.js',
        ],
        ['*://192.168.0.1/*'],
      ],
    ]);
  });
});
