import { displayOf, expect, openTestPage, test } from './helpers/extension.ts';

test.describe('белый список', () => {
  test('добавление и удаление сайта через страницу настроек', async ({ extension, server }) => {
    const site = await openTestPage(extension.context, server);
    await expect.poll(() => displayOf(site, '#generic-ad')).toBe('none');
    expect(server.requested('ads.localhost', '/ad.js')).toBe(false);

    const options = await extension.context.newPage();
    await options.goto(extension.optionsUrl());
    await options.locator('#allowlist-input').fill('https://site.localhost/any/page');
    await options.locator('#allowlist-input').press('Enter');
    await expect(options.locator('#allowlist-items li')).toHaveCount(1);
    await expect(options.locator('#allowlist-items li')).toContainText('site.localhost');
    // Запись появляется в списке, как только настройки сохранены; правило DNR — чуть позже.
    await expect.poll(() => extension.dynamicRules()).toHaveLength(1);

    // На сайте из белого списка не блокируется ничего — и во фреймах тоже.
    server.reset();
    await site.reload();
    expect(server.requested('ads.localhost', '/ad.js')).toBe(true);
    expect(server.requested('ads.localhost', '/frame-ad.js')).toBe(true);
    expect(server.requested('tracker.localhost', '/pixel/track.gif')).toBe(true);
    await site.waitForTimeout(700);
    expect(await displayOf(site, '#generic-ad')).toBe('block');
    expect(await displayOf(site.frame({ url: /frame\.html$/ }), '#frame-ad')).toBe('block');

    // Другие сайты по-прежнему защищены.
    const other = await openTestPage(extension.context, server, 'other.localhost');
    expect(server.requested('ads.localhost', '/ad.js')).toBe(true); // запрос с site.localhost
    await expect.poll(() => displayOf(other, '#generic-ad')).toBe('none');

    // Удаление записи возвращает защиту.
    await options.locator('#allowlist-items button').click();
    await expect(options.locator('#allowlist-items li')).toHaveCount(0);
    await expect.poll(() => extension.dynamicRules()).toEqual([]);
    server.reset();
    await site.reload();
    expect(server.requested('ads.localhost', '/ad.js')).toBe(false);
    await expect.poll(() => displayOf(site, '#generic-ad')).toBe('none');
  });

  test('страница настроек проверяет введённый домен', async ({ extension }) => {
    const options = await extension.context.newPage();
    await options.goto(extension.optionsUrl());
    const input = options.locator('#allowlist-input');
    for (const value of [
      'example.com:8080',
      '*.example.com',
      'not a domain',
      'ftp://example.com/',
    ]) {
      await input.fill(value);
      await input.press('Enter');
      await expect(options.locator('#allowlist-error')).toBeVisible();
      await expect(input).toHaveAttribute('aria-invalid', 'true');
    }
    await expect(options.locator('#allowlist-items li')).toHaveCount(0);
    expect(await extension.dynamicRules()).toEqual([]);
  });

  test('ответ на добавление сайта сохраняет следующий введённый адрес', async ({ extension }) => {
    const options = await extension.extensionPage();
    await expect(options.locator('#mode-all')).toBeChecked();
    const input = options.locator('#allowlist-input');
    await input.fill('first.localhost');
    // В одном такте вводим второй адрес до ответа worker, независимо от скорости машины.
    await input.evaluate((field: HTMLInputElement) => {
      if (!field.form) throw new Error('Нет формы добавления сайта');
      field.form.requestSubmit();
      field.value = 'second.localhost';
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(options.locator('#allowlist-status')).toContainText('first.localhost');
    await expect(input).toHaveValue('second.localhost');
    await input.press('Enter');
    await expect(options.locator('#allowlist-status')).toContainText('second.localhost');
    await expect(input).toHaveValue('');
    await expect(options.locator('#allowlist-items li')).toHaveCount(2);
  });

  test('локальный сервер разработчика: localhost, поддомен и IPv6', async ({ extension }) => {
    const options = await extension.context.newPage();
    await options.goto(extension.optionsUrl());
    const input = options.locator('#allowlist-input');
    const cases: readonly (readonly [string, string])[] = [
      ['http://localhost:5173/app', 'localhost'],
      ['[::1]', '[::1]'],
      ['0177.0.0.1', '127.0.0.1'],
    ];
    for (const [value, entry] of cases) {
      await input.fill(value);
      await input.press('Enter');
      await expect(options.locator('#allowlist-items li').filter({ hasText: entry })).toHaveCount(
        1,
      );
    }
    // DNR принимает и одну метку, и IPv6 в скобках — правило области действия строится.
    await expect
      .poll(() => extension.dynamicRules())
      .toContainEqual(
        expect.objectContaining({
          id: 1,
          condition: expect.objectContaining({
            requestDomains: ['127.0.0.1', '[::1]', 'localhost'],
          }),
        }),
      );
  });

  test('переключатель «Защита на этом сайте» в popup', async ({ extension, server }) => {
    const site = await openTestPage(extension.context, server);
    const tabId = await extension.tabIdOf(site);
    const popup = await extension.context.newPage();
    await popup.goto(extension.popupUrl(tabId));

    await expect(popup.locator('#site-host')).toHaveText('site.localhost');
    const toggle = popup.locator('#site-toggle');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(popup.locator('#site-status')).toHaveAttribute('data-state', 'off');
    await expect(popup.locator('#reload-banner')).toBeVisible();

    const rules = await extension.dynamicRules();
    expect(rules).toEqual([
      expect.objectContaining({
        priority: 100,
        action: { type: 'allowAllRequests' },
        condition: expect.objectContaining({ requestDomains: ['site.localhost'] }),
      }),
    ]);

    server.reset();
    const reloaded = site.waitForEvent('load');
    await popup.locator('#reload').click();
    await reloaded;
    expect(server.requested('ads.localhost', '/ad.js')).toBe(true);
  });
});
