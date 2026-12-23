import { describe, expect, it } from 'vitest';
import { compileList } from '../../../src/converter/compile.ts';
import {
  buildCosmetic,
  genericCssText,
  GENERIC_GROUP_SIZE,
  type CosmeticInput,
} from '../../../src/converter/cosmetic-build.ts';
import {
  buildDomainIndex,
  cosmeticHash,
  genericFilesFor,
  isSimpleSelector,
  matchSimple,
  mayHaveDomain,
  prepareSimpleIndex,
  shardIndex,
  type CosmeticMeta,
  type Shard,
} from '../../../src/shared/cosmetic-format.ts';
import type { FilterListId } from '../../../src/shared/filter-lists.ts';
import { SURVEY_MAX_TOKEN_LENGTH } from '../../../src/shared/messages.ts';

function input(id: FilterListId, text: string): CosmeticInput {
  const compiled = compileList(text);
  return { id, filters: compiled.cosmetic, hostExceptions: compiled.hostExceptions };
}

/** Запись для домена из нужного шарда. */
function entry(shards: readonly Shard[] | undefined, domain: string) {
  return shards?.[shardIndex(domain, shards.length)]?.[domain];
}

describe('индекс доменов', () => {
  it('пустой список не требует чтения шардов', () => {
    expect(mayHaveDomain(buildDomainIndex([]), cosmeticHash('site.com'))).toBe(false);
  });

  it('после записи в JSON находит каждый ключ, включая entity и выражения', () => {
    const keys = [
      'a.*',
      '/mirror[0-9]/',
      ...Array.from({ length: 10_000 }, (_, i) => `host${i}.test`),
    ];
    const index = JSON.parse(JSON.stringify(buildDomainIndex(keys))) as number[];
    expect(keys.filter((key) => !mayHaveDomain(index, cosmeticHash(key)))).toEqual([]);
    const extras = keys.filter((key) => mayHaveDomain(index, cosmeticHash('other.' + key)));
    expect(extras.length).toBeLessThan(keys.length / 20);
  });
});

describe('isSimpleSelector', () => {
  it('один класс или один id без экранирования', () => {
    for (const selector of ['.ad', '#banner', '.ad-box_2', '#-x', '._a', '.AdBox']) {
      expect(isSimpleSelector(selector), selector).toBe(true);
    }
    for (const selector of [
      'div',
      'div.ad',
      '.a.b',
      '.a .b',
      '.a,.b',
      '.a:hover',
      '[class="ad"]',
      '#a>b',
      '.1a',
      '.--a',
      '.a\\:b',
      '.реклама',
      '.',
      '',
    ]) {
      expect(isSimpleSelector(selector), selector).toBe(false);
    }
  });

  it('длиннее, чем сообщает content script, — не простой', () => {
    expect(isSimpleSelector(`.${'a'.repeat(SURVEY_MAX_TOKEN_LENGTH - 1)}`)).toBe(true);
    expect(isSimpleSelector(`.${'a'.repeat(SURVEY_MAX_TOKEN_LENGTH)}`)).toBe(false);
  });
});

describe('buildCosmetic: простые общие селекторы', () => {
  it('уходят в общую таблицу, остальные — в CSS-файл списка', () => {
    const out = buildCosmetic([
      input('easylist', '##.ad\n###banner\n##.ad\n##div.ad\n##[data-banner]'),
    ]);
    expect(out.simple).toEqual({ lists: ['easylist'], groups: [[1, ['#banner', '.ad']]] });
    expect(out.meta.lists.easylist).toEqual({
      domainIndex: [],
      genericFile: 'cosmetic/easylist.generic.css',
      conditional: [],
    });
    expect(out.genericCss.get('easylist')).toBe('[data-banner],\ndiv.ad{display:none!important}\n');
    expect(out.stats.get('easylist')).toMatchObject({
      genericSimple: 2,
      generic: 2,
      conditional: 0,
    });
  });

  it('только простые селекторы — CSS-файла у списка нет', () => {
    const out = buildCosmetic([input('easylist', '##.ad')]);
    expect(out.meta.lists.easylist.genericFile).toBeNull();
    expect(out.genericCss.get('easylist')).toBe('');
  });

  it('маска — в каких списках есть селектор; бит по порядку списков', () => {
    const out = buildCosmetic([
      input('easylist', '##.a\n##.b'),
      input('ruadlist', ''),
      input('adguardbase', '##.b\n##.c\n###c'),
    ]);
    expect(out.simple).toEqual({
      lists: ['easylist', 'ruadlist', 'adguardbase'],
      groups: [
        [1, ['.a']],
        [4, ['#c', '.c']],
        [5, ['.b']],
      ],
    });
  });

  it('с исключениями на доменах — тоже в таблице, исключения остаются в шардах', () => {
    const out = buildCosmetic([
      input('easylist', '##.ad\nexample.com#@#.ad\n~sub.shop.com##.promo'),
      input('ruadlist', '##.ad'),
    ]);
    expect(out.simple.groups).toEqual([
      [1, ['.promo']],
      [3, ['.ad']],
    ]);
    expect(out.meta.lists.easylist.conditional).toEqual([]);
    expect(entry(out.shards.get('easylist'), 'example.com')).toEqual({ x: ['.ad'] });
    expect(entry(out.shards.get('easylist'), 'sub.shop.com')).toEqual({ x: ['.promo'] });
    // Исключение #@# действует между списками, «~домен» — только на своё правило.
    expect(entry(out.shards.get('ruadlist'), 'example.com')).toEqual({ x: ['.ad'] });
    expect(entry(out.shards.get('ruadlist'), 'sub.shop.com')).toBeUndefined();
  });

  it('глобальное исключение убирает селектор и из таблицы', () => {
    const out = buildCosmetic([input('easylist', '##.ad\n#@#.ad')]);
    expect(out.simple.groups).toEqual([]);
  });
});

describe('matchSimple', () => {
  const { simple } = buildCosmetic([
    input('easylist', '##.ad\n##.AdBox\n###top'),
    input('ruadlist', '##.ad\n##.ru'),
    input('ublock', '##.adbox'),
  ]);
  const index = () => prepareSimpleIndex(simple);

  it('селекторы включённых списков, чьи class и id есть на странице', () => {
    const all: FilterListId[] = ['easylist', 'ruadlist', 'ublock'];
    expect([...matchSimple(index(), ['.ad', '.none', '#top', '#ad', '.ru'], all, false)]).toEqual([
      ['.ad', 3],
      ['#top', 1],
      ['.ru', 2],
    ]);
    // Маска — только включённые списки; селектор выключенного списка не находится.
    expect([...matchSimple(index(), ['.ad', '.ru', '#top'], ['easylist'], false)]).toEqual([
      ['.ad', 1],
      ['#top', 1],
    ]);
    expect(matchSimple(index(), ['.ad'], [], false).size).toBe(0);
    // Списка нет в таблице — он ничего не даёт.
    expect(matchSimple(index(), ['.ad'], ['adguardbase'], false).size).toBe(0);
  });

  it('регистр важен, кроме страниц в режиме совместимости', () => {
    const all: FilterListId[] = ['easylist', 'ruadlist', 'ublock'];
    expect([...matchSimple(index(), ['.adbox', '.AD'], all, false)]).toEqual([['.adbox', 4]]);
    // В режиме совместимости content script присылает нижний регистр: подходят все варианты.
    expect([...matchSimple(index(), ['.adbox', '#top'], all, true)]).toEqual([
      ['.AdBox', 1],
      ['.adbox', 4],
      ['#top', 1],
    ]);
    expect([...matchSimple(index(), ['.adbox'], ['ublock'], true)]).toEqual([['.adbox', 4]]);
  });
});

describe('buildCosmetic', () => {
  it('список, наполовину повторяющий предыдущий, получает ещё и файл без повторов', () => {
    const out = buildCosmetic([
      input('easylist', '##[data-a]\n##[data-b]\n##[data-c]'),
      input('ruadlist', '##[data-a]\n##[data-ru-1]\n##[data-ru-2]'),
      input('adguardbase', '##[data-a]\n##[data-b]\n##[data-base-only]'),
    ]);
    // Полный файл остаётся: он нужен, когда EasyList выключен.
    expect(out.genericCss.get('adguardbase')).toBe(
      '[data-a],\n[data-b],\n[data-base-only]{display:none!important}\n',
    );
    expect(out.meta.lists.adguardbase.genericWithout).toEqual({
      list: 'easylist',
      file: 'cosmetic/adguardbase.generic.without-easylist.css',
    });
    expect(out.genericWithoutCss.get('adguardbase')).toBe(
      '[data-base-only]{display:none!important}\n',
    );
    expect(out.stats.get('adguardbase')).toMatchObject({ generic: 3, genericShared: 2 });
    // Меньше половины повторов — отдельный файл не нужен.
    expect(out.meta.lists.ruadlist.genericWithout).toBeUndefined();
    expect(out.stats.get('ruadlist')).toMatchObject({ genericShared: 0 });
    // Сравнение только с предыдущими списками: EasyList никому не «уступает».
    expect(out.meta.lists.easylist.genericWithout).toBeUndefined();
    expect([...out.genericWithoutCss.keys()]).toEqual(['adguardbase']);
  });

  it('список целиком из повторов: без повторов вставлять нечего', () => {
    const out = buildCosmetic([
      input('easylist', '##[data-a]\n##[data-b]'),
      input('adguardbase', '##[data-b]'),
    ]);
    expect(out.meta.lists.adguardbase.genericWithout).toEqual({ list: 'easylist', file: null });
    expect(out.genericWithoutCss.has('adguardbase')).toBe(false);
    // Условные селекторы (с исключениями) в сравнении не участвуют: они идут не через файл.
    const conditional = buildCosmetic([
      input('easylist', '##[data-a]\nsite.com#@#[data-a]'),
      input('adguardbase', '##[data-a]'),
    ]);
    expect(conditional.meta.lists.adguardbase.genericWithout).toBeUndefined();
    // Простые селекторы — тоже: они в общей таблице, а не в файлах.
    const simple = buildCosmetic([input('easylist', '##.a\n##.b'), input('adguardbase', '##.b')]);
    expect(simple.meta.lists.adguardbase.genericWithout).toBeUndefined();
  });

  it('из нескольких предыдущих списков выбирается тот, с кем повторов больше', () => {
    const out = buildCosmetic([
      input('easylist', '##[data-a]\n##[data-b]'),
      input('ruadlist', '##[data-a]\n##[data-b]\n##[data-c]\n##[data-ru]'),
      input('adguardbase', '##[data-a]\n##[data-b]\n##[data-c]\n##[data-own]'),
    ]);
    expect(out.meta.lists.adguardbase.genericWithout?.list).toBe('ruadlist');
    expect(out.genericWithoutCss.get('adguardbase')).toBe('[data-own]{display:none!important}\n');
  });

  it('файл без повторов вставляется, только когда включён и список с этими селекторами', () => {
    const { meta } = buildCosmetic([
      input('easylist', '##[data-a]\n##[data-b]'),
      input('ruadlist', '##[data-ru]'),
      input('ublock', '##[data-b]'),
      input('adguardbase', '##[data-a]\n##[data-b]\n##[data-own]'),
    ]);
    const full = 'cosmetic/adguardbase.generic.css';
    const without = 'cosmetic/adguardbase.generic.without-easylist.css';
    expect(genericFilesFor(meta, ['easylist', 'ruadlist', 'ublock', 'adguardbase'])).toEqual([
      'cosmetic/easylist.generic.css',
      'cosmetic/ruadlist.generic.css',
      // uBlock filters здесь целиком повторяет EasyList.
      without,
    ]);
    // EasyList выключен — селекторы берутся из полных файлов, ничего не теряется.
    expect(genericFilesFor(meta, ['ruadlist', 'ublock', 'adguardbase'])).toEqual([
      'cosmetic/ruadlist.generic.css',
      'cosmetic/ublock.generic.css',
      full,
    ]);
    expect(genericFilesFor(meta, ['adguardbase'])).toEqual([full]);
    expect(genericFilesFor(meta, [])).toEqual([]);
    // Списка нет в метаданных (старые данные) — он просто пропускается.
    expect(genericFilesFor({ lists: {} } as unknown as CosmeticMeta, ['easylist'])).toEqual([]);
  });

  it('общий селектор с исключением на домене становится условным', () => {
    const out = buildCosmetic([input('easylist', '##div.ad\n##div.promo\nexample.com#@#div.ad')]);
    expect(out.meta.lists.easylist.conditional).toEqual(['div.ad']);
    expect(out.genericCss.get('easylist')).toBe('div.promo{display:none!important}\n');
    expect(entry(out.shards.get('easylist'), 'example.com')).toEqual({ x: ['div.ad'] });
  });

  it('«~domain##selector» — условный общий селектор с исключением', () => {
    const out = buildCosmetic([input('easylist', '~example.com##div.ad')]);
    expect(out.meta.lists.easylist.conditional).toEqual(['div.ad']);
    expect(out.meta.lists.easylist.genericFile).toBeNull();
    expect(entry(out.shards.get('easylist'), 'example.com')).toEqual({ x: ['div.ad'] });
  });

  it('селектор с исключением на домене не становится безусловным', () => {
    // «##div.ad» и «~example.com##div.ad»: на example.com элемент скрывать нельзя, как в uBO.
    const out = buildCosmetic([input('easylist', '##div.ad\n~example.com##div.ad')]);
    expect(out.genericCss.get('easylist')).not.toContain('div.ad');
    expect(out.meta.lists.easylist.conditional).toEqual(['div.ad']);
    expect(entry(out.shards.get('easylist'), 'example.com')).toEqual({ x: ['div.ad'] });
  });

  it('исключение другого списка делает общий селектор условным — кроме домена исключения', () => {
    const out = buildCosmetic([
      input('easylist', '##div.ad\na.com##div.ad'),
      input('ruadlist', 'a.com#@#div.ad'),
    ]);
    expect(out.genericCss.get('easylist') ?? '').not.toContain('div.ad');
    expect(out.meta.lists.easylist.conditional).toEqual(['div.ad']);
    // На a.com — и скрытие (из a.com##div.ad), и исключение: при поиске исключение вычитается.
    expect(entry(out.shards.get('easylist'), 'a.com')).toEqual({ h: ['div.ad'], x: ['div.ad'] });
  });

  it('доменные селекторы и исключённые поддомены раскладываются по шардам', () => {
    const out = buildCosmetic([
      input('ruadlist', 'a.com,b.com,~sub.a.com##.banner\na.com##.side\ngoogle.*##.g'),
    ]);
    const shards = out.shards.get('ruadlist');
    expect(shards).toHaveLength(16);
    expect(entry(shards, 'a.com')).toEqual({ h: ['.banner', '.side'] });
    expect(entry(shards, 'b.com')).toEqual({ h: ['.banner'] });
    expect(entry(shards, 'sub.a.com')).toEqual({ x: ['.banner'] });
    expect(entry(shards, 'google.*')).toEqual({ h: ['.g'] });
    // Доменные селекторы в общую таблицу не попадают, даже простые.
    expect(out.simple.groups).toEqual([]);
    expect(out.stats.get('ruadlist')).toMatchObject({
      specificDomains: 3,
      specificEntries: 4,
      exceptionEntries: 1,
    });
  });

  it('глобальное исключение #@# без доменов отключает селектор везде', () => {
    const out = buildCosmetic([input('easylist', '##div.ad\na.com##div.ad\n#@#div.ad')]);
    expect(out.genericCss.get('easylist')).toBe('');
    expect(out.meta.lists.easylist.genericFile).toBeNull();
    expect(entry(out.shards.get('easylist'), 'a.com')).toBeUndefined();
    expect(out.stats.get('easylist')?.globallyExcepted).toBe(2);
  });

  it('исключение из одного списка действует на селекторы другого', () => {
    const out = buildCosmetic([
      input('easylist', '##div.ad\nshop.com##.promo'),
      input('ruadlist', 'shop.com#@#div.ad\nshop.com#@#.promo\nshop.com#@#.unrelated'),
    ]);
    expect(out.meta.lists.easylist.conditional).toEqual(['div.ad']);
    expect(entry(out.shards.get('easylist'), 'shop.com')).toEqual({
      h: ['.promo'],
      x: ['.promo', 'div.ad'],
    });
    // Исключения для селекторов, которых нет в списке, в его шарды не попадают.
    expect(entry(out.shards.get('ruadlist'), 'shop.com')).toBeUndefined();
  });

  it('ключи-выражения лежат в шардах как домены и перечислены в meta', () => {
    const out = buildCosmetic([
      input('easylist', '/^www\\.kino\\d+\\.com$/##.ad\n~/^m\\./##div.banner\na.com##.x'),
      input('ruadlist', '[$domain=/rezka/]##.promo\n/kino7/#@#.ad'),
    ]);
    expect(out.meta.patterns).toEqual([
      '/^m\\./',
      '/^www\\.kino\\d+\\.com$/',
      '/kino7/',
      '/rezka/',
    ]);
    expect(entry(out.shards.get('easylist'), '/^www\\.kino\\d+\\.com$/')).toEqual({ h: ['.ad'] });
    expect(entry(out.shards.get('easylist'), '/^m\\./')).toEqual({ x: ['div.banner'] });
    // Исключение из другого списка — к селектору этого.
    expect(entry(out.shards.get('easylist'), '/kino7/')).toEqual({ x: ['.ad'] });
    expect(entry(out.shards.get('ruadlist'), '/rezka/')).toEqual({ h: ['.promo'] });
    expect(out.meta.lists.easylist.conditional).toEqual(['div.banner']);
  });

  it('$elemhide, $generichide и $document попадают в meta', () => {
    const out = buildCosmetic([
      input('easylist', '@@||a.com^$elemhide\n@@||b.com^$generichide\n@@||c.com^$document\n##.ad'),
    ]);
    expect(out.meta.elemhide).toEqual(['a.com', 'c.com']);
    expect(out.meta.generichide).toEqual(['b.com']);
  });
});

describe('genericCssText', () => {
  it(`группирует по ${GENERIC_GROUP_SIZE} селекторов в правило`, () => {
    const selectors = Array.from({ length: GENERIC_GROUP_SIZE + 1 }, (_, i) => `.s${i}`);
    const css = genericCssText(selectors);
    expect(css.match(/\{display:none!important\}/g)).toHaveLength(2);
    expect(css.endsWith(`.s${GENERIC_GROUP_SIZE}{display:none!important}\n`)).toBe(true);
  });
});
