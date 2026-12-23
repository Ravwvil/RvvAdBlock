import { describe, expect, it } from 'vitest';
import { MAX_ALLOWLIST_ENTRIES } from '../../src/shared/allowlist.ts';
import { defaultSettings, type Settings } from '../../src/shared/settings.ts';
import {
  parseSettingsFile,
  SETTINGS_FILE_MAX_BYTES,
  settingsFile,
  settingsFileName,
} from '../../src/shared/settings-file.ts';

const NOW = new Date('2026-10-11T15:30:00.000Z');
const CUSTOM: Settings = {
  ...defaultSettings(),
  mode: 'all',
  sites: ['anime.example', 'xn--e1afmkfd.xn--p1ai'],
  allowlist: ['bank.example'],
  rulesets: { ...defaultSettings().rulesets, easyprivacy: false, adguardmobile: true },
  youtubeAds: false,
  popups: false,
};

const fileWith = (patch: Record<string, unknown>, settings: Record<string, unknown> = {}): string =>
  JSON.stringify({ ...settingsFile(CUSTOM, NOW), ...patch, settings: { ...CUSTOM, ...settings } });

describe('файл настроек', () => {
  it('читает собственный экспорт двух полных списков с доменами максимальной длины', () => {
    const tail = ['a'.repeat(63), 'b'.repeat(63), 'c'.repeat(61)].join('.');
    const sites = Array.from(
      { length: MAX_ALLOWLIST_ENTRIES },
      (_, i) => `${String(i).padStart(63, '0')}.${tail}`,
    );
    const settings = { ...CUSTOM, sites, allowlist: sites };
    const text = JSON.stringify(settingsFile(settings, NOW), null, 2);
    expect(sites[0]).toHaveLength(253);
    expect(text.length).toBeGreaterThan(1024 * 1024);
    expect(parseSettingsFile(text)).toEqual({ ok: true, settings, skipped: 0 });
  });

  it('экспорт и импорт возвращают те же настройки', () => {
    const file = settingsFile(CUSTOM, NOW);
    expect(file).toMatchObject({
      app: 'RvvAdBlock',
      schemaVersion: 1,
      exportedAt: '2026-10-11T15:30:00.000Z',
    });
    expect(parseSettingsFile(JSON.stringify(file))).toEqual({
      ok: true,
      settings: CUSTOM,
      skipped: 0,
    });
    expect(settingsFileName(NOW)).toBe('rvvadblock-settings-2026-10-11.json');
  });

  it('записи сайтов приводятся к каноническому виду; некорректные и повторы пропускаются', () => {
    const parsed = parseSettingsFile(
      fileWith(
        {},
        {
          sites: ['WWW.Site.com', 'site.com', 'пример.рф', 'не домен', 42],
          allowlist: ['https://bank.example/', 'bank.example'],
        },
      ),
    );
    expect(parsed).toMatchObject({
      ok: true,
      settings: { sites: ['site.com', 'xn--e1afmkfd.xn--p1ai'], allowlist: ['bank.example'] },
      // Из семи записей остались три: повтор, «не домен», число и адрес со схемой пропущены.
      skipped: 4,
    });
  });

  it('неизвестные поля и списки отбрасываются, недостающие берутся по умолчанию', () => {
    const { youtubeAds: _youtubeAds, ...withoutField } = CUSTOM;
    const text = JSON.stringify({
      ...settingsFile(CUSTOM, NOW),
      settings: {
        ...withoutField,
        extra: 'x',
        rulesets: { easylist: false, unknownlist: true },
      },
    });
    const parsed = parseSettingsFile(text);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.settings).not.toHaveProperty('extra');
    expect(parsed.settings.youtubeAds).toBe(true);
    expect(parsed.settings.rulesets).toEqual({ ...defaultSettings().rulesets, easylist: false });
  });

  it.each<[string, string, string]>([
    ['не JSON', 'настройки', 'importNotJson'],
    ['пустой файл', '', 'importNotJson'],
    ['посторонний JSON', '{"name":"package"}', 'importNotOurs'],
    ['массив', '[]', 'importNotOurs'],
    ['другая метка', fileWith({ app: 'OtherBlock' }), 'importNotOurs'],
    [
      'настройки — не объект',
      JSON.stringify({ ...settingsFile(CUSTOM, NOW), settings: [] }),
      'importNotOurs',
    ],
    ['версия — не число', fileWith({ schemaVersion: '1' }), 'importNotOurs'],
    ['версия меньше 1', fileWith({ schemaVersion: 0 }), 'importNotOurs'],
    ['файл новее расширения', fileWith({ schemaVersion: 2 }), 'importNewer'],
    ['нет основных полей', fileWith({}, { sites: undefined }), 'importNotOurs'],
    ['выключатель — не логическое значение', fileWith({}, { enabled: 'yes' }), 'importNotOurs'],
    ['слишком большой файл', ' '.repeat(SETTINGS_FILE_MAX_BYTES + 1), 'importTooLarge'],
  ])('отклоняется: %s', (_name, text, error) => {
    expect(parseSettingsFile(text)).toEqual({ ok: false, error });
  });

  it('предел 5000 сайтов в списке', () => {
    const sites = (count: number): string[] => Array.from({ length: count }, (_, i) => `s${i}.com`);
    expect(parseSettingsFile(fileWith({}, { sites: sites(5000) }))).toMatchObject({ ok: true });
    expect(parseSettingsFile(fileWith({}, { sites: sites(5001) }))).toEqual({
      ok: false,
      error: 'importTooMany',
    });
    expect(parseSettingsFile(fileWith({}, { allowlist: sites(5001) }))).toEqual({
      ok: false,
      error: 'importTooMany',
    });
  });
});
