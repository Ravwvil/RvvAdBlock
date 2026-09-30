import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  documentHosts,
  entityKeys,
  hostnameChain,
  lookupKeys,
  runScriptlets,
  selectCalls,
  type ScriptletTable,
} from '../../../src/scriptlets/runner.ts';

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

  it('entity без списка публичных суффиксов — как в uBO Lite', () => {
    expect(entityKeys(hostnameChain('www.site.co.uk'))).toEqual(
      expect.arrayContaining(['site.co.*', 'site.*', 'www.site.*', 'co.*']),
    );
    expect(entityKeys(['localhost'])).toEqual([]);
  });

  it('«host>>» ищется только для страниц-предков, не для самого документа', () => {
    const keys = lookupKeys('player.com', ['site.com']);
    expect(keys).toContain('player.com');
    expect(keys).toContain('site.com>>');
    expect(keys).toContain('site.*>>');
    expect(keys).not.toContain('player.com>>');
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

  it('хост с поддоменами, исключение ~host, entity', () => {
    expect(selectCalls(base, 'www.example.com')).toEqual([0, 1]);
    expect(selectCalls(base, 'a.sub.example.com')).toEqual([0]);
    expect(selectCalls(base, 'site.net')).toEqual([2]);
    expect(selectCalls(base, 'other.org')).toEqual([]);
  });

  it('«host>>» — во фреймах страниц этого хоста', () => {
    expect(selectCalls(base, 'player.io', ['frame.host'])).toEqual([3]);
    expect(selectCalls(base, 'frame.host')).toEqual([]);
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
});
