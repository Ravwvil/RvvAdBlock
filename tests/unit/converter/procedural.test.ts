import { describe, expect, it } from 'vitest';
import { parseCosmeticFilter, type CosmeticFilter } from '../../../src/converter/cosmetic.ts';
import {
  compileExpression,
  normalizeDeclarations,
  type CompiledExpression,
} from '../../../src/converter/procedural.ts';
import { isSkip } from '../../../src/converter/reasons.ts';

function compiled(text: string, braces = false): CompiledExpression {
  const result = compileExpression(text, braces);
  if ('skip' in result) throw new Error(`«${text}»: ${result.skip} ${result.detail ?? ''}`);
  return result;
}

function parsed(line: string): CosmeticFilter {
  const result = parseCosmeticFilter(line);
  if (result === null || isSkip(result)) throw new Error(`«${line}»: ${JSON.stringify(result)}`);
  return result;
}

describe('обычный CSS вместо процедурного', () => {
  it(':-abp-has и :has с простым аргументом → родной :has', () => {
    expect(compiled('.topic-block:-abp-has(> [id^="adfox_"])')).toEqual({
      kind: 'hide',
      selector: '.topic-block:has(> [id^="adfox_"])',
    });
    expect(parsed('drive2.ru#?#div[class]:-abp-has(> div > .drom-logo)')).toMatchObject({
      kind: 'hide',
      selector: 'div[class]:has(> div > .drom-logo)',
      include: ['drive2.ru'],
    });
  });

  it('стиль с обычным селектором → CSS-правило с !important', () => {
    expect(parsed('u.gg###af-all:style(margin-top: 4em;)')).toMatchObject({
      kind: 'style',
      css: '#af-all{margin-top:4em!important}',
    });
    expect(
      parsed('ctnews.ru#$#body { overflow: auto !important; padding-right: 0 !important; }'),
    ).toMatchObject({
      kind: 'style',
      css: 'body{overflow:auto!important;padding-right:0!important}',
    });
    // «##sel {…}» в EasyList — тот же стиль.
    expect(parsed('justjared.com##[role="banner"] {top:0 !important}')).toMatchObject({
      kind: 'style',
      css: '[role="banner"]{top:0!important}',
    });
  });
});

describe('процедурные фильтры', () => {
  it('префикс, задачи по порядку и действие по умолчанию — скрыть', () => {
    expect(compiled('m.timesofindia.com p:has-text(/Ad:/):xpath(../../..)')).toMatchObject({
      kind: 'procedural',
      filter: {
        selector: 'm.timesofindia.com p',
        tasks: [
          ['has-text', '/Ad:/'],
          ['xpath', '../../..'],
        ],
        action: ['hide'],
      },
    });
  });

  it(':contains / :-abp-contains с кавычками, :upward числом и селектором, :nth-ancestor', () => {
    expect(compiled('div:has(> span:contains(/^Реклама:$/))')).toEqual({
      kind: 'procedural',
      filter: {
        selector: 'div',
        tasks: [['if', { selector: '> span', tasks: [['has-text', '/^Реклама:$/']] }]],
        action: ['hide'],
      },
    });
    expect(compiled('.item:has(a[href^="https://x"]):upward(div[class])')).toMatchObject({
      filter: { selector: '.item:has(a[href^="https://x"])', tasks: [['upward', 'div[class]']] },
    });
    expect(compiled('body div[data-ad]:nth-ancestor(1)')).toMatchObject({
      filter: { tasks: [['upward', 1]] },
    });
    expect(compiled('li:-abp-contains("Реклама")')).toMatchObject({
      filter: { tasks: [['has-text', 'Реклама']] },
    });
  });

  it('вложенный :has превращается в задачу, а не в недопустимый CSS', () => {
    expect(compiled('article:has(header:has(.sponsored))')).toEqual({
      kind: 'procedural',
      filter: {
        selector: 'article',
        tasks: [['if', { selector: 'header:has(.sponsored)', tasks: [] }]],
        action: ['hide'],
      },
    });
  });

  it(':not() с процедурным аргументом → if-not', () => {
    expect(compiled('.card:not(:has-text(Контент))')).toMatchObject({
      filter: {
        selector: '.card',
        tasks: [['if-not', { selector: '', tasks: [['has-text', 'Контент']] }]],
      },
    });
  });

  it('CSS после оператора — spath; действия :remove(), :remove-attr(), :style()', () => {
    expect(compiled('h2.widget-title:has-text(Advertisement) + div:remove()')).toMatchObject({
      filter: {
        selector: 'h2.widget-title',
        tasks: [
          ['has-text', 'Advertisement'],
          ['spath', ' + div'],
        ],
        action: ['remove'],
      },
    });
    expect(compiled('div:has-text(ad):remove-attr(onclick)')).toMatchObject({
      filter: { action: ['remove-attr', 'onclick'] },
    });
    expect(
      compiled('a[href]:matches-attr(href="/__cft__/"):upward(div):style(height: 0 !important;)'),
    ).toMatchObject({
      filter: {
        tasks: [
          ['matches-attr', ['^href$', ''], ['__cft__', '']],
          ['upward', 'div'],
        ],
        action: ['style', 'height:0!important'],
      },
    });
  });

  it('matches-css: литерал со звёздочкой и регулярное выражение, before/after', () => {
    expect(compiled('aside:matches-css(min-height:210px)')).toMatchObject({
      filter: { tasks: [['matches-css', '', 'min-height', ['^210px$', '']]] },
    });
    expect(compiled('div:matches-css-before(content: /ad/i)')).toMatchObject({
      filter: { tasks: [['matches-css', 'before', 'content', ['ad', 'i']]] },
    });
    expect(compiled('div:matches-css(background: rgb(0, 0, *))')).toMatchObject({
      filter: { tasks: [['matches-css', '', 'background', ['^rgb\\(0, 0, .*\\)$', '']]] },
    });
  });

  it('matches-path в начале, others, min-text-length, watch-attr', () => {
    expect(compiled(':matches-path(/^\\/$/) .banner')).toMatchObject({
      filter: {
        selector: '',
        tasks: [
          ['matches-path', '/^\\/$/'],
          ['spath', ' .banner'],
        ],
      },
    });
    expect(compiled('.container > center:others()')).toMatchObject({
      filter: { tasks: [['others']] },
    });
    expect(compiled('p:min-text-length(100):watch-attr(class, style)')).toMatchObject({
      filter: {
        tasks: [
          ['min-text-length', 100],
          ['watch-attr', 'class,style'],
        ],
      },
    });
  });

  it('AdGuard #$?#: стиль или { remove: true; }', () => {
    expect(
      parsed(
        'mail.ru#$?#div[slot="main-column"] > *:has(*:matches-css(height:90px)) { remove: true; }',
      ),
    ).toMatchObject({
      kind: 'procedural',
      procedural: {
        selector: 'div[slot="main-column"] > *',
        tasks: [['if', { selector: '*', tasks: [['matches-css', '', 'height', ['^90px$', '']]] }]],
        action: ['remove'],
      },
    });
    expect(parsed('a.ru#$?#div:has-text(ad) { visibility: hidden; }')).toMatchObject({
      procedural: { action: ['style', 'visibility:hidden!important'] },
    });
  });

  it('ключ процедурного фильтра — выражение: по нему работают исключения', () => {
    const rule = parsed('a.ru##div:has-text(ad)');
    const exception = parsed('a.ru#@#div:has-text(ad)');
    expect(rule.selector).toBe(exception.selector);
    expect(exception.exception).toBe(true);
  });

  it('недопустимое пропускается', () => {
    const reason = (text: string, braces = false) => {
      const r = compileExpression(text, braces);
      return 'skip' in r ? `${r.skip}${r.detail ? ':' + r.detail : ''}` : 'ok';
    };
    expect(reason('div:shadow(.x)')).toBe('procedural-unsupported:shadow');
    expect(reason('div:has-text(/[/)')).toBe('procedural-invalid:regex');
    expect(reason('div:remove() .x')).toBe('procedural-invalid:after-action');
    expect(reason('div:has(span:remove())')).toBe('procedural-invalid:nested-action');
    expect(reason('div:upward(0)')).toBe('procedural-invalid:upward');
    expect(reason('div { background: url(//evil) }', true)).toBe('style-invalid:unsafe');
  });
});

describe('объявления стиля', () => {
  it('добавляется !important, опасное отклоняется', () => {
    expect(normalizeDeclarations('height: 1px; min-height: 0 !important')).toBe(
      'height:1px!important;min-height:0!important',
    );
    for (const bad of [
      'background: url(x)',
      'behavior: url(x.htc)',
      '}body{color:red',
      '@import "x"',
      'width: expression(alert(1))',
      '',
    ]) {
      expect(normalizeDeclarations(bad), bad).toHaveProperty('skip');
    }
  });
});
