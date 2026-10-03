import { describe, expect, it } from 'vitest';
import { FILTER_LIST_IDS } from '../../src/shared/filter-lists.ts';
import {
  canonicalAllowlistHost,
  defaultSettings,
  normalizeSettings,
} from '../../src/shared/settings.ts';

const allLists = (value: boolean) => Object.fromEntries(FILTER_LIST_IDS.map((id) => [id, value]));

describe('defaultSettings', () => {
  it('расширение включено, но только на выбранных сайтах, а их список пуст; всё остальное включено', () => {
    expect(defaultSettings()).toEqual({
      schemaVersion: 1,
      enabled: true,
      mode: 'selected',
      sites: [],
      allowlist: [],
      rulesets: allLists(true),
      youtubeAds: true,
      scriptlets: true,
      popups: true,
    });
  });
});

describe('normalizeSettings', () => {
  it.each([undefined, null, 42, 'x', []])(
    'некорректные данные → значения по умолчанию (%s)',
    (raw) => {
      expect(normalizeSettings(raw)).toEqual(defaultSettings());
    },
  );

  it('сохраняет корректные значения', () => {
    const rulesets = { ...allLists(false), easyprivacy: true };
    expect(
      normalizeSettings({
        enabled: false,
        mode: 'all',
        sites: ['www.d.com', 'c.com', 'c.com'],
        allowlist: ['b.com', 'a.com'],
        rulesets,
        youtubeAds: false,
        scriptlets: false,
        popups: false,
      }),
    ).toEqual({
      schemaVersion: 1,
      enabled: false,
      mode: 'all',
      sites: ['c.com', 'd.com'],
      allowlist: ['a.com', 'b.com'],
      rulesets,
      youtubeAds: false,
      scriptlets: false,
      popups: false,
    });
  });

  it('настройки без режима (прежняя версия) и с неизвестным режимом → только выбранные сайты', () => {
    const old = normalizeSettings({ schemaVersion: 1, enabled: true, allowlist: ['a.com'] });
    expect(old).toMatchObject({ mode: 'selected', sites: [], allowlist: ['a.com'] });
    expect(normalizeSettings({ mode: 'everywhere', sites: 'a.com' })).toMatchObject({
      mode: 'selected',
      sites: [],
    });
  });

  it('настройки старой версии: новые списки, скрипт YouTube и скриптлеты включаются', () => {
    const settings = normalizeSettings({
      schemaVersion: 1,
      enabled: true,
      allowlist: [],
      rulesets: { easylist: true, easyprivacy: false, ruadlist: true },
    });
    expect(settings.rulesets).toEqual({ ...allLists(true), easyprivacy: false });
    expect(settings.youtubeAds).toBe(true);
    expect(settings.scriptlets).toBe(true);
    expect(settings.popups).toBe(true);
  });

  it('нормализует белый список: регистр, www., IDN, повторы, мусор', () => {
    expect(
      normalizeSettings({
        allowlist: ['WWW.Example.com', 'example.com', 'пример.рф', 'not a host', 7, ''],
      }).allowlist,
    ).toEqual(['example.com', 'xn--e1afmkfd.xn--p1ai']);
  });

  it('игнорирует неизвестные списки и нелогические значения', () => {
    expect(
      normalizeSettings({
        enabled: 'yes',
        rulesets: { easylist: 'no', unknown: false },
        youtubeAds: 'no',
        scriptlets: 1,
        popups: 'off',
      }),
    ).toEqual(defaultSettings());
  });
});

describe('canonicalAllowlistHost', () => {
  it('убирает www. только если остаётся домен', () => {
    expect(canonicalAllowlistHost('www.example.com')).toBe('example.com');
    expect(canonicalAllowlistHost('www.com')).toBe('www.com');
  });
});
