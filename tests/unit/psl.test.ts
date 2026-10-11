import { describe, expect, it } from 'vitest';
import { toAsciiHostname } from '../../src/shared/domain.ts';
import {
  hostEntities,
  hostKeys,
  parseSuffixList,
  prepareSuffixList,
  publicSuffixLabels,
  registrableDomain,
} from '../../src/shared/psl.ts';
import { TEST_PSL, TEST_PSL_FILE } from './helpers/psl.ts';

const toAscii = (domain: string): string | null =>
  toAsciiHostname(domain, { allowSingleLabel: true });

describe('parseSuffixList', () => {
  const text = `// This Source Code Form is subject to the terms of the Mozilla Public
// ===BEGIN ICANN DOMAINS===
com
ru
// комментарий
co.uk   // хвост строки после пробела не читается
*.ck
!www.ck
рф
москва.рф
// ===BEGIN PRIVATE DOMAINS===
github.io
*.compute.amazonaws.com
not a domain
`;

  it('оставляет правила из нескольких меток, шаблоны и исключения; IDN — в punycode', () => {
    expect(parseSuffixList(text, toAscii)).toEqual({
      rules: ['co.uk', 'github.io', 'xn--80adxhks.xn--p1ai'],
      wildcards: ['ck', 'compute.amazonaws.com'],
      exceptions: ['www.ck'],
    });
  });

  it('некорректные правила пропускаются', () => {
    expect(parseSuffixList('a.b\n*.c\n!d.c\n', () => null)).toEqual({
      rules: [],
      wildcards: [],
      exceptions: [],
    });
  });
});

describe('publicSuffixLabels и registrableDomain', () => {
  // Примеры по образцу проверочной таблицы publicsuffix.org.
  it.each([
    // [хост, меток в суффиксе, сайт]
    ['example.com', 1, 'example.com'],
    ['a.b.example.com', 1, 'example.com'],
    ['com', 1, 'com'],
    // Зоны, которой нет в списке, хватает правила по умолчанию.
    ['example.unknownzone', 1, 'example.unknownzone'],
    ['localhost', 1, 'localhost'],
    // Суффикс из двух меток.
    ['example.co.uk', 2, 'example.co.uk'],
    ['www.example.co.uk', 2, 'example.co.uk'],
    ['co.uk', 2, 'co.uk'],
    ['uk', 1, 'uk'],
    // Частные суффиксы.
    ['user.github.io', 2, 'user.github.io'],
    ['a.user.github.io', 2, 'user.github.io'],
    ['github.io', 2, 'github.io'],
    ['kino.pp.ua', 2, 'kino.pp.ua'],
    ['bucket.s3.amazonaws.com', 3, 'bucket.s3.amazonaws.com'],
    ['amazonaws.com', 1, 'amazonaws.com'],
    // Шаблон «*.ck» и исключение «!www.ck».
    ['b.ck', 2, 'b.ck'],
    ['a.b.ck', 2, 'a.b.ck'],
    ['www.ck', 1, 'www.ck'],
    ['x.www.ck', 1, 'www.ck'],
    ['ck', 1, 'ck'],
    // Шаблон и исключение под суффиксом из двух меток.
    ['a.b.kawasaki.jp', 3, 'a.b.kawasaki.jp'],
    ['x.a.b.kawasaki.jp', 3, 'a.b.kawasaki.jp'],
    ['city.kawasaki.jp', 2, 'city.kawasaki.jp'],
    ['www.city.kawasaki.jp', 2, 'city.kawasaki.jp'],
  ])('%s → суффикс из %i, сайт %s', (host, labels, site) => {
    expect(publicSuffixLabels(host, TEST_PSL)).toBe(labels);
    expect(registrableDomain(host, TEST_PSL)).toBe(site);
  });

  it('IP-адрес — сам себе сайт', () => {
    expect(registrableDomain('192.168.0.1', TEST_PSL)).toBe('192.168.0.1');
  });

  it('с пустым списком суффикс — всегда последняя метка', () => {
    // Пустой список: суффикс — всегда последняя метка (правило PSL по умолчанию).
    const empty = prepareSuffixList({ rules: [], wildcards: [], exceptions: [] });
    expect(registrableDomain('www.example.co.uk', empty)).toBe('co.uk');
  });
});

describe('hostEntities', () => {
  it('пары [entity, домен] для хоста и родительских доменов до сайта', () => {
    expect(hostEntities('www.kino.co.uk', TEST_PSL)).toEqual([
      ['www.kino.*', 'www.kino.co.uk'],
      ['kino.*', 'kino.co.uk'],
    ]);
    expect(hostEntities('mail.yandex.ru', TEST_PSL)).toEqual([
      ['mail.yandex.*', 'mail.yandex.ru'],
      ['yandex.*', 'yandex.ru'],
    ]);
    expect(hostEntities('fmovies.to', TEST_PSL)).toEqual([['fmovies.*', 'fmovies.to']]);
  });

  it('чужой поддомен с тем же именем — не тот сайт', () => {
    const entities = (host: string): string[] => hostEntities(host, TEST_PSL).map(([e]) => e);
    // «eda.*» — это eda.ru, а не раздел Яндекса; «oxy.*» — не поддомен чужой компании.
    expect(entities('eda.yandex.ru')).toEqual(['eda.yandex.*', 'yandex.*']);
    expect(entities('oxy.company.com')).toEqual(['oxy.company.*', 'company.*']);
    expect(entities('radio.ya.ru')).toEqual(['radio.ya.*', 'ya.*']);
  });

  it('суффиксы из нескольких меток: сайт на них — под entity', () => {
    expect(hostEntities('kino.pp.ua', TEST_PSL)).toEqual([['kino.*', 'kino.pp.ua']]);
    expect(hostEntities('kino.pages.dev', TEST_PSL)).toEqual([['kino.*', 'kino.pages.dev']]);
    expect(hostEntities('www.kino.github.io', TEST_PSL)).toEqual([
      ['www.kino.*', 'www.kino.github.io'],
      ['kino.*', 'kino.github.io'],
    ]);
  });

  it('сам суффикс, IP-адрес и пустой хост entity не имеют', () => {
    expect(hostEntities('co.uk', TEST_PSL)).toEqual([]);
    expect(hostEntities('github.io', TEST_PSL)).toEqual([]);
    expect(hostEntities('com', TEST_PSL)).toEqual([]);
    expect(hostEntities('192.168.0.1', TEST_PSL)).toEqual([]);
    expect(hostEntities('', TEST_PSL)).toEqual([]);
  });

  it('hostKeys — хост, родительские домены и entity', () => {
    expect(hostKeys('www.google.co.uk', TEST_PSL)).toEqual([
      'www.google.co.uk',
      'google.co.uk',
      'co.uk',
      'uk',
      'www.google.*',
      'google.*',
    ]);
  });

  it('список из файла пакета готовится без потерь', () => {
    expect([...TEST_PSL.rules].sort()).toEqual(TEST_PSL_FILE.rules);
  });
});
