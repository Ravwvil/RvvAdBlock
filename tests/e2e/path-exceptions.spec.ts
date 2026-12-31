import { displayOf, expect, test } from './helpers/extension.ts';

test('исключения по пути учитывают SPA, фрейм и соседний домен', async ({ extension, server }) => {
  const page = await extension.context.newPage();
  const origin = server.origin('paths.localhost');
  const check = async (generic: string, specific: string) => {
    await expect
      .poll(async () =>
        Promise.all([
          displayOf(page, '#generic-ad'),
          displayOf(page, '#attr-ad'),
          displayOf(page, '#site-ad'),
          displayOf(page.frame({ url: /frame\.html$/ }), '#frame-ad'),
          displayOf(page, '#content'),
        ]),
      )
      .toEqual([generic, generic, specific, generic, 'block']);
  };

  await page.goto(origin + '/news/page.html');
  await check('none', 'none');
  await page.evaluate(() => history.pushState({}, '', '/SHOP/page.html?x=1'));
  await check('block', 'none');
  await page.evaluate(() => history.replaceState({}, '', '/plain/page.html'));
  await check('block', 'block');
  await page.goBack();
  await check('none', 'none');

  await page.goto(origin + '/shop/page.html');
  await check('block', 'none');
  await page.evaluate(() => history.pushState({}, '', '/news/?next=/shop/'));
  await check('none', 'none');
  await page.goBack();
  await check('block', 'none');
  await page.goto(server.origin('near.localhost') + '/shop/page.html');
  await check('none', 'none');
});

test('процедурный фильтр возобновляется по текущему содержимому после $elemhide', async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.origin('sub.paths.localhost') + '/news/page.html');
  const card = page.locator('.path-card');
  await page.evaluate(() => {
    const el = document.createElement('div');
    el.className = 'path-card';
    el.textContent = 'sponsor';
    document.body.append(el);
  });
  await expect(card).toHaveCSS('display', 'none');
  await page.evaluate(() => history.pushState({}, '', '/plain/'));
  await expect(card).toBeVisible();
  await card.evaluate((el) => {
    el.textContent = 'content';
  });
  await page.goBack();
  await expect(page.locator('#site-ad')).toHaveCSS('display', 'none');
  await expect(card).toBeVisible();
  await card.evaluate((el) => {
    el.textContent = 'sponsor';
  });
  await expect(card).toHaveCSS('display', 'none');
});

test('фрейм учитывает смену пути, пока worker ещё вставляет его стили', async ({
  extension,
  server,
}) => {
  const worker = extension.context.serviceWorkers()[0];
  if (!worker) throw new Error('Service worker расширения не запущен');
  const gate = await worker.evaluateHandle(() => {
    const scripting = chrome.scripting;
    const insert = scripting.insertCSS.bind(scripting);
    let release!: () => void;
    let waiting = false;
    const resume = new Promise<void>((resolve) => {
      release = resolve;
    });
    scripting.insertCSS = async (request) => {
      await insert(request);
      if (request.css?.includes('.frame-special')) {
        waiting = true;
        await resume;
      }
    };
    return {
      waiting: () => waiting,
      resume: () => {
        scripting.insertCSS = insert;
        release();
      },
    };
  });
  const page = await extension.context.newPage();
  await page.goto(server.origin('paths.localhost') + '/news/page.html');
  await expect.poll(() => gate.evaluate((g) => g.waiting())).toBe(true);
  await expect(page.locator('#site-ad')).toHaveCSS('display', 'none');
  const tabId = await extension.tabIdOf(page);
  // Сигнал от самого фрейма исключает гонку между доставкой режима и снятием задержки.
  await extension.evaluate(async (id) => {
    await chrome.scripting.executeScript({
      target: { tabId: id, allFrames: true },
      func: () => {
        if (window === window.top) return;
        chrome.runtime.onMessage.addListener((message: { type?: unknown; mode?: unknown }) => {
          if (message.type === 'cosmetic:path' && message.mode === 'specific') {
            document.documentElement.dataset.updated = 'yes';
          }
        });
      },
    });
  }, tabId);
  await page.evaluate(() => history.pushState({}, '', '/shop/'));
  const frame = page.frameLocator('#frame');
  await expect(frame.locator('html')).toHaveAttribute('data-updated', 'yes');
  await gate.evaluate((g) => g.resume());
  // Доменный селектор подтверждает, что фрейм уже получил ответ и применил стили.
  await frame.locator('#frame-content').evaluate((el) => el.classList.add('frame-special'));
  await expect(frame.locator('#frame-content')).toHaveCSS('display', 'none');
  await expect(frame.locator('#frame-ad')).toBeVisible();
  await page.goBack();
  await expect(frame.locator('#frame-ad')).toHaveCSS('display', 'none');
});
