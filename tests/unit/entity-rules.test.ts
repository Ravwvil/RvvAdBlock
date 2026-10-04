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
import { TEST_PSL } from './helpers/psl.ts';

describe('matchEntities', () => {
  const entities = new Set(['fmovies.*', 'mail.yandex.*', 'oxy.*', 'radio.*', 'www.*']);
  const match = (host: string) => matchEntities(host, entities, TEST_PSL);

  it('находит entity и домен, которому она соответствует', () => {
    expect(match('fmovies.to')).toEqual([['fmovies.*', 'fmovies.to']]);
    // Поддомен: правило DNR с доменом сайта покроет и его.
    expect(match('ww2.fmovies.to')).toEqual([['fmovies.*', 'fmovies.to']]);
    expect(match('mail.yandex.ru')).toEqual([['mail.yandex.*', 'mail.yandex.ru']]);
  });

  it('суффикс из нескольких меток: сайт на нём — под entity', () => {
    expect(match('fmovies.co.uk')).toEqual([['fmovies.*', 'fmovies.co.uk']]);
    expect(match('fmovies.pp.ua')).toEqual([['fmovies.*', 'fmovies.pp.ua']]);
    expect(match('www.fmovies.pages.dev')).toEqual([['fmovies.*', 'fmovies.pages.dev']]);
  });

  it('не подходит: другое имя, чужой поддомен с тем же именем, хост из одной метки', () => {
    expect(match('notfmovies.to')).toEqual([]);
    expect(match('yandex.ru')).toEqual([]);
    expect(match('fmovies')).toEqual([]);
    // Имя entity здесь — лишь поддомен другого сайта.
    expect(match('oxy.company.com')).toEqual([]);
    expect(match('radio.ya.ru')).toEqual([]);
    expect(match('www.example.com')).toEqual([]);
    expect(matchEntities('fmovies.to', new Set(), TEST_PSL)).toEqual([]);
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
    expect(entityDynamicRules(file, ['easylist', 'ublock'], learned, TEST_PSL)).toEqual([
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
    expect(entityDynamicRules(file, ['ublock'], [['shop.*', 'shop.ru']], TEST_PSL)).toEqual([
      expect.objectContaining({ id: ENTITY_RULE_ID_BASE + 2 }),
    ]);
    expect(entityDynamicRules(file, [], learned, TEST_PSL)).toEqual([]);
    expect(entityDynamicRules(file, ['easylist', 'ublock'], [], TEST_PSL)).toEqual([]);
  });

  it('запомненные пары перепроверяются по списку публичных суффиксов', () => {
    // Пара с чужим поддоменом могла остаться в хранилище от прежней сборки расширения.
    const hosts: EntityHosts = [
      ['site.*', 'site.company.com'],
      ['site.*', 'site.pp.ua'],
      ['site.*', 'site.org'],
      ['kino.*', 'www.kino.tv'],
    ];
    expect(
      entityDynamicRules(file, ['easylist'], hosts, TEST_PSL).map((rule) => rule.condition),
    ).toEqual([
      {
        urlFilter: '||ads.example^',
        resourceTypes: ['script'],
        initiatorDomains: ['site.org', 'site.pp.ua'],
      },
    ]);
  });

  it('entityBlockIdRange — id блокирующих правил', () => {
    expect(entityBlockIdRange(file)).toEqual({
      firstId: ENTITY_RULE_ID_BASE,
      blockMaxId: ENTITY_RULE_ID_BASE + 1,
    });
    expect(entityBlockIdRange({ blockCount: 0 }).blockMaxId).toBeLessThan(ENTITY_RULE_ID_BASE);
  });
});
