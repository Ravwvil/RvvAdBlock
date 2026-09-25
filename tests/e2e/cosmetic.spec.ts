import { displayOf, expect, openTestPage, test } from './helpers/extension.ts';

test.describe('косметическая фильтрация', () => {
  test('скрывает рекламные элементы, в том числе во фреймах', async ({ extension, server }) => {
    const page = await openTestPage(extension.context, server);
    const frame = page.frame({ url: /frame\.html$/ });

    // Страница задаёт .test-ad { display: block !important } — user-стили расширения сильнее.
    await expect.poll(() => displayOf(page, '#generic-ad')).toBe('none');
    await expect.poll(() => displayOf(page, '#site-ad')).toBe('none');
    await expect.poll(() => displayOf(page, '#ru-ad')).toBe('none');
    await expect.poll(() => displayOf(frame, '#frame-ad')).toBe('none');

    expect(await displayOf(page, '#content')).toBe('block');
    expect(await displayOf(frame, '#frame-content')).toBe('block');
    // site.localhost#@#.excepted-ad — исключение для этого сайта.
    expect(await displayOf(page, '#excepted-ad')).toBe('block');
  });

  test('доменные правила и исключения #@# зависят от сайта', async ({ extension, server }) => {
    const page = await openTestPage(extension.context, server, 'other.localhost');
    // На другом сайте исключения нет — общий селектор скрывает элемент.
    await expect.poll(() => displayOf(page, '#excepted-ad')).toBe('none');
    // Правило site.localhost##.site-only-ad здесь не действует.
    expect(await displayOf(page, '#site-ad')).toBe('block');
  });

  test('страница не может удалить вставленные стили', async ({ extension, server }) => {
    const page = await openTestPage(extension.context, server);
    await expect.poll(() => displayOf(page, '#generic-ad')).toBe('none');
    // Удаляем все таблицы стилей, до которых дотягивается страница, — скрытие остаётся.
    await page.evaluate(() => {
      for (const node of document.querySelectorAll('style, link[rel="stylesheet"]')) node.remove();
      document.adoptedStyleSheets = [];
    });
    expect(await displayOf(page, '#generic-ad')).toBe('none');
  });
});
