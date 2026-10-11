// Сведения о сайте для popup: правила скрытия и скриптлеты, написанные для этого сайта.
import { beforeEach, describe, expect, it } from 'vitest';
import type * as SiteInfoModule from '../../../src/background/site-info.ts';
import { compileList } from '../../../src/converter/compile.ts';
import { buildCosmetic } from '../../../src/converter/cosmetic-build.ts';
import {
  COSMETIC_META_PATH,
  COSMETIC_SIMPLE_PATH,
  shardPath,
} from '../../../src/shared/cosmetic-format.ts';
import { FILTER_LIST_IDS } from '../../../src/shared/filter-lists.ts';
import type { ScriptletsMeta } from '../../../src/shared/scriptlets.ts';
import { defaultSettings, SETTINGS_KEY, type Settings } from '../../../src/shared/settings.ts';
import { installChromeMock, servePackageFiles, type ChromeMock } from '../helpers/chrome-mock.ts';

const EASYLIST = [
  // Общие правила — не про сайт: в счёт не идут (и простые, и с исключением на другом сайте).
  '##.ad-generic',
  '##div[data-ad]',
  'other.com#@#div[data-ad]',
  // Для сайта: два скрытия (одно снято исключением), стиль и процедурный фильтр.
  'example.com##.ad-one',
  'example.com##.ad-two',
  'example.com#@#.ad-two',
  'kino.*##.ad-entity',
  'example.com##.sticky:style(top: 0 !important)',
  'example.com##div:has-text(Реклама)',
].join('\n');

const META: ScriptletsMeta = {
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
      hosts: ['example.com'],
      scriptlet: 'set-constant',
    },
    {
      id: 'rvv-sl-adguardru-main-set-constant',
      list: 'adguardru',
      world: 'MAIN',
      file: 'scriptlets/adguardru/main-set-constant.js',
      hosts: ['example.com'],
      scriptlet: 'set-constant',
    },
    {
      id: 'rvv-sl-ublock-isolated-remove-class',
      list: 'ublock',
      world: 'ISOLATED',
      file: 'scriptlets/ublock/isolated-remove-class.js',
      hosts: ['other.com'],
      scriptlet: 'remove-class',
    },
  ],
  dynamic: [
    {
      id: 'rvv-sl-ublock-main-dyn-abort-on-property-read',
      list: 'ublock',
      world: 'MAIN',
      file: 'scriptlets/ublock/main-dyn-abort-on-property-read.js',
      keys: ['example.*', '/^kino\\d+\\.com$/'],
      scriptlet: 'abort-on-property-read',
    },
  ],
  excludedHosts: [],
};

let mock: ChromeMock;
let siteInfo: typeof SiteInfoModule.siteInfo;

/** Через chrome.storage, как в расширении: service worker узнаёт об изменении по событию. */
async function setSettings(patch: Partial<Settings>): Promise<void> {
  await mock.chrome.storage.local.set({
    [SETTINGS_KEY]: { ...defaultSettings(), mode: 'all', ...patch },
  });
}

beforeEach(async () => {
  mock = await installChromeMock();
  await setSettings({});
  const cosmetic = buildCosmetic(
    FILTER_LIST_IDS.map((id) => {
      const compiled = compileList(id === 'easylist' ? EASYLIST : '');
      return { id, filters: compiled.cosmetic, hostExceptions: compiled.hostExceptions };
    }),
  );
  const files = new Map<string, unknown>([
    [COSMETIC_META_PATH, cosmetic.meta],
    [COSMETIC_SIMPLE_PATH, cosmetic.simple],
    ['scriptlets/meta.json', META],
  ]);
  for (const [id, shards] of cosmetic.shards) {
    shards.forEach((shard, index) => files.set(shardPath(id, index), shard));
  }
  servePackageFiles(files);
  ({ siteInfo } = await import('../../../src/background/site-info.ts'));
});

describe('siteInfo', () => {
  it('считает правила скрытия сайта и называет скриптлеты его правил', async () => {
    expect(await siteInfo('www.example.com')).toEqual({
      // .ad-one, стиль и процедурный фильтр; .ad-two снят исключением, общие — не в счёт.
      cosmetic: 3,
      // Один скриптлет из двух списков — один раз; бандл общих правил и чужой сайт — нет.
      scriptlets: ['abort-on-property-read', 'set-constant'],
    });
  });

  it('entity и выражение вместо домена', async () => {
    expect(await siteInfo('kino7.com')).toEqual({
      cosmetic: 0,
      scriptlets: ['abort-on-property-read'],
    });
    expect(await siteInfo('kino.co.uk')).toEqual({ cosmetic: 1, scriptlets: [] });
  });

  it('учитывает только включённые списки и переключатель скриптлетов', async () => {
    await setSettings({
      rulesets: { ...defaultSettings().rulesets, easylist: false, ublock: false },
    });
    expect(await siteInfo('example.com')).toEqual({ cosmetic: 0, scriptlets: ['set-constant'] });
    await setSettings({ scriptlets: false });
    expect(await siteInfo('example.com')).toEqual({ cosmetic: 3, scriptlets: [] });
  });

  it('на сайте без защиты — ничего', async () => {
    await setSettings({ allowlist: ['example.com'] });
    expect(await siteInfo('www.example.com')).toEqual({ cosmetic: 0, scriptlets: [] });
    await setSettings({ mode: 'selected', sites: [] });
    expect(await siteInfo('example.com')).toEqual({ cosmetic: 0, scriptlets: [] });
    await setSettings({ enabled: false });
    expect(await siteInfo('example.com')).toEqual({ cosmetic: 0, scriptlets: [] });
  });
});
