// Разбор сетевого фильтра ABP/uBO/AdGuard: строка делится на «@@», шаблон адреса и модификаторы
// («$third-party,domain=…»), модификаторы — в ParsedOptions. Правила DNR по ним строит network.ts.
import { toAsciiHostname } from '../shared/domain.ts';
import {
  REQUEST_METHODS,
  type DnrHeaderCondition,
  type DomainType,
  type RequestMethod,
  type ResourceType,
} from './dnr-types.ts';
import type { DomainList } from './popup.ts';
import { skip, type Skip } from './reasons.ts';

/** Псевдонимы модификаторов (uBO, AdGuard) → имя, под которым модификатор разбирается. */
const OPTION_ALIASES: Readonly<Record<string, string>> = {
  '1p': 'first-party',
  '3p': 'third-party',
  beacon: 'ping',
  css: 'stylesheet',
  doc: 'document',
  ehide: 'elemhide',
  frame: 'subdocument',
  from: 'domain',
  ghide: 'generichide',
  queryprune: 'removeparam',
  'strict-third-party': 'strict3p',
  xhr: 'xmlhttprequest',
};

/** Имя модификатора без псевдонимов и в нижнем регистре; «~» сохраняется. */
export function canonicalOptionName(name: string): string {
  const lower = name.trim().toLowerCase();
  const negated = lower.startsWith('~');
  const bare = negated ? lower.slice(1) : lower;
  return (negated ? '~' : '') + (OPTION_ALIASES[bare] ?? bare);
}

const TYPE_OPTIONS: Readonly<Record<string, ResourceType>> = {
  script: 'script',
  image: 'image',
  stylesheet: 'stylesheet',
  object: 'object',
  xmlhttprequest: 'xmlhttprequest',
  subdocument: 'sub_frame',
  media: 'media',
  font: 'font',
  ping: 'ping',
  websocket: 'websocket',
  other: 'other',
};

/** Известные модификаторы, которые сознательно не поддерживаются (DNR не умеет или вне рамок). */
const UNSUPPORTED_OPTIONS = new Set([
  'app',
  'cname',
  'content',
  'extension',
  'genericblock',
  'hls',
  'inline-font',
  'inline-script',
  'ipaddress',
  'jsinject',
  'jsonprune',
  'network',
  'object-subrequest',
  'referrerpolicy',
  'removeheader',
  'replace',
  'shide',
  'sitekey',
  'specifichide',
  'stealth',
  'strict-first-party',
  'strict1p',
  'uritransform',
  'urlblock',
  'urlskip',
  'urltransform',
  'webrtc',
]);

// Как в Adblock Plus: опции — это `$` в конце строки, за которым идёт список name[=value] через запятую.
// Значение может содержать экранированную запятую «\,» (uBO) — например, в $csp.
const OPTIONS_RE = /\$(~?[\w-]+(?:=(?:\\,|[^,])*)?(?:,~?[\w-]+(?:=(?:\\,|[^,])*)?)*)$/;

/** «noopjs:5» — приоритет перенаправления в uBO; в DNR не нужен. */
const REDIRECT_PRIORITY_SUFFIX_RE = /:-?\d+$/;

export type RedirectOption = { readonly name: string; readonly ruleOnly: boolean };

export interface ParsedOptions {
  types: Set<ResourceType>;
  notTypes: Set<ResourceType>;
  all: boolean;
  popup: boolean;
  popunder: boolean;
  document: boolean;
  elemhide: boolean;
  generichide: boolean;
  important: boolean;
  matchCase: boolean;
  domainType: DomainType | null;
  includeDomains: string[];
  excludeDomains: string[];
  /** Entity из $domain= («site.*»): для них получаются шаблоны динамических правил. */
  includeEntities: string[];
  requestInclude: string[];
  requestExclude: string[];
  /** $domain= и $to= как в фильтре, вместе с entity («site.*»): для таблицы всплывающих окон. */
  from: DomainList;
  to: DomainList;
  /** Почему из фильтра не получится правило DNR (entity в доменах); null — препятствий нет. */
  dnrProblem: Skip | null;
  methods: Set<RequestMethod>;
  notMethods: Set<RequestMethod>;
  redirect: RedirectOption | null;
  /** '' — весь query; null — модификатора нет. */
  removeparam: string | null;
  csp: string | null;
  permissions: string | null;
  cookie: string | null;
  /** $header=…: условие по заголовку ответа. */
  header: DnrHeaderCondition | null;
}

/** Модификатор указан, но без значения (для исключений: «любое значение»). */
export const NO_VALUE = '';

function splitList(value: string): string[] {
  return value
    .split('|')
    .map((item) => item.trim())
    .filter((item) => item !== '');
}

interface ParsedDomains {
  /** Обычные домены. */
  readonly include: string[];
  readonly exclude: string[];
  /** Entity («site.*» — сайт на любом домене верхнего уровня). */
  readonly includeEntities: string[];
  readonly excludeEntities: string[];
}

/** Список доменов модификатора: обычные домены и entity — отдельно. */
function parseDomainList(value: string): ParsedDomains | Skip {
  const include = new Set<string>();
  const exclude = new Set<string>();
  const includeEntities = new Set<string>();
  const excludeEntities = new Set<string>();
  for (const item of splitList(value)) {
    const negated = item.startsWith('~');
    const name = negated ? item.slice(1) : item;
    const entity = name.endsWith('.*');
    const ascii = toAsciiHostname(entity ? name.slice(0, -2) : name, { allowSingleLabel: true });
    if (!ascii) return skip('invalid-domain');
    if (entity) (negated ? excludeEntities : includeEntities).add(`${ascii}.*`);
    else (negated ? exclude : include).add(ascii);
  }
  const sorted = (set: Set<string>): string[] => [...set].sort();
  return {
    include: sorted(include),
    exclude: sorted(exclude),
    includeEntities: sorted(includeEntities),
    excludeEntities: sorted(excludeEntities),
  };
}

/**
 * Entity в $to= и $denyallow= DNR не выражает. Если в списке «куда» есть и обычные домены, entity
 * отбрасываются: правило сужается до обычных доменов, а не пропадает целиком. Исключаемую entity
 * («~site.*») и список из одних entity отбросить нельзя — правило стало бы шире, чем задумано.
 * Для $domain= entity дают шаблон динамического правила; мешает только «~site.*».
 */
function entityProblem(domains: ParsedDomains, dropEntities = true): Skip | null {
  if (domains.excludeEntities.length > 0) return skip('entity-domain');
  if (domains.includeEntities.length === 0) return null;
  return dropEntities && domains.include.length > 0 ? null : skip('entity-domain');
}

function parseMethods(value: string, options: ParsedOptions): Skip | null {
  for (const item of splitList(value.toLowerCase())) {
    const negated = item.startsWith('~');
    const name = (negated ? item.slice(1) : item) as RequestMethod;
    if (!REQUEST_METHODS.includes(name)) return skip('unsupported-option', 'method');
    (negated ? options.notMethods : options.methods).add(name);
  }
  return null;
}

/** Снимает экранирование запятых «\,» в значении модификатора. */
const unescapeValue = (value: string): string => value.replace(/\\,/g, ',');

/** Разбивает строку модификаторов по запятым, не разрывая экранированные «\,». */
function splitOptions(text: string): string[] {
  const parts: string[] = [];
  let current = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\' && text[i + 1] === ',') {
      current += '\\,';
      i++;
    } else if (c === ',') {
      parts.push(current);
      current = '';
    } else {
      current += c;
    }
  }
  parts.push(current);
  return parts;
}

/**
 * $header=имя[:значение] — фильтр действует на ответ с таким заголовком. Значение — маска DNR
 * («*» — любые символы), «~значение» — заголовок есть, но значение другое. Значение-выражение
 * («/…/») DNR не умеет; списки uBO дублируют такие фильтры масками.
 */
function parseHeaderOption(value: string): DnrHeaderCondition | Skip {
  const colon = value.indexOf(':');
  const header = (colon < 0 ? value : value.slice(0, colon)).trim().toLowerCase();
  if (!/^[a-z0-9_-]+$/.test(header)) return skip('invalid-option-value', 'header');
  const rest = colon < 0 ? '' : value.slice(colon + 1).trim();
  const negated = rest.startsWith('~');
  const pattern = negated ? rest.slice(1) : rest;
  if (pattern === '') return negated ? skip('invalid-option-value', 'header') : { header };
  if (/^\/.+\/i?$/.test(pattern)) return skip('unsupported-option', 'header-regex');
  if (!VALID_HEADER_VALUE_RE.test(pattern)) return skip('invalid-option-value', 'header');
  return negated ? { header, excludedValues: [pattern] } : { header, values: [pattern] };
}

export function parseOptions(list: readonly string[]): ParsedOptions | Skip {
  const options: ParsedOptions = {
    types: new Set(),
    notTypes: new Set(),
    all: false,
    popup: false,
    popunder: false,
    document: false,
    elemhide: false,
    generichide: false,
    important: false,
    matchCase: false,
    domainType: null,
    includeDomains: [],
    excludeDomains: [],
    includeEntities: [],
    requestInclude: [],
    requestExclude: [],
    from: { include: [], exclude: [] },
    to: { include: [], exclude: [] },
    dnrProblem: null,
    methods: new Set(),
    notMethods: new Set(),
    redirect: null,
    removeparam: null,
    csp: null,
    permissions: null,
    cookie: null,
    header: null,
  };
  for (const raw of list) {
    const eq = raw.indexOf('=');
    const nameWithNegation = canonicalOptionName(eq < 0 ? raw : raw.slice(0, eq));
    const value = eq < 0 ? undefined : unescapeValue(raw.slice(eq + 1));
    const negated = nameWithNegation.startsWith('~');
    const name = negated ? nameWithNegation.slice(1) : nameWithNegation;

    const type = TYPE_OPTIONS[name];
    if (type) {
      (negated ? options.notTypes : options.types).add(type);
      continue;
    }
    // «$_», «$___» — пустой модификатор AdGuard/uBO для читаемости, ничего не значит.
    if (/^_+$/.test(name)) continue;
    // «$reason=tracker» (uBO) — аннотация для составителей списков, на действие не влияет.
    if (name === 'reason') continue;
    switch (name) {
      case 'document':
        // $~document у блокирующего правила ничего не меняет: DNR по умолчанию не трогает main_frame.
        if (!negated) options.document = true;
        break;
      case 'all':
        options.all = true;
        break;
      case 'third-party':
        options.domainType = negated ? 'firstParty' : 'thirdParty';
        break;
      case 'first-party':
        options.domainType = negated ? 'thirdParty' : 'firstParty';
        break;
      // Строгий third-party (другой хост, а не другой сайт) в DNR не выразить; «другой сайт» —
      // сужение условия, поэтому безопасно.
      case 'strict3p':
        options.domainType = 'thirdParty';
        break;
      case 'domain': {
        if (!value) return skip('invalid-domain');
        const domains = parseDomainList(value);
        if ('skip' in domains) return domains;
        if (domains.excludeEntities.length > 0) options.dnrProblem ??= skip('entity-domain');
        options.includeDomains = domains.include;
        options.excludeDomains = domains.exclude;
        options.includeEntities = domains.includeEntities;
        options.from = {
          include: [...domains.include, ...domains.includeEntities],
          exclude: [...domains.exclude, ...domains.excludeEntities],
        };
        break;
      }
      case 'to': {
        if (!value) return skip('invalid-domain');
        const domains = parseDomainList(value);
        if ('skip' in domains) return domains;
        options.dnrProblem ??= entityProblem(domains);
        options.requestInclude = domains.include;
        options.requestExclude = [...new Set([...options.requestExclude, ...domains.exclude])];
        options.to = {
          include: [...domains.include, ...domains.includeEntities],
          exclude: [...options.to.exclude, ...domains.exclude, ...domains.excludeEntities],
        };
        break;
      }
      case 'denyallow': {
        if (!value) return skip('invalid-domain');
        const domains = parseDomainList(value);
        if ('skip' in domains) return domains;
        if (domains.exclude.length + domains.excludeEntities.length > 0) {
          return skip('invalid-domain');
        }
        // Здесь домены — исключения из правила: без entity оно блокировало бы больше.
        options.dnrProblem ??= entityProblem(domains, false);
        options.requestExclude = [...new Set([...options.requestExclude, ...domains.include])];
        options.to = {
          include: options.to.include,
          exclude: [...options.to.exclude, ...domains.include, ...domains.includeEntities],
        };
        break;
      }
      case 'method': {
        if (!value) return skip('unsupported-option', 'method');
        const problem = parseMethods(value, options);
        if (problem) return problem;
        break;
      }
      case 'important':
        options.important = true;
        break;
      case 'match-case':
        options.matchCase = !negated;
        break;
      case 'elemhide':
        options.elemhide = true;
        break;
      case 'generichide':
        options.generichide = true;
        break;
      case 'redirect':
      case 'redirect-rule':
        options.redirect = {
          name: (value ?? NO_VALUE).replace(REDIRECT_PRIORITY_SUFFIX_RE, ''),
          ruleOnly: name === 'redirect-rule',
        };
        break;
      // Старые короткие формы uBO и $rewrite из ABP — те же перенаправления на заглушки.
      case 'empty':
        options.redirect = { name: 'empty', ruleOnly: false };
        break;
      case 'mp4':
        options.redirect = { name: 'noopmp4-1s', ruleOnly: false };
        options.types.add('media');
        break;
      case 'rewrite':
        if (!value?.startsWith('abp-resource:')) return skip('unsupported-option', 'rewrite');
        options.redirect = { name: value, ruleOnly: false };
        break;
      case 'removeparam':
        options.removeparam = value ?? NO_VALUE;
        break;
      case 'csp':
        options.csp = value ?? NO_VALUE;
        break;
      case 'permissions':
        // Несколько директив AdGuard и uBO разделяют «|»; в заголовке — запятая.
        options.permissions = splitList(value ?? NO_VALUE).join(', ');
        break;
      case 'cookie':
        options.cookie = value ?? NO_VALUE;
        break;
      case 'header': {
        const header = parseHeaderOption(value ?? NO_VALUE);
        if ('skip' in header) return header;
        options.header = header;
        break;
      }
      case 'popup':
        if (!negated) options.popup = true;
        break;
      case 'popunder':
        if (!negated) options.popunder = true;
        break;
      case 'badfilter':
        return skip('badfilter');
      default:
        return UNSUPPORTED_OPTIONS.has(name)
          ? skip('unsupported-option', name)
          : skip('unknown-option', name);
    }
  }
  return options;
}

/** Значение заголовка: видимые ASCII и пробелы, без переводов строк. */
export const VALID_HEADER_VALUE_RE = /^[\x20-\x7e]+$/;

export interface NetworkFilterParts {
  readonly exception: boolean;
  readonly pattern: string;
  /** Модификаторы как в строке фильтра (экранирование «\,» сохранено). */
  readonly options: readonly string[];
}

/** Делит строку сетевого фильтра на «@@», шаблон и модификаторы. */
export function splitNetworkFilter(line: string): NetworkFilterParts {
  const exception = line.startsWith('@@');
  const text = exception ? line.slice(2) : line;
  const optionsMatch = OPTIONS_RE.exec(text);
  return {
    exception,
    pattern: optionsMatch ? text.slice(0, optionsMatch.index) : text,
    options: optionsMatch?.[1] ? splitOptions(optionsMatch[1]) : [],
  };
}
