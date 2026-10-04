import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as CosmeticModule from '../../../src/background/cosmetic.ts';
import { compileList } from '../../../src/converter/compile.ts';
import { buildCosmetic } from '../../../src/converter/cosmetic-build.ts';
import { COSMETIC_META_PATH, shardPath } from '../../../src/shared/cosmetic-format.ts';
import { FILTER_LIST_IDS, type FilterListId } from '../../../src/shared/filter-lists.ts';
import { defaultSettings, SETTINGS_KEY, type Settings } from '../../../src/shared/settings.ts';
import { installChromeMock, type ChromeMock } from '../helpers/chrome-mock.ts';
import { TEST_PSL_FILE } from '../helpers/psl.ts';

const LISTS: Record<FilterListId, string> = {
  easylist: [
    '##.ad-generic',
    '##.ad-excepted',
    'nice.com#@#.ad-excepted',
    'example.com##.ad-specific',
    '~sub.example.com##.ad-not-on-sub',
    'google.*##.ad-entity',
    'mail.yandex.*##.ad-sub-entity',
    '@@||upvid.*^$ghide',
    'upvid.*##.ad-specific-upvid',
    '@@||nohide.com^$elemhide',
    '@@||nogeneric.com^$generichide',
    'nogeneric.com##.ad-specific-nogeneric',
  ].join('\n'),
  easyprivacy: '',
  ruadlist: '##.ad-ru\nexample.com##.ad-ru-specific',
  adguardru: '',
  ublock: [
    'styled.com##.sticky:style(top: 0 !important)',
    'styled.com##div:has-text(Реклама):upward(2)',
    'styled.com##.box:has-text(skip)',
    'styled.com#@#.box:has-text(skip)',
    'styled.com##.promo:has-text(ad):style(opacity: 0)',
  ].join('\n'),
  ublockfixes: '',
  ublockunbreak: '',
  ublockprivacy: '',
  rucounters: '',
  adguardtracking: '',
  adguardurltracking: '',
  adguardmobile: '',
  // Наполовину повторяет EasyList: рядом с ним вставляется файл без повторов.
  adguardbase: '##.ad-generic\n##.ad-base-only',
};

let mock: ChromeMock;
let cosmetic: typeof CosmeticModule;

/** Раздаёт через fetch косметические данные, собранные из LISTS. */
function serveCosmeticData(): void {
  const out = buildCosmetic(
    (Object.keys(LISTS) as FilterListId[]).map((id) => {
      const compiled = compileList(LISTS[id]);
      return { id, filters: compiled.cosmetic, hostExceptions: compiled.hostExceptions };
    }),
  );
  const files = new Map<string, unknown>([
    [COSMETIC_META_PATH, out.meta],
    ['psl.json', TEST_PSL_FILE],
  ]);
  for (const [id, shards] of out.shards) shards.forEach((s, i) => files.set(shardPath(id, i), s));
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      const path = url.replace('chrome-extension://test-extension-id/', '');
      const body = files.get(path);
      return Promise.resolve(
        body === undefined
          ? new Response('', { status: 404 })
          : new Response(JSON.stringify(body), { status: 200 }),
      );
    }),
  );
}

beforeEach(async () => {
  mock = await installChromeMock();
  mock.state.storage[SETTINGS_KEY] = { ...defaultSettings(), mode: 'all' };
  serveCosmeticData();
  cosmetic = await import('../../../src/background/cosmetic.ts');
  cosmetic.resetCosmeticCache();
});

const ALL: FilterListId[] = [...FILTER_LIST_IDS];

describe('planCosmetics', () => {
  it('общие файлы списков и доменные селекторы', async () => {
    const plan = await cosmetic.planCosmetics('www.example.com', 'www.example.com', ALL);
    expect(plan?.files).toEqual([
      'cosmetic/easylist.generic.css',
      'cosmetic/ruadlist.generic.css',
      'cosmetic/adguardbase.generic.without-easylist.css',
    ]);
    expect(plan?.css).toBe(
      [
        '.ad-excepted{display:none!important}',
        '.ad-not-on-sub{display:none!important}',
        '.ad-ru-specific{display:none!important}',
        '.ad-specific{display:none!important}',
        '',
      ].join('\n'),
    );
  });

  it('исключения по домену и «~поддомен» соблюдаются', async () => {
    expect((await cosmetic.planCosmetics('nice.com', null, ALL))?.css).not.toContain(
      '.ad-excepted',
    );
    const sub = await cosmetic.planCosmetics('sub.example.com', null, ALL);
    expect(sub?.css).toContain('.ad-specific');
    expect(sub?.css).not.toContain('.ad-not-on-sub');
  });

  it('entity-домены «google.*» — сайт на любом публичном суффиксе', async () => {
    const hasEntity = async (host: string): Promise<boolean> =>
      (await cosmetic.planCosmetics(host, null, ALL))?.css.includes('.ad-entity') ?? false;
    expect(await hasEntity('www.google.co.uk')).toBe(true);
    expect(await hasEntity('google.de')).toBe(true);
    expect(await hasEntity('google.pp.ua')).toBe(true);
    expect(await hasEntity('notgoogle.com')).toBe(false);
    // Чужой поддомен с тем же именем — не тот сайт.
    expect(await hasEntity('google.company.com')).toBe(false);
  });

  it('entity из нескольких частей «mail.yandex.*» — только этот поддомен', async () => {
    for (const host of ['mail.yandex.ru', 'mail.yandex.com.tr', 'x.mail.yandex.kz']) {
      expect((await cosmetic.planCosmetics(host, null, ALL))?.css, host).toContain(
        '.ad-sub-entity',
      );
    }
    for (const host of ['yandex.ru', 'disk.yandex.ru', 'mail.ru']) {
      expect((await cosmetic.planCosmetics(host, null, ALL))?.css, host).not.toContain(
        '.ad-sub-entity',
      );
    }
  });

  it('$generichide для entity «||upvid.*^» действует на любом домене верхнего уровня', async () => {
    const plan = await cosmetic.planCosmetics('www.upvid.co', null, ALL);
    expect(plan?.files).toEqual([]);
    expect(plan?.css).toBe('.ad-specific-upvid{display:none!important}\n');
    expect((await cosmetic.planCosmetics('notupvid.co', null, ALL))?.files).not.toEqual([]);
  });

  it('$elemhide отключает всю косметику, в том числе во фреймах такой страницы', async () => {
    expect(await cosmetic.planCosmetics('nohide.com', null, ALL)).toBeNull();
    expect(await cosmetic.planCosmetics('ads.frame.net', 'www.nohide.com', ALL)).toBeNull();
  });

  it('$generichide отключает только общие селекторы', async () => {
    const plan = await cosmetic.planCosmetics('nogeneric.com', null, ALL);
    expect(plan?.files).toEqual([]);
    expect(plan?.css).toBe('.ad-specific-nogeneric{display:none!important}\n');
  });

  it('учитывает только включённые списки', async () => {
    const plan = await cosmetic.planCosmetics('example.com', null, ['ruadlist']);
    expect(plan?.files).toEqual(['cosmetic/ruadlist.generic.css']);
    // Список без того, чьи селекторы он повторяет, — полный файл.
    const base = await cosmetic.planCosmetics('example.com', null, ['ruadlist', 'adguardbase']);
    expect(base?.files).toEqual([
      'cosmetic/ruadlist.generic.css',
      'cosmetic/adguardbase.generic.css',
    ]);
    expect(plan?.css).toBe('.ad-ru-specific{display:none!important}\n');
  });

  it('загружает только нужные шарды и кэширует их', async () => {
    await cosmetic.planCosmetics('example.com', null, ['easylist']);
    const calls = vi.mocked(fetch).mock.calls.length;
    await cosmetic.planCosmetics('example.com', null, ['easylist']);
    expect(vi.mocked(fetch).mock.calls.length).toBe(calls);
    expect(calls).toBeLessThanOrEqual(1 + 4); // meta + шарды для example.com, com, example.*, com.*
  });
});

describe('handleCosmeticRequest', () => {
  const sender = (
    patch: Partial<chrome.runtime.MessageSender> = {},
  ): chrome.runtime.MessageSender => ({
    id: 'test-extension-id',
    url: 'https://www.example.com/page',
    frameId: 0,
    documentId: 'doc-1',
    tab: { id: 7, url: 'https://www.example.com/page' } as chrome.tabs.Tab,
    ...patch,
  });

  function setSettings(patch: Partial<Settings>): void {
    mock.state.storage[SETTINGS_KEY] = { ...defaultSettings(), mode: 'all', ...patch };
  }

  it('вставляет общий файл и доменный CSS с origin USER в документ-отправитель', async () => {
    await cosmetic.handleCosmeticRequest(sender());
    const calls = mock.chrome.scripting.insertCSS.mock.calls.map(([injection]) => injection);
    expect(calls).toEqual([
      {
        target: { tabId: 7, documentIds: ['doc-1'] },
        files: [
          'cosmetic/easylist.generic.css',
          'cosmetic/ruadlist.generic.css',
          'cosmetic/adguardbase.generic.without-easylist.css',
        ],
        origin: 'USER',
      },
      expect.objectContaining({
        target: { tabId: 7, documentIds: ['doc-1'] },
        origin: 'USER',
        css: expect.stringContaining('.ad-specific{display:none!important}') as string,
      }),
    ]);
  });

  it('ничего не вставляет при глобальном выключении', async () => {
    setSettings({ enabled: false });
    await cosmetic.handleCosmeticRequest(sender());
    expect(mock.chrome.scripting.insertCSS).not.toHaveBeenCalled();
  });

  it('ничего не вставляет на сайте из белого списка — и во фреймах этого сайта', async () => {
    setSettings({ allowlist: ['example.com'] });
    await cosmetic.handleCosmeticRequest(sender());
    await cosmetic.handleCosmeticRequest(
      sender({ frameId: 3, url: 'https://ads.adnet.com/frame', documentId: 'doc-2' }),
    );
    expect(mock.chrome.scripting.insertCSS).not.toHaveBeenCalled();
  });

  const adFrame = { frameId: 3, url: 'https://ads.adnet.com/frame', documentId: 'doc-2' };

  it('режим «selected»: на невключённом сайте ничего не вставляется, в том числе во фреймах', async () => {
    setSettings({ mode: 'selected', sites: ['other.org'] });
    await cosmetic.handleCosmeticRequest(sender());
    await cosmetic.handleCosmeticRequest(sender(adFrame));
    expect(mock.chrome.scripting.insertCSS).not.toHaveBeenCalled();
  });

  it('режим «selected»: на включённом сайте — и страница, и фрейм другого сайта на ней', async () => {
    const frame = adFrame;
    // Запись example.com покрывает www.example.com.
    setSettings({ mode: 'selected', sites: ['example.com'] });
    await cosmetic.handleCosmeticRequest(sender());
    const pageCalls = mock.chrome.scripting.insertCSS.mock.calls.length;
    expect(pageCalls).toBe(2);
    await cosmetic.handleCosmeticRequest(sender(frame));
    expect(mock.chrome.scripting.insertCSS.mock.calls.length).toBeGreaterThan(pageCalls);
    // Включённый сайт во фрейме чужой вкладки не обрабатывается: решает сайт вкладки.
    mock.chrome.scripting.insertCSS.mockClear();
    await cosmetic.handleCosmeticRequest(
      sender({ frameId: 4, tab: { id: 7, url: 'https://other.net/' } as chrome.tabs.Tab }),
    );
    expect(mock.chrome.scripting.insertCSS).not.toHaveBeenCalled();
  });

  it('страница, загруженная заранее (пререндер): решает её сайт, а не адрес вкладки', async () => {
    // Во вкладке ещё показана другая страница; frameId главного фрейма пререндера не нулевой.
    const prerendered = {
      frameId: 9,
      documentLifecycle: 'prerender' as const,
      tab: { id: 7, url: 'https://other.org/' } as chrome.tabs.Tab,
    };
    setSettings({ mode: 'selected', sites: ['example.com'] });
    await cosmetic.handleCosmeticRequest(sender(prerendered));
    expect(mock.chrome.scripting.insertCSS).toHaveBeenCalledTimes(2);
    // Фрейм чужого сайта внутри такой страницы: сайт страницы сообщает content script.
    await cosmetic.handleCosmeticRequest(
      sender({ ...prerendered, ...adFrame }),
      undefined,
      'www.example.com',
    );
    expect(mock.chrome.scripting.insertCSS.mock.calls.length).toBeGreaterThan(2);
  });

  it('пререндер невключённого сайта из вкладки включённого — ничего не вставляется', async () => {
    setSettings({ mode: 'selected', sites: ['other.org'] });
    await cosmetic.handleCosmeticRequest(
      sender({
        frameId: 9,
        documentLifecycle: 'prerender',
        tab: { id: 7, url: 'https://other.org/' } as chrome.tabs.Tab,
      }),
    );
    expect(mock.chrome.scripting.insertCSS).not.toHaveBeenCalled();
  });

  it('для фрейма about:blank использует origin документа', async () => {
    await cosmetic.handleCosmeticRequest(
      sender({ frameId: 2, url: 'about:blank', origin: 'https://www.example.com' }),
    );
    expect(mock.chrome.scripting.insertCSS).toHaveBeenCalledTimes(2);
  });

  it('игнорирует запросы без вкладки или документа', async () => {
    await cosmetic.handleCosmeticRequest({ id: 'test-extension-id', url: 'https://a.com/' });
    const { documentId, ...withoutDocument } = sender();
    await cosmetic.handleCosmeticRequest(withoutDocument);
    expect(mock.chrome.scripting.insertCSS).not.toHaveBeenCalled();
  });
});

describe('стили и процедурные фильтры', () => {
  const sender = (): chrome.runtime.MessageSender => ({
    id: 'test-extension-id',
    url: 'https://styled.com/',
    frameId: 0,
    documentId: 'doc-9',
    tab: { id: 9, url: 'https://styled.com/' } as chrome.tabs.Tab,
  });

  it('стили — в CSS страницы, процедурные — content script, исключение #@# действует', async () => {
    const plan = await cosmetic.planCosmetics('styled.com', null, ALL);
    expect(plan?.css).toContain('.sticky{top:0!important}');
    expect(plan?.procedural.map((f) => [f.selector, f.action[0]])).toEqual([
      ['.promo', 'style'],
      ['div', 'hide'],
    ]);
  });

  it('CSS маркера вставляется только с корректным токеном', async () => {
    const response = await cosmetic.handleCosmeticRequest(sender(), 'rvvabcdefgh12');
    expect(response.procedural).toHaveLength(2);
    const css = mock.chrome.scripting.insertCSS.mock.calls
      .map(([injection]) => injection.css ?? '')
      .join('');
    expect(css).toContain('[rvvabcdefgh12~="h"]{display:none!important}');
    expect(css).toContain('[rvvabcdefgh12~="s0"]{opacity:0!important}');

    mock.chrome.scripting.insertCSS.mockClear();
    const bad = await cosmetic.handleCosmeticRequest(sender(), 'x"]{}*{display:none');
    expect(bad.procedural).toEqual([]);
    const cssBad = mock.chrome.scripting.insertCSS.mock.calls
      .map(([injection]) => injection.css ?? '')
      .join('');
    expect(cssBad).not.toContain('~="h"]');
  });
});
