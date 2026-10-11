// Экспорт и импорт настроек на странице настроек.
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { Settings } from '../../src/shared/settings.ts';
import { expect, test, type ExtensionHandle } from './helpers/extension.ts';

async function openOptions(extension: ExtensionHandle): Promise<Page> {
  const options = await extension.context.newPage();
  await options.goto(`chrome-extension://${extension.extensionId}/options/options.html`);
  await expect(options.locator('#lists-items input').first()).toBeVisible();
  return options;
}

async function settingsOf(extension: ExtensionHandle): Promise<Settings> {
  const response = await extension.rpc({ type: 'getSettings' });
  if (!response.ok) throw new Error(response.error);
  return response.settings;
}

/** Файл для выбора в диалоге «Загрузить из файла». */
const upload = (name: string, text: string) => ({
  name,
  mimeType: 'application/json',
  buffer: Buffer.from(text, 'utf8'),
});

test.describe('перенос настроек', () => {
  test('файл экспорта содержит настройки; импорт заменяет их и применяет', async ({
    extension,
  }) => {
    await extension.rpc({ type: 'allowSite', host: 'bank.localhost' });
    await extension.rpc({ type: 'enableSite', host: 'anime.localhost' });
    await extension.rpc({ type: 'setRulesetEnabled', id: 'easyprivacy', enabled: false });
    await extension.rpc({ type: 'setPopups', enabled: false });
    const before = await settingsOf(extension);

    const options = await openOptions(extension);
    const downloading = options.waitForEvent('download');
    await options.locator('#backup-export').click();
    const download = await downloading;
    expect(download.suggestedFilename()).toMatch(/^rvvadblock-settings-\d{4}-\d{2}-\d{2}\.json$/);
    const text = readFileSync(await download.path(), 'utf8');
    expect(JSON.parse(text)).toMatchObject({
      app: 'RvvAdBlock',
      schemaVersion: 1,
      settings: before,
    });
    await expect(options.locator('#backup-status')).not.toBeEmpty();

    // Настройки меняются, затем возвращаются из файла.
    await extension.rpc({ type: 'removeAllowlistEntry', host: 'bank.localhost' });
    await extension.rpc({ type: 'setMode', mode: 'selected' });
    await extension.rpc({ type: 'setRulesetEnabled', id: 'easyprivacy', enabled: true });
    await extension.rpc({ type: 'setPopups', enabled: true });
    expect(await settingsOf(extension)).not.toEqual(before);

    await options.locator('#backup-file').setInputFiles(upload('settings.json', text));
    // Сначала — что в файле; настройки ещё прежние.
    await expect(options.locator('#backup-confirm')).toBeVisible();
    await expect(options.locator('#backup-summary')).toContainText('1');
    expect((await settingsOf(extension)).mode).toBe('selected');

    await options.locator('#backup-apply').click();
    await expect(options.locator('#backup-confirm')).toBeHidden();
    await expect.poll(() => settingsOf(extension)).toEqual(before);
    // Применены, а не только сохранены: правило белого списка и набор списков.
    await expect
      .poll(async () => {
        const rules = await extension.evaluate(
          () => chrome.declarativeNetRequest.getDynamicRules(),
          0,
        );
        return rules[0]?.condition.requestDomains;
      })
      .toEqual(['bank.localhost']);
    expect(
      await extension.evaluate(() => chrome.declarativeNetRequest.getEnabledRulesets(), 0),
    ).not.toContain('easyprivacy');
    // Страница показывает загруженное.
    await expect(options.locator('#mode-all')).toBeChecked();
    await expect(options.locator('#list-easyprivacy')).not.toBeChecked();
    await expect(options.locator('#popups-toggle')).toHaveAttribute('aria-checked', 'false');
    await expect(options.locator('#allowlist-items li')).toContainText('bank.localhost');
  });

  test('отмена и негодный файл настройки не меняют', async ({ extension }) => {
    await extension.rpc({ type: 'allowSite', host: 'bank.localhost' });
    const before = await settingsOf(extension);
    const options = await openOptions(extension);
    const file = (settings: unknown, patch: Record<string, unknown> = {}): string =>
      JSON.stringify({ app: 'RvvAdBlock', schemaVersion: 1, exportedAt: '', settings, ...patch });
    const other = { ...before, allowlist: [], sites: ['WWW.Other.localhost', 'не домен'] };

    // Отмена закрывает подтверждение и ничего не меняет — и в первый раз, и повторно.
    for (let attempt = 0; attempt < 2; attempt++) {
      await options.locator('#backup-file').setInputFiles(upload('other.json', file(other)));
      await expect(options.locator('#backup-confirm')).toBeVisible();
      await options.locator('#backup-cancel').click();
      await expect(options.locator('#backup-confirm')).toBeHidden();
    }
    expect(await settingsOf(extension)).toEqual(before);

    // Негодные файлы: сообщение об ошибке, подтверждения нет.
    for (const text of [
      'это не JSON',
      '{"name":"package"}',
      file(other, { schemaVersion: 99 }),
      file({ ...other, sites: undefined }),
    ]) {
      await options.locator('#backup-file').setInputFiles(upload('bad.json', text));
      await expect(options.locator('#backup-status')).toHaveAttribute('data-kind', 'error');
      await expect(options.locator('#backup-status')).not.toBeEmpty();
      await expect(options.locator('#backup-confirm')).toBeHidden();
      // Следующий выбор файла начинается с чистого статуса.
      await options.locator('#backup-import').dispatchEvent('click');
      await expect(options.locator('#backup-status')).toBeEmpty();
    }
    expect(await settingsOf(extension)).toEqual(before);

    // Некорректная запись в списке сайтов пропускается, остальное загружается.
    await options.locator('#backup-file').setInputFiles(upload('other.json', file(other)));
    await expect(options.locator('#backup-confirm')).toBeVisible();
    await options.locator('#backup-apply').click();
    await expect
      .poll(() => settingsOf(extension))
      .toMatchObject({ allowlist: [], sites: ['other.localhost'] });
  });
});
