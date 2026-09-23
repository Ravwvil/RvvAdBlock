import { describe, expect, it } from 'vitest';
import {
  canonicalAllowlistHost,
  defaultSettings,
  normalizeSettings,
} from '../../src/shared/settings.ts';

describe('defaultSettings', () => {
  it('защита включена, белый список пуст, все встроенные списки включены', () => {
    expect(defaultSettings()).toEqual({
      schemaVersion: 1,
      enabled: true,
      allowlist: [],
      rulesets: { easylist: true, easyprivacy: true, ruadlist: true },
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
    expect(
      normalizeSettings({
        enabled: false,
        allowlist: ['b.com', 'a.com'],
        rulesets: { easylist: false, easyprivacy: true, ruadlist: false },
      }),
    ).toEqual({
      schemaVersion: 1,
      enabled: false,
      allowlist: ['a.com', 'b.com'],
      rulesets: { easylist: false, easyprivacy: true, ruadlist: false },
    });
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
      normalizeSettings({ enabled: 'yes', rulesets: { easylist: 'no', unknown: false } }),
    ).toEqual(defaultSettings());
  });
});

describe('canonicalAllowlistHost', () => {
  it('убирает www. только если остаётся домен', () => {
    expect(canonicalAllowlistHost('www.example.com')).toBe('example.com');
    expect(canonicalAllowlistHost('www.com')).toBe('www.com');
  });
});
