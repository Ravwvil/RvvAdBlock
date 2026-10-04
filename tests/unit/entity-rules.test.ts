import { describe, expect, it } from 'vitest';
import {
  addEntityHosts,
  ENTITY_RULE_ID_BASE,
  entityBlockIdRange,
  entityDynamicRules,
  matchEntities,
  MAX_ENTITY_HOSTS,
  normalizeEntityHosts,
  type EntityHosts,
  type EntityRulesFile,
} from '../../src/shared/entity-rules.ts';

describe('matchEntities', () => {
  const entities = new Set(['fmovies.*', 'mail.yandex.*', 'site.co.*', 'www.*']);

  it('находит entity и домен, которому она соответствует', () => {
    expect(matchEntities('fmovies.to', entities)).toEqual([['fmovies.*', 'fmovies.to']]);
    // Поддомен: правило DNR с доменом сайта покроет и его.
    expect(matchEntities('ww2.fmovies.to', entities)).toEqual([['fmovies.*', 'fmovies.to']]);
    expect(matchEntities('mail.yandex.ru', entities)).toEqual([
      ['mail.yandex.*', 'mail.yandex.ru'],
    ]);
  });

  it('домен верхнего уровня из нескольких частей', () => {
    expect(matchEntities('fmovies.co.uk', entities)).toEqual([['fmovies.*', 'fmovies.co.uk']]);
    expect(matchEntities('site.co.uk', entities)).toEqual([['site.co.*', 'site.co.uk']]);
  });

  it('не подходит: другое имя, entity как часть имени, хост из одной метки', () => {
    expect(matchEntities('notfmovies.to', entities)).toEqual([]);
    expect(matchEntities('yandex.ru', entities)).toEqual([]);
    expect(matchEntities('fmovies', entities)).toEqual([]);
    expect(matchEntities('fmovies.to', new Set())).toEqual([]);
  });

  it('заменяемая на «*» часть должна быть похожа на публичный суффикс', () => {
    const short = new Set(['oxy.*', 'fc.*', 'radio.*', 'www.*', 'fmovies.*']);
    // Поддомен чужого сайта с тем же именем — не сайт из entity.
    expect(matchEntities('www.example.com', short)).toEqual([]);
    expect(matchEntities('oxy.company.com', short)).toEqual([]);
    expect(matchEntities('fc.yahoo.com', short)).toEqual([]);
    expect(matchEntities('radio.ya.ru', short)).toEqual([]);
    expect(matchEntities('radio.yandex.ru', short)).toEqual([]);
    // Сам сайт — подходит, в том числе в национальной зоне с общим вторым уровнем.
    expect(matchEntities('oxy.st', short)).toEqual([['oxy.*', 'oxy.st']]);
    expect(matchEntities('cdn.fc.com.tr', short)).toEqual([['fc.*', 'fc.com.tr']]);
    // Суффиксы, которых приближение не знает: под entity не попадают.
    expect(matchEntities('fmovies.pp.ua', short)).toEqual([]);
    expect(matchEntities('fmovies.pages.dev', short)).toEqual([]);
  });
});

describe('запомненные хосты', () => {
  it('addEntityHosts добавляет только новые пары и не меняет список без нужды', () => {
    const learned: EntityHosts = [['a.*', 'a.com']];
    expect(addEntityHosts(learned, [['a.*', 'a.com']])).toBe(learned);
    expect(
      addEntityHosts(learned, [
        ['a.*', 'a.com'],
        ['a.*', 'a.net'],
      ]),
    ).toEqual([
      ['a.*', 'a.com'],
      ['a.*', 'a.net'],
    ]);
  });

  it('при переполнении вытесняются самые старые', () => {
    const full: EntityHosts = Array.from({ length: MAX_ENTITY_HOSTS }, (_, i) => [
      's.*',
      `s.t${i}`,
    ]);
    const next = addEntityHosts(full, [['s.*', 's.new']]);
    expect(next).toHaveLength(MAX_ENTITY_HOSTS);
    expect(next[0]).toEqual(['s.*', 's.t1']);
    expect(next.at(-1)).toEqual(['s.*', 's.new']);
  });

  it('normalizeEntityHosts отбрасывает повреждённые записи', () => {
    expect(normalizeEntityHosts(undefined)).toEqual([]);
    expect(normalizeEntityHosts('x')).toEqual([]);
    expect(normalizeEntityHosts([['a.*', 'a.com'], ['a.*'], [1, 2], 'x', null])).toEqual([
      ['a.*', 'a.com'],
    ]);
  });
});

describe('entityDynamicRules', () => {
  const file: EntityRulesFile = {
    blockCount: 2,
    templates: [
      {
        list: 'easylist',
        entities: ['kino.*', 'site.*'],
        field: 'initiatorDomains',
        rule: {
          priority: 1,
          action: { type: 'block' },
          condition: { urlFilter: '||ads.example^', resourceTypes: ['script'] },
        },
      },
      {
        list: 'ublock',
        entities: ['site.*'],
        field: 'initiatorDomains',
        rule: { priority: 1, action: { type: 'block' }, condition: { urlFilter: '/ad.js' } },
      },
      {
        list: 'ublock',
        entities: ['shop.*'],
        field: 'requestDomains',
        rule: {
          priority: 3,
          action: { type: 'modifyHeaders' },
          condition: { resourceTypes: ['main_frame'] },
        },
      },
    ],
  };
  const learned: EntityHosts = [
    ['site.*', 'site.org'],
    ['kino.*', 'kino.tv'],
    ['site.*', 'site.com'],
    ['shop.*', 'shop.co.uk'],
    ['unknown.*', 'unknown.com'],
  ];

  it('правило на шаблон включённого списка с запомненными хостами; домены отсортированы', () => {
    expect(entityDynamicRules(file, ['easylist', 'ublock'], learned)).toEqual([
      {
        id: ENTITY_RULE_ID_BASE,
        priority: 1,
        action: { type: 'block' },
        condition: {
          urlFilter: '||ads.example^',
          resourceTypes: ['script'],
          initiatorDomains: ['kino.tv', 'site.com', 'site.org'],
        },
      },
      {
        id: ENTITY_RULE_ID_BASE + 1,
        priority: 1,
        action: { type: 'block' },
        condition: { urlFilter: '/ad.js', initiatorDomains: ['site.com', 'site.org'] },
      },
      {
        id: ENTITY_RULE_ID_BASE + 2,
        priority: 3,
        action: { type: 'modifyHeaders' },
        condition: { resourceTypes: ['main_frame'], requestDomains: ['shop.co.uk'] },
      },
    ]);
  });

  it('выключенный список и шаблон без хостов правил не дают; id от порядка не зависят', () => {
    expect(entityDynamicRules(file, ['ublock'], [['shop.*', 'shop.ru']])).toEqual([
      expect.objectContaining({ id: ENTITY_RULE_ID_BASE + 2 }),
    ]);
    expect(entityDynamicRules(file, [], learned)).toEqual([]);
    expect(entityDynamicRules(file, ['easylist', 'ublock'], [])).toEqual([]);
  });

  it('entityBlockIdRange — id блокирующих правил', () => {
    expect(entityBlockIdRange(file)).toEqual({
      firstId: ENTITY_RULE_ID_BASE,
      blockMaxId: ENTITY_RULE_ID_BASE + 1,
    });
    expect(entityBlockIdRange({ blockCount: 0 }).blockMaxId).toBeLessThan(ENTITY_RULE_ID_BASE);
  });
});
