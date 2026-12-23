// Возраст списков фильтров в popup и на странице настроек. Фикстурные списки «скачаны»
// 01.01.2026; текущее время страницам расширения подменяет Playwright (page.clock).
import type { Page } from '@playwright/test';
import type { FilterListId } from '../../src/shared/filter-lists.ts';
import { expect, test, type ExtensionHandle } from './helpers/extension.ts';

const DOWNLOADED = Date.parse('2026-01-01T00:00:00.000Z');
const HOUR = 3_600_000;

/** Страница расширения, для которой с загрузки списков прошло days суток и ещё час. */
async function openAfter(extension: ExtensionHandle, path: string, days: number): Promise<Page> {
  const page = await extension.context.newPage();
  await page.clock.setFixedTime(DOWNLOADED + days * 24 * HOUR + HOUR);
  await page.goto(`chrome-extension://${extension.extensionId}/${path}`);
  return page;
}

test.describe('возраст списков фильтров', () => {
  test('popup: строка с возрастом; через 14 суток — «устарели»', async ({ extension }) => {
    const fresh = await openAfter(extension, 'popup/popup.html', 3);
    await expect(fresh.locator('#lists-age')).toBeVisible();
    await expect(fresh.locator('#lists-age')).toHaveAttribute('data-state', 'fresh');
    await expect(fresh.locator('#lists-age')).toContainText('3');
    const freshText = await fresh.locator('#lists-age').textContent();

    const lastFreshDay = await openAfter(extension, 'popup/popup.html', 13);
    await expect(lastFreshDay.locator('#lists-age')).toHaveAttribute('data-state', 'fresh');

    const stale = await openAfter(extension, 'popup/popup.html', 14);
    await expect(stale.locator('#lists-age')).toHaveAttribute('data-state', 'stale');
    await expect(stale.locator('#lists-age')).toContainText('14');
    // Текст другой, а не только цвет: «устарели».
    const staleText = await stale.locator('#lists-age').textContent();
    expect(staleText?.replace('14', '3')).not.toBe(freshText);
  });

  test('настройки: дата загрузки и пояснение для устаревших списков', async ({ extension }) => {
    const fresh = await openAfter(extension, 'options/options.html', 3);
    await expect(fresh.locator('#lists-age')).toBeVisible();
    // В часовых поясах западнее UTC в момент загрузки было ещё 31 декабря.
    const date = await fresh.evaluate(
      (ms) => new Date(ms).toLocaleDateString(chrome.i18n.getMessage('langCode')),
      DOWNLOADED,
    );
    await expect(fresh.locator('#lists-age')).toContainText(date);
    await expect(fresh.locator('#lists-age')).toContainText('3');
    await expect(fresh.locator('#lists-stale')).toBeHidden();

    const stale = await openAfter(extension, 'options/options.html', 20);
    await expect(stale.locator('#lists-age')).toContainText('20');
    await expect(stale.locator('#lists-stale')).toBeVisible();
    await expect(stale.locator('#lists-stale')).toContainText('npm run filters:update');
  });

  test('без включённых списков строки нет', async ({ extension }) => {
    const options = await openAfter(extension, 'options/options.html', 3);
    await expect(options.locator('#lists-age')).toBeVisible();
    const boxes = options.locator('#lists-items input[type="checkbox"]:checked');
    // Списки выключаются запросами, а не щелчками: страница перерисовывает чекбоксы по каждому
    // сохранению настроек, и быстрые щелчки подряд попадают на промежуточные состояния.
    const ids = await boxes.evaluateAll((inputs) => inputs.map((input) => input.dataset.list));
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      await extension.rpc({ type: 'setRulesetEnabled', id: id as FilterListId, enabled: false });
    }
    await expect(boxes).toHaveCount(0);
    await expect(options.locator('#lists-age')).toBeHidden();
    await expect(options.locator('#lists-stale')).toBeHidden();
  });
});
