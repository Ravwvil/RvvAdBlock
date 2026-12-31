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
    // Оба списка включены: CSS-файл AdGuard Base вставляется без повторов EasyList. Селекторы с
    // атрибутом — из файлов, с классом — из общей таблицы, по содержимому страницы.
    const page = await openTestPage(extension.context, server);
    for (const id of ['#shared-ad', '#base-ad', '#shared-attr-ad', '#base-attr-ad']) {
      await expect.poll(() => displayOf(page, id), id).toBe('none');
    }

    // Без EasyList общие селекторы остаются — из полного файла и по маске AdGuard Base.
    await extension.rpc({ type: 'setRulesetEnabled', id: 'easylist', enabled: false });
    await page.reload();
    for (const id of ['#base-ad', '#shared-ad', '#base-attr-ad', '#shared-attr-ad']) {
      await expect.poll(() => displayOf(page, id), id).toBe('none');
    }
    expect(await displayOf(page, '#generic-ad')).toBe('block');
    expect(await displayOf(page, '#attr-ad')).toBe('block');

    // И наоборот: без AdGuard Base его собственные селекторы не действуют, общие — действуют.
    await extension.rpc({ type: 'setRulesetEnabled', id: 'easylist', enabled: true });
    await extension.rpc({ type: 'setRulesetEnabled', id: 'adguardbase', enabled: false });
    await page.reload();
    await expect.poll(() => displayOf(page, '#shared-ad')).toBe('none');
    await expect.poll(() => displayOf(page, '#shared-attr-ad')).toBe('none');
    expect(await displayOf(page, '#base-ad')).toBe('block');
    expect(await displayOf(page, '#base-attr-ad')).toBe('block');
  });

  test('общие селекторы по содержимому страницы: элементы, class и id, появившиеся позже', async ({
    extension,
    server,
  }) => {
    const page = await openTestPage(extension.context, server);
    await expect.poll(() => displayOf(page, '#generic-ad')).toBe('none');
    // Непростой селектор (с атрибутом) — из CSS-файла списка.
    await expect.poll(() => displayOf(page, '#attr-ad')).toBe('none');
    // В обычном режиме регистр class важен: «.test-ad» не скрывает class="TEST-AD".
    expect(await displayOf(page, '#upper-ad')).toBe('block');

    // Элемент добавлен после загрузки.
    await page.evaluate(() => {
      const ad = document.createElement('div');
      ad.id = 'late-1';
      ad.className = 'card  late-ad';
      ad.textContent = 'late';
      document.body.append(ad);
    });
    await expect.poll(() => displayOf(page, '#late-1')).toBe('none');

    // Вставлено целое поддерево: рекламный элемент — в глубине.
    await page.evaluate(() => {
      const box = document.createElement('section');
      const nested = document.createElement('span');
      nested.id = 'late-2';
      nested.className = 'late-nested-ad';
      nested.textContent = 'nested';
      box.append(document.createElement('p'));
      box.firstElementChild?.append(nested);
      document.body.append(box);
    });
    await expect.poll(() => displayOf(page, '#late-2')).toBe('none');

    // id назначен уже существующему элементу.
    await page.evaluate(() => {
      const plain = document.createElement('div');
      plain.dataset.probe = 'late-3';
      plain.textContent = 'plain';
      document.body.append(plain);
    });
    expect(await displayOf(page, '[data-probe="late-3"]')).toBe('block');
    await page.evaluate(() => {
      const plain = document.querySelector('[data-probe="late-3"]');
      if (plain) plain.id = 'late-id';
    });
    await expect.poll(() => displayOf(page, '[data-probe="late-3"]')).toBe('none');
    expect(await displayOf(page, '#content')).toBe('block');
  });

  test('после серии изменений учитывает оба атрибута и возвращённое поддерево', async ({
    extension,
    server,
  }) => {
    const page = await openTestPage(extension.context, server);
    await expect.poll(() => displayOf(page, '#generic-ad')).toBe('none');
    await page.evaluate(async () => {
      const byId = document.createElement('div');
      const byClass = document.createElement('div');
      const control = document.createElement('div');
      control.id = 'stream-content';
      document.body.append(byId, byClass, control);
      for (let frame = 0; frame < 32; frame++) {
        await new Promise(requestAnimationFrame);
        for (let i = 0; i < 4; i++) {
          byId.className = byClass.className = control.className = `card-${frame}-${i}`;
          byId.id = `item-${frame}-${i}`;
          byClass.id = `card-${frame}-${i}`;
        }
      }
      // Оба атрибута меняются в одном такте, для каждого элемента совпадает только один.
      byId.className = byClass.className = control.className = 'card';
      byId.id = 'late-id';
      byClass.id = 'stream-ad';
      byClass.classList.add('late-ad');

      const box = document.createElement('section');
      document.body.append(box);
      box.remove();
      await Promise.resolve();
      const nested = document.createElement('div');
      nested.id = 'stream-nested';
      nested.className = 'late-nested-ad';
      box.append(nested);
      document.body.append(box);
    });
    for (const id of ['#late-id', '#stream-ad', '#stream-nested']) {
      await expect.poll(() => displayOf(page, id), id).toBe('none');
    }
    expect(await displayOf(page, '#stream-content')).toBe('block');
  });

  test('обзор не ломается на форме с полями id, getAttribute, querySelectorAll', async ({
    extension,
    server,
  }) => {
    const page = await openTestPage(extension.context, server);
    await expect.poll(() => displayOf(page, '#generic-ad')).toBe('none');
    // Поля формы заслоняют её собственные свойства: form.id и form.querySelectorAll — элементы.
    await page.evaluate(() => {
      const form = document.createElement('form');
      form.setAttribute('class', 'clobber-ad');
      const names = ['id', 'getAttribute', 'querySelectorAll', 'hasChildNodes', 'classList'];
      for (const name of [...names, 'className']) {
        const field = document.createElement('input');
        field.name = name;
        form.append(field);
      }
      const child = document.createElement('div');
      child.id = 'clobber-child';
      child.setAttribute('class', 'clobber-child-ad');
      child.textContent = 'child';
      form.append(child);
      // Форма добавляется целиком, с уже готовым содержимым.
      document.body.append(form);
    });
    await expect.poll(() => displayOf(page, '#clobber-child')).toBe('none');
    await expect.poll(() => displayOf(page, 'form.clobber-ad')).toBe('none');
  });

  test('страница в режиме совместимости: class сравнивается без учёта регистра', async ({
    extension,
    server,
  }) => {
    const page = await extension.context.newPage();
    await page.goto(`${server.origin('site.localhost')}/quirks.html`);
    expect(await page.evaluate(() => document.compatMode)).toBe('BackCompat');
    await expect.poll(() => displayOf(page, '#generic-ad')).toBe('none');
    // «.late-ad» из списка скрывает и class="Late-AD" — как это сделал бы сам CSS.
    await expect.poll(() => displayOf(page, '#upper-ad')).toBe('none');
    expect(await displayOf(page, '#content')).toBe('block');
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

  test('правило с выражением вместо домена — только на хостах, которые под него подходят', async ({
    extension,
    server,
  }) => {
    // uBO «/^mirror\d+\.localhost$/##…» и AdGuard «[$domain=/…/]##…».
    const mirror = await openTestPage(extension.context, server, 'mirror7.localhost');
    await expect.poll(() => displayOf(mirror, '#entity-ad')).toBe('none');
    await expect.poll(() => displayOf(mirror, '#site-ad')).toBe('none');

    // Выражение привязано к началу хоста: поддомен под него не подходит.
    const sub = await openTestPage(extension.context, server, 'www.mirror7.localhost');
    await expect.poll(() => displayOf(sub, '#generic-ad')).toBe('none');
    expect(await displayOf(sub, '#entity-ad')).toBe('block');
    expect(await displayOf(sub, '#site-ad')).toBe('block');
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
