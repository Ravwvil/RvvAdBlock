import { describe, expect, it } from 'vitest';
import { defaultSettings, type Settings } from '../../../src/shared/settings.ts';
import {
  addLearnedHosts,
  dynamicBundlesFor,
  MAX_LEARNED_HOSTS,
  normalizeLearnedHosts,
  scriptletRegistrations,
  type ScriptletsMeta,
} from '../../../src/shared/scriptlets.ts';

const meta: ScriptletsMeta = {
  bundles: [],
  dynamic: [
    {
      id: 'rvv-sl-ublock-main-dyn-set-constant',
      list: 'ublock',
      world: 'MAIN',
      file: 'scriptlets/ublock/main-dyn-set-constant.js',
      keys: ['fmovies.*', 'anime.site>>'],
    },
    {
      id: 'rvv-sl-adguardru-isolated-dyn-remove-class',
      list: 'adguardru',
      world: 'ISOLATED',
      file: 'scriptlets/adguardru/isolated-dyn-remove-class.js',
      keys: ['kino.*'],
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
    expect(ids(dynamicBundlesFor(meta, settings(), 'www.fmovies.to', 'www.fmovies.to'))).toEqual([
      'rvv-sl-ublock-main-dyn-set-constant',
    ]);
    expect(ids(dynamicBundlesFor(meta, settings(), 'player.io', 'anime.site'))).toEqual([
      'rvv-sl-ublock-main-dyn-set-constant',
    ]);
    // Сама страница anime.site под «anime.site>>» не подпадает.
    expect(dynamicBundlesFor(meta, settings(), 'anime.site', 'anime.site')).toEqual([]);
    expect(dynamicBundlesFor(meta, settings(), 'other.org', null)).toEqual([]);
  });

  it('белый список, исключённые хосты, выключенный список и скриптлеты', () => {
    expect(
      dynamicBundlesFor(meta, settings({ allowlist: ['fmovies.to'] }), 'fmovies.to', null),
    ).toEqual([]);
    expect(
      dynamicBundlesFor(
        { ...meta, excludedHosts: ['fmovies.to'] },
        settings(),
        'a.fmovies.to',
        null,
      ),
    ).toEqual([]);
    const noUblock = settings({ rulesets: { ...defaultSettings().rulesets, ublock: false } });
    expect(dynamicBundlesFor(meta, noUblock, 'fmovies.to', null)).toEqual([]);
    expect(dynamicBundlesFor(meta, settings({ scriptlets: false }), 'fmovies.to', null)).toEqual(
      [],
    );
    expect(dynamicBundlesFor(meta, settings({ enabled: false }), 'fmovies.to', null)).toEqual([]);
  });
});

describe('запомненные хосты', () => {
  it('добавляются без повторов, самые старые вытесняются', () => {
    const one = addLearnedHosts([], ['a', 'b'], 'x.com');
    expect(one).toEqual([
      ['a', 'x.com'],
      ['b', 'x.com'],
    ]);
    expect(addLearnedHosts(one, ['a'], 'x.com')).toBe(one);
    let many = one;
    for (let i = 0; i < MAX_LEARNED_HOSTS; i++) many = addLearnedHosts(many, ['a'], `h${i}.com`);
    expect(many).toHaveLength(MAX_LEARNED_HOSTS);
    expect(many[0]).toEqual(['a', 'h0.com']);
  });

  it('повреждённые данные из хранилища отбрасываются', () => {
    expect(normalizeLearnedHosts('x')).toEqual([]);
    expect(normalizeLearnedHosts([['a', 'x.com'], ['b'], [1, 'y.com'], 'z'])).toEqual([
      ['a', 'x.com'],
    ]);
  });

  it('бандл entity регистрируется только на запомненных хостах', () => {
    expect(scriptletRegistrations(meta, settings())).toEqual([]);
    const regs = scriptletRegistrations(meta, settings({ allowlist: ['m.fmovies.to'] }), [
      ['rvv-sl-ublock-main-dyn-set-constant', 'fmovies.to'],
      ['rvv-sl-ublock-main-dyn-set-constant', 'fmovies.cc'],
      ['unknown-bundle', 'x.com'],
    ]);
    expect(regs).toEqual([
      expect.objectContaining({
        id: 'rvv-sl-ublock-main-dyn-set-constant',
        js: ['scriptlets/ublock/main-dyn-set-constant.js'],
        matches: ['*://*.fmovies.cc/*', '*://*.fmovies.to/*'],
        excludeMatches: ['*://*.m.fmovies.to/*'],
        world: 'MAIN',
        runAt: 'document_start',
      }),
    ]);
  });
});
