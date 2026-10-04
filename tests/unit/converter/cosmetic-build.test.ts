import { describe, expect, it } from 'vitest';
import { compileList } from '../../../src/converter/compile.ts';
import {
  buildCosmetic,
  genericCssText,
  GENERIC_GROUP_SIZE,
  type CosmeticInput,
} from '../../../src/converter/cosmetic-build.ts';
import {
  genericFilesFor,
  shardIndex,
  type CosmeticMeta,
  type Shard,
} from '../../../src/shared/cosmetic-format.ts';
import type { FilterListId } from '../../../src/shared/filter-lists.ts';

function input(id: FilterListId, text: string): CosmeticInput {
  const compiled = compileList(text);
  return { id, filters: compiled.cosmetic, hostExceptions: compiled.hostExceptions };
}

/** Запись для домена из нужного шарда. */
function entry(shards: readonly Shard[] | undefined, domain: string) {
  return shards?.[shardIndex(domain, shards.length)]?.[domain];
}

describe('buildCosmetic', () => {
  it('общие селекторы без исключений попадают в CSS-файл списка', () => {
    const out = buildCosmetic([input('easylist', '##.ad\n###banner\n##.ad')]);
    expect(out.meta.lists.easylist).toEqual({
      genericFile: 'cosmetic/easylist.generic.css',
      conditional: [],
    });
    expect(out.genericCss.get('easylist')).toBe('#banner,\n.ad{display:none!important}\n');
    expect(out.stats.get('easylist')).toMatchObject({ generic: 2, conditional: 0 });
  });

  it('список, наполовину повторяющий предыдущий, получает ещё и файл без повторов', () => {
    const out = buildCosmetic([
      input('easylist', '##.a\n##.b\n##.c'),
      input('ruadlist', '##.a\n##.ru-1\n##.ru-2'),
      input('adguardbase', '##.a\n##.b\n##.base-only'),
    ]);
    // Полный файл остаётся: он нужен, когда EasyList выключен.
    expect(out.genericCss.get('adguardbase')).toBe(
      '.a,\n.b,\n.base-only{display:none!important}\n',
    );
    expect(out.meta.lists.adguardbase.genericWithout).toEqual({
      list: 'easylist',
      file: 'cosmetic/adguardbase.generic.without-easylist.css',
    });
    expect(out.genericWithoutCss.get('adguardbase')).toBe('.base-only{display:none!important}\n');
    expect(out.stats.get('adguardbase')).toMatchObject({ generic: 3, genericShared: 2 });
    // Меньше половины повторов — отдельный файл не нужен.
    expect(out.meta.lists.ruadlist.genericWithout).toBeUndefined();
    expect(out.stats.get('ruadlist')).toMatchObject({ genericShared: 0 });
    // Сравнение только с предыдущими списками: EasyList никому не «уступает».
    expect(out.meta.lists.easylist.genericWithout).toBeUndefined();
    expect([...out.genericWithoutCss.keys()]).toEqual(['adguardbase']);
  });

  it('список целиком из повторов: без повторов вставлять нечего', () => {
    const out = buildCosmetic([input('easylist', '##.a\n##.b'), input('adguardbase', '##.b')]);
    expect(out.meta.lists.adguardbase.genericWithout).toEqual({ list: 'easylist', file: null });
    expect(out.genericWithoutCss.has('adguardbase')).toBe(false);
    // Условные селекторы (с исключениями) в сравнении не участвуют: они идут не через файл.
    const conditional = buildCosmetic([
      input('easylist', '##.a\nsite.com#@#.a'),
      input('adguardbase', '##.a'),
    ]);
    expect(conditional.meta.lists.adguardbase.genericWithout).toBeUndefined();
  });

  it('из нескольких предыдущих списков выбирается тот, с кем повторов больше', () => {
    const out = buildCosmetic([
      input('easylist', '##.a\n##.b'),
      input('ruadlist', '##.a\n##.b\n##.c\n##.ru'),
      input('adguardbase', '##.a\n##.b\n##.c\n##.own'),
    ]);
    expect(out.meta.lists.adguardbase.genericWithout?.list).toBe('ruadlist');
    expect(out.genericWithoutCss.get('adguardbase')).toBe('.own{display:none!important}\n');
  });

  it('файл без повторов вставляется, только когда включён и список с этими селекторами', () => {
    const { meta } = buildCosmetic([
      input('easylist', '##.a\n##.b'),
      input('ruadlist', '##.ru'),
      input('ublock', '##.b'),
      input('adguardbase', '##.a\n##.b\n##.own'),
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
    const out = buildCosmetic([input('easylist', '##.ad\n##.promo\nexample.com#@#.ad')]);
    expect(out.meta.lists.easylist.conditional).toEqual(['.ad']);
    expect(out.genericCss.get('easylist')).toBe('.promo{display:none!important}\n');
    expect(entry(out.shards.get('easylist'), 'example.com')).toEqual({ x: ['.ad'] });
  });

  it('«~domain##selector» — условный общий селектор с исключением', () => {
    const out = buildCosmetic([input('easylist', '~example.com##.ad')]);
    expect(out.meta.lists.easylist.conditional).toEqual(['.ad']);
    expect(out.meta.lists.easylist.genericFile).toBeNull();
    expect(entry(out.shards.get('easylist'), 'example.com')).toEqual({ x: ['.ad'] });
  });

  it('безусловный общий фильтр перекрывает условный с тем же селектором', () => {
    const out = buildCosmetic([input('easylist', '##.ad\n~example.com##.ad')]);
    expect(out.meta.lists.easylist.conditional).toEqual([]);
    expect(out.genericCss.get('easylist')).toContain('.ad');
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
    expect(out.stats.get('ruadlist')).toMatchObject({
      specificDomains: 3,
      specificEntries: 4,
      exceptionEntries: 1,
    });
  });

  it('глобальное исключение #@# без доменов отключает селектор везде', () => {
    const out = buildCosmetic([input('easylist', '##.ad\na.com##.ad\n#@#.ad')]);
    expect(out.genericCss.get('easylist')).toBe('');
    expect(out.meta.lists.easylist.genericFile).toBeNull();
    expect(entry(out.shards.get('easylist'), 'a.com')).toBeUndefined();
    expect(out.stats.get('easylist')?.globallyExcepted).toBe(2);
  });

  it('исключение из одного списка действует на селекторы другого', () => {
    const out = buildCosmetic([
      input('easylist', '##.ad\nshop.com##.promo'),
      input('ruadlist', 'shop.com#@#.ad\nshop.com#@#.promo\nshop.com#@#.unrelated'),
    ]);
    expect(out.meta.lists.easylist.conditional).toEqual(['.ad']);
    expect(entry(out.shards.get('easylist'), 'shop.com')).toEqual({
      h: ['.promo'],
      x: ['.ad', '.promo'],
    });
    // Исключения для селекторов, которых нет в списке, в его шарды не попадают.
    expect(entry(out.shards.get('ruadlist'), 'shop.com')).toBeUndefined();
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
