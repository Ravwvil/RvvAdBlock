import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT, SRC_DIR } from '../../scripts/lib/paths.ts';

interface Message {
  message: string;
  placeholders?: Record<string, { content: string }>;
}

function catalog(locale: string) {
  const file = join(ROOT, '_locales', locale, 'messages.json');
  return JSON.parse(readFileSync(file, 'utf8')) as Record<string, Message>;
}

// Имена и номера аргументов общие. Порядок подстановок в переводе может меняться.
function substitutions(message: Message) {
  return Object.fromEntries(
    Object.entries(message.placeholders ?? {}).map(([name, value]) => [
      name.toLowerCase(),
      value.content,
    ]),
  );
}

describe('локализация расширения', () => {
  const ru = catalog('ru');
  const en = catalog('en');

  it('в обеих локализациях совпадают ключи и назначение аргументов', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(ru).sort());
    for (const [key, message] of Object.entries(ru)) {
      expect(substitutions(en[key]!), key).toEqual(substitutions(message));
    }
  });

  it.each(['ru', 'en'])('%s: тексты заполнены и используют объявленные подстановки', (locale) => {
    for (const [key, entry] of Object.entries(catalog(locale))) {
      expect(entry.message.trim(), key).not.toBe('');
      const names = [...entry.message.matchAll(/\$(\w+)\$/g)].map((m) => m[1]!.toLowerCase());
      expect(new Set(names), key).toEqual(new Set(Object.keys(substitutions(entry))));
    }
  });

  it('ключи манифеста и разметки есть в словаре', () => {
    const manifest = readFileSync(join(SRC_DIR, 'manifest.json'), 'utf8');
    for (const [, key] of manifest.matchAll(/__MSG_(\w+)__/g)) {
      expect(ru).toHaveProperty(key!);
    }
    for (const page of ['options', 'popup']) {
      const html = readFileSync(join(SRC_DIR, page, `${page}.html`), 'utf8');
      for (const [, key] of html.matchAll(/data-i18n(?:-[\w-]+)?="([^"]+)"/g)) {
        expect(ru).toHaveProperty(key!);
      }
    }
  });
});
