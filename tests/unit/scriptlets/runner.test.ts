import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  documentHosts,
  exactEntityKeys,
  hostnameChain,
  lookupKeys,
  runScriptlets,
  selectCalls,
  takeSuffixLabels,
  wideEntityKeys,
  type ScriptletTable,
} from '../../../src/scriptlets/runner.ts';
import { SUFFIX_LABELS_KEY } from '../../../src/shared/scriptlet-keys.ts';

const table = (patch: Partial<ScriptletTable>): ScriptletTable => ({
  args: [],
  calls: [],
  hosts: [],
  generic: [],
  off: [],
  ...patch,
});

describe('ключи поиска', () => {
  it('цепочка родительских доменов', () => {
    expect(hostnameChain('a.b.example.com')).toEqual([
      'a.b.example.com',
      'b.example.com',
      'example.com',
      'com',
    ]);
    expect(hostnameChain('localhost')).toEqual(['localhost']);
  });

  it('entity хоста — при известной длине публичного суффикса', () => {
    expect(exactEntityKeys('www.site.co.uk', 2)).toEqual(['www.site.*', 'site.*']);
    expect(exactEntityKeys('www.site.co.uk', 1)).toEqual(['www.site.co.*', 'site.co.*', 'co.*']);
    expect(exactEntityKeys('site.com', 1)).toEqual(['site.*']);
    // Хост — сам суффикс, или суффикс длиннее хоста (IP-адрес): entity нет.
    expect(exactEntityKeys('co.uk', 2)).toEqual([]);
    expect(exactEntityKeys('192.168.0.1', 4)).toEqual([]);
  });

  it('без длины суффикса entity самого хоста годятся только для исключений', () => {
    expect(lookupKeys('www.site.com')).toEqual({
      apply: ['www.site.com', 'site.com', 'com'],
      exceptOnly: ['www.site.*', 'www.*', 'site.*'],
    });
    expect(lookupKeys('www.site.com', [], 1)).toEqual({
      apply: ['www.site.com', 'site.com', 'com', 'www.site.*', 'site.*'],
      exceptOnly: [],
    });
  });

  it('entity страниц-предков — широкие: длины их суффиксов бандл не знает', () => {
    expect(wideEntityKeys(hostnameChain('www.site.co.uk'))).toEqual(
      expect.arrayContaining(['site.co.*', 'site.*', 'www.site.*', 'co.*']),
    );
    expect(wideEntityKeys(['localhost'])).toEqual([]);
  });

  it('«host>>» ищется только для страниц-предков, не для самого документа', () => {
    const keys = lookupKeys('player.com', ['site.com'], 1).apply;
    expect(keys).toContain('player.com');
    expect(keys).toContain('player.*');
    expect(keys).toContain('site.com>>');
    expect(keys).toContain('site.*>>');
    expect(keys).not.toContain('player.com>>');
  });

  it('takeSuffixLabels читает число помощника и удаляет свойство', () => {
    const holder: Record<string, unknown> = { [SUFFIX_LABELS_KEY]: 2, other: 1 };
    expect(takeSuffixLabels(holder)).toBe(2);
    expect(holder).toEqual({ other: 1 });
    expect(takeSuffixLabels(holder)).toBeUndefined();
    // Не число помощника — как будто его не было.
    for (const junk of [0, -1, 1.5, '2', null, {}]) {
      expect(takeSuffixLabels({ [SUFFIX_LABELS_KEY]: junk })).toBeUndefined();
    }
  });

  it('хост документа и предков — из origin (в том числе для about:blank)', () => {
    expect(
      documentHosts({
        origin: 'https://Sub.Example.com:8443',
        ancestorOrigins: { length: 2, 0: 'https://top.com', 1: 'null' },
      }),
    ).toEqual({ own: 'sub.example.com', ancestors: ['top.com'] });
    expect(documentHosts({ origin: 'null' })).toEqual({ own: '', ancestors: [] });
  });
});

describe('selectCalls', () => {
  const base = table({
    calls: [[0], [0], [0], [0]],
    hosts: [
      ['example.com', [0, 1]],
      ['sub.example.com', [~1]],
      ['site.*', [2]],
      ['frame.host>>', [3]],
    ],
  });

  it('хост с поддоменами, исключение ~host', () => {
    expect(selectCalls(base, 'www.example.com')).toEqual([0, 1]);
    expect(selectCalls(base, 'a.sub.example.com')).toEqual([0]);
    expect(selectCalls(base, 'other.org')).toEqual([]);
  });

  it('entity — только при известной длине суффикса и только для самого сайта', () => {
    expect(selectCalls(base, 'site.net', [], 1)).toEqual([2]);
    expect(selectCalls(base, 'www.site.co.uk', [], 2)).toEqual([2]);
    // Имя «site» здесь — поддомен другого сайта.
    expect(selectCalls(base, 'site.company.com', [], 1)).toEqual([]);
    // Помощника перед бандлом не было — entity не применяются.
    expect(selectCalls(base, 'site.net')).toEqual([]);
  });

  it('выражение вместо домена сверяется с хостом документа; его исключение и отключение', () => {
    const patterned = table({
      calls: [[0], [0]],
      hosts: [['m.kino7.com', [~1]]],
      patterns: [
        ['/^(www|m)\\.kino\\d+\\.com$/', [0, 1]],
        ['/^m\\./', [~0]],
      ],
      off: ['/kino99/'],
    });
    expect(selectCalls(patterned, 'www.kino7.com')).toEqual([0, 1]);
    // «~/^m\\./» снимает вызов 0, «~m.kino7.com» — вызов 1.
    expect(selectCalls(patterned, 'm.kino7.com')).toEqual([]);
    expect(selectCalls(patterned, 'm.kino8.com')).toEqual([1]);
    // Хост фрейма-предка под выражение не подпадает, поддомен без «www» — тоже.
    expect(selectCalls(patterned, 'player.io', ['www.kino7.com'])).toEqual([]);
    expect(selectCalls(patterned, 'kino7.com')).toEqual([]);
    // «/kino99/#@#+js()» отключает все скриптлеты.
    expect(selectCalls(patterned, 'www.kino99.com')).toEqual([]);
  });

  it('«host>>» — во фреймах страниц этого хоста', () => {
    expect(selectCalls(base, 'player.io', ['frame.host'])).toEqual([3]);
    expect(selectCalls(base, 'frame.host')).toEqual([]);
  });

  it('исключения по entity действуют и без длины суффикса (обычный бандл без помощника)', () => {
    // Общее правило «##+js(x)» с исключением «yandex.*#@#+js(x)» и отключением «bank.*#@#+js()».
    const t = table({
      calls: [[0], [0]],
      generic: [0],
      hosts: [
        ['yandex.*', [~0]],
        ['kino.*', [1]],
      ],
      off: ['bank.*'],
    });
    expect(selectCalls(t, 'any.org')).toEqual([0]);
    expect(selectCalls(t, 'music.yandex.ru')).toEqual([]);
    expect(selectCalls(t, 'www.bank.com')).toEqual([]);
    // А вызов по entity без длины суффикса не применяется.
    expect(selectCalls(t, 'kino.tv')).toEqual([0]);
    expect(selectCalls(t, 'kino.tv', [], 1)).toEqual([0, 1]);
    // С известной длиной суффикса исключение — только для самого сайта.
    expect(selectCalls(t, 'music.yandex.ru', [], 1)).toEqual([]);
    expect(selectCalls(t, 'yandex.company.com', [], 1)).toEqual([0]);
    expect(selectCalls(t, 'yandex.company.com')).toEqual([]);
  });

  it('общие вызовы и «#@#+js()»', () => {
    const t = table({ calls: [[0]], generic: [0], hosts: [['bank.com', [~0]]], off: ['off.com'] });
    expect(selectCalls(t, 'any.org')).toEqual([0]);
    expect(selectCalls(t, 'www.bank.com')).toEqual([]);
    expect(selectCalls(t, 'sub.off.com')).toEqual([]);
    expect(selectCalls(t, '')).toEqual([]);
  });
});

describe('runScriptlets', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('вызывает функции с аргументами; ошибка одной не мешает остальным', () => {
    vi.stubGlobal('document', { location: { origin: 'https://www.example.com' } });
    const calls: unknown[][] = [];
    const ok = (...args: string[]) => calls.push(args);
    const broken = () => {
      throw new Error('boom');
    };
    runScriptlets(
      [broken, ok],
      table({
        args: ['adsEnabled', 'false'],
        calls: [
          [0, 0],
          [1, 0, 1],
        ],
        hosts: [['example.com', [0, 1]]],
      }),
    );
    expect(calls).toEqual([['adsEnabled', 'false']]);
  });

  it('длину суффикса берёт у скрипта-помощника и не оставляет её в глобальном объекте', () => {
    vi.stubGlobal('document', { location: { origin: 'https://www.kino.co.uk' } });
    const calls: string[] = [];
    const entityTable = table({
      args: ['x'],
      calls: [[0, 0]],
      hosts: [['kino.*', [0]]],
    });
    const holder = globalThis as Record<string, unknown>;
    // Помощник «….psl2.js»: суффикс «co.uk» — две метки, сайт — kino.co.uk.
    holder[SUFFIX_LABELS_KEY] = 2;
    runScriptlets([(arg) => calls.push(arg)], entityTable);
    expect(calls).toEqual(['x']);
    expect(SUFFIX_LABELS_KEY in holder).toBe(false);
    // Без помощника — и с неверной длиной суффикса — entity «kino.*» не подходит.
    runScriptlets([(arg) => calls.push(arg)], entityTable);
    holder[SUFFIX_LABELS_KEY] = 1;
    runScriptlets([(arg) => calls.push(arg)], entityTable);
    expect(calls).toEqual(['x']);
  });
});
