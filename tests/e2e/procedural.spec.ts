import { displayOf, expect, test } from './helpers/extension.ts';

test.describe('процедурная косметика и стили', () => {
  test('скрытие по тексту, :upward, :remove, :xpath, вложенный :has, стили, AdGuard', async ({
    extension,
    server,
  }) => {
    const page = await extension.context.newPage();
    await page.goto(`${server.origin('procedural.localhost')}/procedural.html`);
    const style = (selector: string, property: string) =>
      page.$eval(selector, (el, prop) => getComputedStyle(el).getPropertyValue(prop), property);
    const exists = (selector: string) => page.$(selector).then((el) => el !== null);

    await expect.poll(() => displayOf(page, '#card-ad')).toBe('none');
    expect(await displayOf(page, '#card-ok')).not.toBe('none');
    // :upward(2) от .label — это #wrap.
    expect(await displayOf(page, '#wrap')).toBe('none');
    expect(await exists('#ad-box')).toBe(false);
    expect(await displayOf(page, '#xsec')).toBe('none');
    expect(await displayOf(page, '#feed-ad')).toBe('none');
    expect(await displayOf(page, '#feed-ok')).not.toBe('none');
    // ABP :-abp-has → родной :has, AdGuard #$# и #$?# { remove: true; }.
    expect(await displayOf(page, '#old')).toBe('none');
    expect(await style('#sticky', 'position')).toBe('static');
    expect(await exists('#banner-buy')).toBe(false);
    expect(await exists('#banner-ok')).toBe(true);
    // :style() с процедурным и обычным селектором.
    expect(await style('#promo', 'opacity')).toBe('0.5');
    // Исключение #@# снимает процедурный фильтр.
    expect(await displayOf(page, '#excepted')).not.toBe('none');
    // Элемент, добавленный позже, скрывается при пересчёте (MutationObserver).
    await expect.poll(() => exists('#late')).toBe(true);
    await expect.poll(() => displayOf(page, '#late')).toBe('none');
  });

  test('на сайте из белого списка процедурные фильтры не работают', async ({
    extension,
    server,
  }) => {
    await extension.rpc({ type: 'allowSite', host: 'procedural.localhost' });
    const page = await extension.context.newPage();
    await page.goto(`${server.origin('procedural.localhost')}/procedural.html`);
    await page.waitForTimeout(500);
    expect(await displayOf(page, '#card-ad')).not.toBe('none');
    expect(await page.$('#ad-box')).not.toBeNull();
  });
});
