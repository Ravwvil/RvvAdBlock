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

  test('повторы между списками: селектор скрывает и без списка, с которым он общий', async ({
    extension,
    server,
  }) => {
    // Оба списка включены: AdGuard Base вставляется без повторов EasyList.
    const page = await openTestPage(extension.context, server);
    await expect.poll(() => displayOf(page, '#shared-ad')).toBe('none');
    await expect.poll(() => displayOf(page, '#base-ad')).toBe('none');

    // Без EasyList общий селектор остаётся — из полного файла AdGuard Base.
    await extension.rpc({ type: 'setRulesetEnabled', id: 'easylist', enabled: false });
    await page.reload();
    await expect.poll(() => displayOf(page, '#base-ad')).toBe('none');
    await expect.poll(() => displayOf(page, '#shared-ad')).toBe('none');
    expect(await displayOf(page, '#generic-ad')).toBe('block');

    // И наоборот: без AdGuard Base его собственный селектор не действует, общий — действует.
    await extension.rpc({ type: 'setRulesetEnabled', id: 'easylist', enabled: true });
    await extension.rpc({ type: 'setRulesetEnabled', id: 'adguardbase', enabled: false });
    await page.reload();
    await expect.poll(() => displayOf(page, '#shared-ad')).toBe('none');
    expect(await displayOf(page, '#base-ad')).toBe('block');
  });

  test('доменные правила и исключения #@# зависят от сайта', async ({ extension, server }) => {
    const page = await openTestPage(extension.context, server, 'other.localhost');
    // На другом сайте исключения нет — общий селектор скрывает элемент.
    await expect.poll(() => displayOf(page, '#excepted-ad')).toBe('none');
    // Правило site.localhost##.site-only-ad здесь не действует.
    expect(await displayOf(page, '#site-ad')).toBe('block');
  });

  test('правило для site.* — на сайте с любым публичным суффиксом, но не на чужом поддомене', async ({
    extension,
    server,
  }) => {
    // В списке публичных суффиксов сборки есть platform.localhost (как github.io в настоящем).
    const mirror = await openTestPage(
      extension.context,
      server,
      'www.entitysite.platform.localhost',
    );
    await expect.poll(() => displayOf(mirror, '#entity-ad')).toBe('none');
    const plain = await openTestPage(extension.context, server, 'entitysite.localhost');
    await expect.poll(() => displayOf(plain, '#entity-ad')).toBe('none');

    // company.localhost — обычный сайт, entitysite у него — поддомен: правило не для него.
    const foreign = await openTestPage(extension.context, server, 'entitysite.company.localhost');
    await expect.poll(() => displayOf(foreign, '#generic-ad')).toBe('none');
    expect(await displayOf(foreign, '#entity-ad')).toBe('block');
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
