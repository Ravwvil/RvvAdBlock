import { describe, expect, it } from 'vitest';
import { compileList } from '../../../src/converter/compile.ts';
import {
  buildCosmetic,
  genericCssText,
  GENERIC_GROUP_SIZE,
  type CosmeticInput,
} from '../../../src/converter/cosmetic-build.ts';
import { shardIndex, type Shard } from '../../../src/shared/cosmetic-format.ts';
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
