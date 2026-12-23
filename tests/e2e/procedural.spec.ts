import { displayOf, expect, test } from './helpers/extension.ts';

test.describe('процедурная косметика и стили', () => {
  test(':watch-attr() без списка замечает установку и удаление атрибута', async ({
    extension,
    server,
  }) => {
    const page = await extension.context.newPage();
    await page.goto(`${server.origin('watch.localhost')}/procedural.html`);
    // Дожидаемся последней вставки элементов, после неё меняется только сам атрибут.
    await page.locator('#late').waitFor({ state: 'attached' });
    const card = page.locator('#card-ok');
    await card.evaluate((node) => node.setAttribute('data-sponsor', ''));
    await expect(card).toHaveCSS('display', 'none');
    await card.evaluate((node) => node.removeAttribute('data-sponsor'));
    await expect(card).not.toHaveCSS('display', 'none');
  });

  test('общий маркер остаётся, пока элемент скрывает хотя бы один фильтр', async ({
    extension,
    server,
  }) => {
    const page = await extension.context.newPage();
    await page.goto(`${server.origin('procedural.localhost')}/procedural.html`);
    await expect(page.locator('#late')).toHaveCSS('display', 'none');
    await page.evaluate(() => {
      const card = document.createElement('div');
      card.id = 'both';
      card.className = 'card late';
      card.textContent = 'Реклама';
      document.body.append(card);
    });
    await expect.poll(() => displayOf(page, '#both')).toBe('none');
    // Вторая карточка подтверждает, что наблюдатель уже обработал эту пачку изменений.
    await page.evaluate(() => {
      document.querySelector('#both')!.classList.remove('late');
      document.querySelector('#card-ok')!.textContent = 'Реклама';
    });
    await expect.poll(() => displayOf(page, '#card-ok')).toBe('none');
    expect(await displayOf(page, '#both')).toBe('none');
    await page.locator('#both').evaluate((node) => {
      node.textContent = 'Новость';
    });
    await expect.poll(() => displayOf(page, '#both')).not.toBe('none');
  });

  test('изменение существующего текстового узла запускает фильтр по тексту', async ({
    extension,
    server,
  }) => {
    const page = await extension.context.newPage();
    await page.goto(`${server.origin('procedural.localhost')}/procedural.html`);
    await expect(page.locator('#late')).toHaveCSS('display', 'none');
    const card = page.locator('#card-ad');
    await card.evaluate((node) => {
      node.firstChild!.nodeValue = 'Новость';
    });
    await expect.poll(() => displayOf(page, '#card-ad')).not.toBe('none');
    await card.evaluate((node) => {
      node.firstChild!.nodeValue = 'Реклама';
    });
    await expect.poll(() => displayOf(page, '#card-ad')).toBe('none');
  });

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
    // AdGuard [$path=…]: на этой странице действует только правило для точного пути.
    expect(await displayOf(page, '#path-main')).toBe('none');
    expect(await displayOf(page, '#path-ad')).not.toBe('none');
    expect(await style('#path-style', 'opacity')).toBe('1');
  });

  test('AdGuard [$path=…]: правило действует только на подходящих страницах сайта', async ({
    extension,
    server,
  }) => {
    const page = await extension.context.newPage();
    await page.goto(`${server.origin('procedural.localhost')}/procedural.html?tab=promo`);
    const opacity = () => page.$eval('#path-style', (el) => getComputedStyle(el).opacity);

    await expect.poll(() => displayOf(page, '#path-ad')).toBe('none');
    expect(await opacity()).toBe('0.25');
    // «|/procedural.html|» — путь целиком, без параметров.
    expect(await displayOf(page, '#path-main')).not.toBe('none');

    // Одностраничный сайт: адрес сменился без перезагрузки — правила пересчитываются.
    await page.evaluate(() => {
      history.pushState(null, '', '/procedural.html?tab=news');
      document.body.appendChild(document.createElement('p'));
    });
    await expect.poll(() => displayOf(page, '#path-ad')).not.toBe('none');
    await expect.poll(opacity).toBe('1');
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
