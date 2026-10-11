// YouTube на правилах uBlock Origin из списков: где работают бандлы скриптлетов и когда
// встроенный скрипт уступает им место.
import { describe, expect, it } from 'vitest';
import {
  dynamicBundlesFor,
  scriptletRegistrations,
  staticBundlesFor,
  type ScriptletsMeta,
} from '../../../src/shared/scriptlets.ts';
import { defaultSettings, normalizeSettings, type Settings } from '../../../src/shared/settings.ts';
import {
  uncoveredYoutubeDomains,
  youtubeRulesFrom,
  youtubeScript,
} from '../../../src/shared/youtube.ts';
import { TEST_PSL } from '../helpers/psl.ts';

const bundle = (list: 'ublock' | 'ublockfixes' | 'adguardbase', name: string, hosts: string[]) => ({
  id: `rvv-sl-${list}-main-${name}`,
  list,
  world: 'MAIN' as const,
  file: `scriptlets/${list}/main-${name}.js`,
  hosts,
  ...(name === 'all' ? {} : { scriptlet: name }),
});

const meta: ScriptletsMeta = {
  bundles: [
    bundle('ublock', 'all', ['*']),
    bundle('ublock', 'set-constant', ['www.youtube.com', 'youtube-nocookie.com', 'vk.com']),
    bundle('ublockfixes', 'json-prune', ['youtube.com']),
    // Правила AdGuard для YouTube на YouTube не выполняются: только списки uBO.
    bundle('adguardbase', 'json-prune', ['youtube.com', 'vk.com']),
  ],
  dynamic: [
    {
      id: 'rvv-sl-ublock-main-dyn-set-constant',
      list: 'ublock',
      world: 'MAIN',
      file: 'scriptlets/ublock/main-dyn-set-constant.js',
      keys: ['youtube.*'],
      scriptlet: 'set-constant',
    },
  ],
  excludedHosts: ['nodoc.com'],
};

const settings = (patch: Partial<Settings> = {}): Settings => ({
  ...defaultSettings(),
  mode: 'all',
  rulesets: { ...defaultSettings().rulesets, adguardbase: true },
  ...patch,
});
const fromLists = (patch: Partial<Settings> = {}): Settings =>
  settings({ youtubeFromLists: true, ...patch });

/** id бандла → [matches, excludeMatches]. */
const registrations = (s: Settings) =>
  Object.fromEntries(
    scriptletRegistrations(meta, s, [], TEST_PSL).map((r) => [r.id, [r.matches, r.excludeMatches]]),
  );

describe('настройка', () => {
  it('по умолчанию — встроенный скрипт; в старых настройках поля нет', () => {
    expect(defaultSettings().youtubeFromLists).toBe(false);
    expect(normalizeSettings({ enabled: true }).youtubeFromLists).toBe(false);
    expect(normalizeSettings({ youtubeFromLists: true }).youtubeFromLists).toBe(true);
    expect(normalizeSettings({ youtubeFromLists: 'yes' }).youtubeFromLists).toBe(false);
  });

  it('скриптлеты на YouTube — только из списков uBO и только когда выбраны правила из списков', () => {
    expect(youtubeRulesFrom(fromLists(), 'ublock')).toBe(true);
    expect(youtubeRulesFrom(fromLists(), 'ublockfixes')).toBe(true);
    expect(youtubeRulesFrom(fromLists(), 'adguardbase')).toBe(false);
    expect(youtubeRulesFrom(fromLists(), 'easylist')).toBe(false);
    expect(youtubeRulesFrom(settings(), 'ublock')).toBe(false);
    // Реклама в плеере не убирается вовсе — значит, и правилами тоже.
    expect(youtubeRulesFrom(fromLists({ youtubeAds: false }), 'ublock')).toBe(false);
  });
});

describe('встроенный скрипт', () => {
  it('с правилами из списков не регистрируется и подсказка о плеере не нужна', () => {
    expect(youtubeScript(settings())).not.toBeNull();
    expect(youtubeScript(fromLists())).toBeNull();
    const selected = { mode: 'selected', sites: ['anime.site'] } as const;
    expect(uncoveredYoutubeDomains(settings(selected), ['www.youtube.com'])).toEqual([
      'youtube.com',
    ]);
    expect(uncoveredYoutubeDomains(fromLists(selected), ['www.youtube.com'])).toEqual([]);
  });
});

describe('регистрация бандлов', () => {
  it('встроенный скрипт: домены YouTube исключены у всех бандлов', () => {
    expect(registrations(settings())).toEqual({
      'rvv-sl-ublock-main-all': [
        ['http://*/*', 'https://*/*'],
        ['*://*.nodoc.com/*', '*://*.youtube-nocookie.com/*', '*://*.youtube.com/*'],
      ],
      // Хосты YouTube шаблонов не получают; бандл только для YouTube не регистрируется вовсе.
      'rvv-sl-ublock-main-set-constant': [['*://*.vk.com/*'], []],
      'rvv-sl-adguardbase-main-json-prune': [['*://*.vk.com/*'], []],
    });
    // То же, когда реклама в плеере не убирается.
    expect(registrations(fromLists({ youtubeAds: false }))).toEqual(registrations(settings()));
  });

  it('правила из списков: бандлы uBO работают и на YouTube, остальные — нет', () => {
    expect(registrations(fromLists())).toEqual({
      'rvv-sl-ublock-main-all': [['http://*/*', 'https://*/*'], ['*://*.nodoc.com/*']],
      'rvv-sl-ublock-main-set-constant': [
        ['*://*.vk.com/*', '*://*.www.youtube.com/*', '*://*.youtube-nocookie.com/*'],
        [],
      ],
      'rvv-sl-ublockfixes-main-json-prune': [['*://*.youtube.com/*'], []],
      'rvv-sl-adguardbase-main-json-prune': [['*://*.vk.com/*'], []],
    });
  });

  it('режим «selected»: только на включённых сайтах; белый список в режиме «all»', () => {
    const selected = fromLists({ mode: 'selected', sites: ['youtube.com'] });
    expect(registrations(selected)).toEqual({
      'rvv-sl-ublock-main-all': [['*://*.youtube.com/*'], []],
      'rvv-sl-ublock-main-set-constant': [['*://*.www.youtube.com/*'], []],
      'rvv-sl-ublockfixes-main-json-prune': [['*://*.youtube.com/*'], []],
    });
    expect(
      registrations(fromLists({ allowlist: ['youtube.com'] }))[
        'rvv-sl-ublockfixes-main-json-prune'
      ],
    ).toBeUndefined();
  });
});

describe('внедрение service worker', () => {
  const ids = (list: readonly { id: string }[]): string[] => list.map((b) => b.id);

  it('обычные бандлы для фрейма YouTube во включённой вкладке', () => {
    expect(ids(staticBundlesFor(meta, settings(), 'www.youtube.com'))).toEqual([]);
    expect(ids(staticBundlesFor(meta, fromLists(), 'www.youtube.com'))).toEqual([
      'rvv-sl-ublock-main-all',
      'rvv-sl-ublock-main-set-constant',
      'rvv-sl-ublockfixes-main-json-prune',
    ]);
    // На других сайтах от настройки ничего не зависит.
    expect(ids(staticBundlesFor(meta, settings(), 'vk.com'))).toEqual(
      ids(staticBundlesFor(meta, fromLists(), 'vk.com')),
    );
    expect(staticBundlesFor(meta, fromLists(), 'nodoc.com')).toEqual([]);
  });

  it('бандлы entity', () => {
    const match = (s: Settings): string[] =>
      ids(dynamicBundlesFor(meta, s, 'www.youtube.com', 'www.youtube.com', TEST_PSL));
    expect(match(settings())).toEqual([]);
    expect(match(fromLists())).toEqual(['rvv-sl-ublock-main-dyn-set-constant']);
  });
});
