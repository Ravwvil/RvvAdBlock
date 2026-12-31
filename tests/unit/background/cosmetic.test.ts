import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as CosmeticModule from '../../../src/background/cosmetic.ts';
import { COSMETIC_SIMPLE_PATH } from '../../../src/shared/cosmetic-format.ts';
import { hideMode, isPathMessage } from '../../../src/shared/cosmetic-path.ts';
import { FILTER_LIST_IDS, type FilterListId } from '../../../src/shared/filter-lists.ts';
import { defaultSettings, SETTINGS_KEY, type Settings } from '../../../src/shared/settings.ts';
import { installChromeMock, servePackageFiles, type ChromeMock } from '../helpers/chrome-mock.ts';
import { cosmeticFiles } from '../helpers/cosmetic.ts';

const LISTS: Record<FilterListId, string> = {
  easylist: [
    // Простые общие селекторы («.class», «#id») применяются по обзору страницы…
    '##.ad-generic',
    '##.ad-excepted',
    'nice.com#@#.ad-excepted',
    '~sub.example.com##.ad-not-on-sub',
    '~sub.example.com##.ad-two-lists',
    '##.AdBox',
    // …остальные — файлом и строкой CSS.
    '##div[data-ad]',
    '##a[href*="adclick"]',
    'nice.com#@#a[href*="adclick"]',
    'example.com##.ad-specific',
    'google.*##.ad-entity',
    'mail.yandex.*##.ad-sub-entity',
    '@@||upvid.*^$ghide',
    'upvid.*##.ad-specific-upvid',
    '@@||nohide.com^$elemhide',
    '@@||nogeneric.com^$generichide',
    'nogeneric.com##.ad-specific-nogeneric',
    // Выражение вместо домена: uBO и AdGuard.
    '/^www\\.mirror[a-z0-9-]+\\.xyz$/##.ad-pattern',
    '[$domain=/mirror\\d+/]##.ad-pattern-adg',
    '/mirror77/#@#.ad-pattern-adg',
  ].join('\n'),
  easyprivacy: '',
  ruadlist: '##.ad-ru\n##.ad-two-lists\n##[data-ru-ad]\nexample.com##.ad-ru-specific',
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
  adguardbase: '##.ad-generic\n##.ad-base-only\n##div[data-ad]\n##[data-base-only]',
  rvvadblock: '',
};

let mock: ChromeMock;
let cosmetic: typeof CosmeticModule;

beforeEach(async () => {
  mock = await installChromeMock();
  mock.state.storage[SETTINGS_KEY] = { ...defaultSettings(), mode: 'all' };
  servePackageFiles(cosmeticFiles(LISTS));
  cosmetic = await import('../../../src/background/cosmetic.ts');
});

const ALL: FilterListId[] = [...FILTER_LIST_IDS];

describe('planCosmetics', () => {
  it('для списка без доменных записей не запрашивает ни один шард', async () => {
    const plan = await cosmetic.planCosmetics('www.example.com', null, ['adguardbase']);
    expect(plan?.files).toEqual(['cosmetic/adguardbase.generic.css']);
    expect(fetch).not.toHaveBeenCalledWith(expect.stringContaining('/cosmetic/adguardbase/'));
  });

  it('собирает общий CSS один раз для разных хостов без доменных правил', async () => {
    const format = await import('../../../src/shared/cosmetic-format.ts');
    const hideCss = vi.spyOn(format, 'hideCss');
    try {
      const first = await cosmetic.planCosmetics('one.test', null, ALL);
      expect(first?.css).toBe('a[href*="adclick"]{display:none!important}\n');
      expect(await cosmetic.planCosmetics('two.test', null, [...ALL])).toEqual(first);
      expect(hideCss).toHaveBeenCalledTimes(1);
    } finally {
      hideCss.mockRestore();
    }
  });

  it('не применяет сохранённый CSS при исключении, $generichide или смене списков', async () => {
    const first = await cosmetic.planCosmetics('one.test', null, ALL);
    expect((await cosmetic.planCosmetics('nice.com', null, ALL))?.css).toBe('');
    expect((await cosmetic.planCosmetics('one.test', 'nogeneric.com', ALL))?.css).toBe('');
    expect((await cosmetic.planCosmetics('one.test', null, ['ruadlist']))?.css).toBe('');
    expect(await cosmetic.planCosmetics('one.test', null, ALL)).toEqual(first);
  });

  it('общие файлы списков и доменные селекторы', async () => {
    const plan = await cosmetic.planCosmetics('www.example.com', 'www.example.com', ALL);
    expect(plan?.files).toEqual([
      'cosmetic/easylist.generic.css',
      'cosmetic/ruadlist.generic.css',
      'cosmetic/adguardbase.generic.without-easylist.css',
    ]);
    // Простых общих селекторов («.ad-generic», «.ad-excepted») здесь нет: они — по обзору страницы.
    expect(plan?.css).toBe(
      [
        '.ad-ru-specific{display:none!important}',
        '.ad-specific{display:none!important}',
        'a[href*="adclick"]{display:none!important}',
        '',
      ].join('\n'),
    );
  });

  it('исключение по домену снимает непростой общий селектор', async () => {
    expect((await cosmetic.planCosmetics('nice.com', null, ALL))?.css).toBe('');
    expect((await cosmetic.planCosmetics('sub.example.com', null, ALL))?.css).toContain(
      '.ad-specific',
    );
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

  it('выражение вместо домена сверяется с хостом документа', async () => {
    const css = async (host: string): Promise<string> =>
      (await cosmetic.planCosmetics(host, null, ALL))?.css ?? '';
    expect(await css('www.mirror5.xyz')).toContain('.ad-pattern{');
    expect(await css('www.mirror5.xyz')).toContain('.ad-pattern-adg{');
    // «^www\\.» — без поддомена правило uBO не действует, правило AdGuard без привязки — действует.
    expect(await css('mirror5.xyz')).not.toContain('.ad-pattern{');
    expect(await css('mirror5.xyz')).toContain('.ad-pattern-adg{');
    // Исключение «/mirror77/#@#…».
    expect(await css('www.mirror77.xyz')).not.toContain('.ad-pattern-adg{');
    expect(await css('www.mirror77.xyz')).toContain('.ad-pattern{');
    expect(await css('example.com')).not.toContain('.ad-pattern');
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

  it('учитывает только префиксы включённых списков, приоритет у полного исключения', async () => {
    servePackageFiles(
      cosmeticFiles({
        easylist: '@@||example.com/shop/$generichide',
        ruadlist: '@@||example.com/shop/private/$elemhide',
      }),
    );
    const token = 'rvv12345678';
    const { paths } = await cosmetic.handleCosmeticRequest(sender(), token);
    const rules = paths!.own;
    expect(hideMode(rules, '/Shop/example')).toBe('specific');
    expect(hideMode(rules, '/shop/private/1')).toBe('none');
    expect(hideMode(rules, '/shopper/')).toBe('all');
    expect(hideMode(rules, '/shop/', 'none')).toBe('none');
    expect(hideMode(rules, '/news/', 'specific')).toBe('specific');
    const { saveSettings } = await import('../../../src/background/settings-store.ts');
    await saveSettings({
      ...defaultSettings(),
      mode: 'all',
      rulesets: { ...defaultSettings().rulesets, easylist: false, ruadlist: false },
    });
    expect((await cosmetic.handleCosmeticRequest(sender(), token)).paths).toBeUndefined();
  });

  it('игнорирует подмену CSS-маркера и неизвестный режим', async () => {
    servePackageFiles(cosmeticFiles({ easylist: '@@||example.com/shop/$elemhide\n##.ad' }));
    const token = 'invalid]{}';
    await cosmetic.handleCosmeticRequest(sender(), token);
    expect(await cosmetic.handleSurveyRequest(sender(), ['.ad'], false, undefined, token)).toEqual({
      stop: true,
    });
    expect(mock.chrome.scripting.insertCSS).not.toHaveBeenCalled();
    expect(isPathMessage({ type: 'cosmetic:path', mode: 'specific' })).toBe(true);
    expect(isPathMessage({ type: 'cosmetic:path', mode: 'unknown' })).toBe(false);
    expect(isPathMessage({ type: 'cosmetic:survey', mode: 'none' })).toBe(false);
  });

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

describe('handleSurveyRequest: простые общие селекторы по содержимому страницы', () => {
  const sender = (host = 'www.example.com'): chrome.runtime.MessageSender => ({
    id: 'test-extension-id',
    url: `https://${host}/page`,
    frameId: 0,
    documentId: 'doc-1',
    tab: { id: 7, url: `https://${host}/page` } as chrome.tabs.Tab,
  });
  // Через хранилище, а не напрямую: по событию изменения service worker сбрасывает кэш настроек.
  const setSettings = (patch: Partial<Settings>): Promise<void> =>
    mock.chrome.storage.local.set({
      [SETTINGS_KEY]: { ...defaultSettings(), mode: 'all', ...patch },
    });
  const without = (...off: FilterListId[]): Settings['rulesets'] => ({
    ...defaultSettings().rulesets,
    ...Object.fromEntries(off.map((id) => [id, false])),
  });
  /** CSS, вставленный за время вызова; null — вставки не было. */
  async function survey(
    tokens: string[],
    from = sender(),
    quirks = false,
  ): Promise<{ css: string | null; response: unknown }> {
    mock.chrome.scripting.insertCSS.mockClear();
    const response = await cosmetic.handleSurveyRequest(from, tokens, quirks);
    const calls = mock.chrome.scripting.insertCSS.mock.calls.map(([injection]) => injection);
    expect(calls.length).toBeLessThanOrEqual(1);
    return { css: calls[0]?.css ?? null, response };
  }
  const hide = (...selectors: string[]): string =>
    selectors.map((selector) => `${selector}{display:none!important}\n`).join('');

  it('вставляет селекторы только для class и id, которые есть на странице', async () => {
    mock.chrome.scripting.insertCSS.mockClear();
    const response = await cosmetic.handleSurveyRequest(
      sender(),
      ['.content', '.ad-ru', '#header', '.ad-generic', '#ad-generic'],
      false,
    );
    expect(response).toEqual({});
    expect(mock.chrome.scripting.insertCSS.mock.calls.map(([injection]) => injection)).toEqual([
      {
        target: { tabId: 7, documentIds: ['doc-1'] },
        css: hide('.ad-generic', '.ad-ru'),
        origin: 'USER',
      },
    ]);
  });

  it('ничего не подошло — ничего не вставляется, обзор продолжается', async () => {
    expect(await survey(['.content', '#header', '.ad-specific'])).toEqual({
      css: null,
      response: {},
    });
    expect(await survey([])).toEqual({ css: null, response: {} });
  });

  it('текст со страницы в CSS не попадает: вставляются только селекторы из таблицы', async () => {
    const { css } = await survey(['.x{}*{display:none}', '.ad-generic', '.ad-generic ,body']);
    expect(css).toBe(hide('.ad-generic'));
  });

  it('исключение #@# для сайта снимает селектор', async () => {
    expect((await survey(['.ad-excepted', '.ad-generic'])).css).toBe(
      hide('.ad-excepted', '.ad-generic'),
    );
    expect((await survey(['.ad-excepted', '.ad-generic'], sender('nice.com'))).css).toBe(
      hide('.ad-generic'),
    );
    expect((await survey(['.ad-excepted'], sender('www.nice.com'))).css).toBeNull();
  });

  it('«~поддомен» действует только на правило своего списка', async () => {
    expect((await survey(['.ad-not-on-sub'])).css).toBe(hide('.ad-not-on-sub'));
    expect((await survey(['.ad-not-on-sub'], sender('sub.example.com'))).css).toBeNull();
    // Тот же селектор без исключения есть в RU AdList — он и скрывает.
    expect((await survey(['.ad-two-lists'], sender('sub.example.com'))).css).toBe(
      hide('.ad-two-lists'),
    );
    await setSettings({ rulesets: without('ruadlist') });
    expect((await survey(['.ad-two-lists'], sender('sub.example.com'))).css).toBeNull();
    expect((await survey(['.ad-two-lists'])).css).toBe(hide('.ad-two-lists'));
  });

  it('учитывает только включённые списки', async () => {
    // «.ad-generic» есть в EasyList и AdGuard Base, «.ad-base-only» — только во втором.
    await setSettings({ rulesets: without('easylist') });
    expect((await survey(['.ad-generic', '.ad-base-only', '.AdBox'])).css).toBe(
      hide('.ad-base-only', '.ad-generic'),
    );
    await setSettings({ rulesets: without('easylist', 'adguardbase') });
    expect((await survey(['.ad-generic', '.ad-base-only'])).css).toBeNull();
  });

  it('режим совместимости: class и id сравниваются без учёта регистра', async () => {
    expect((await survey(['.adbox'])).css).toBeNull();
    expect((await survey(['.AdBox'])).css).toBe(hide('.AdBox'));
    // Content script присылает нижний регистр; селектор вставляется как в списке.
    expect((await survey(['.adbox', '.ad-generic'], sender(), true)).css).toBe(
      hide('.AdBox', '.ad-generic'),
    );
  });

  it('общие селекторы на странице не применяются — content script может прекратить обзор', async () => {
    const stop = { css: null, response: { stop: true } };
    expect(await survey(['.ad-generic'], sender('nogeneric.com'))).toEqual(stop);
    expect(await survey(['.ad-generic'], sender('www.upvid.co'))).toEqual(stop);
    expect(await survey(['.ad-generic'], sender('nohide.com'))).toEqual(stop);
    await setSettings({ allowlist: ['example.com'] });
    expect(await survey(['.ad-generic'])).toEqual(stop);
    await setSettings({ mode: 'selected', sites: ['other.org'] });
    expect(await survey(['.ad-generic'])).toEqual(stop);
    await setSettings({ enabled: false });
    expect(await survey(['.ad-generic'])).toEqual(stop);
    await setSettings({});
    expect(
      await survey(['.ad-generic'], { id: 'test-extension-id', url: 'https://a.com/' }),
    ).toEqual(stop);
  });

  it('фрейм другого сайта: решает сайт вкладки, исключения — по хосту фрейма', async () => {
    const frame = {
      ...sender(),
      frameId: 3,
      url: 'https://nice.com/frame',
      documentId: 'doc-2',
    };
    await setSettings({ mode: 'selected', sites: ['example.com'] });
    mock.chrome.scripting.insertCSS.mockClear();
    await cosmetic.handleSurveyRequest(frame, ['.ad-generic', '.ad-excepted'], false);
    expect(mock.chrome.scripting.insertCSS.mock.calls.map(([injection]) => injection)).toEqual([
      {
        target: { tabId: 7, documentIds: ['doc-2'] },
        css: hide('.ad-generic'),
        origin: 'USER',
      },
    ]);
  });

  it('документ исчез, пока шёл обзор, — это не ошибка', async () => {
    mock.chrome.scripting.insertCSS.mockRejectedValueOnce(new Error('No document with id'));
    expect(await cosmetic.handleSurveyRequest(sender(), ['.ad-generic'], false)).toEqual({});
  });

  it('таблица загружается один раз', async () => {
    await survey(['.ad-generic']);
    await survey(['.ad-ru']);
    await survey(['.adbox'], sender(), true);
    expect(
      vi
        .mocked(fetch)
        .mock.calls.filter(
          ([url]) => typeof url === 'string' && url.endsWith(COSMETIC_SIMPLE_PATH),
        ),
    ).toHaveLength(1);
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
