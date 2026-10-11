// Конвертация сетевого фильтра ABP/uBO/AdGuard в правила declarativeNetRequest.
// Поддерживаемое подмножество: ||, |, ^, *, @@, /regex/, $third-party/$~third-party, $domain=,
// типы ресурсов (в т. ч. с ~), $important, $match-case, $document, $elemhide, $generichide,
// $redirect/$redirect-rule (заглушки uBO), $removeparam, $csp, $permissions, $cookie,
// $denyallow, $to, $method, $all, $strict3p. $popup даёт не правило DNR, а запись таблицы
// всплывающих окон (src/converter/popup.ts).
import { isIPv4, isValidHostname, toAsciiHostname } from '../shared/domain.ts';
import {
  ALL_RESOURCE_TYPES,
  PRIORITY,
  REQUEST_METHODS,
  type DnrAction,
  type DnrCondition,
  type DnrHeaderCondition,
  type DnrRuleDraft,
  type DomainType,
  type RequestMethod,
  type ResourceType,
} from './dnr-types.ts';
import { popupFilter, type DomainList, type PopupFilter } from './popup.ts';
import { isSkip, skip, type Skip } from './reasons.ts';

export type HostExceptionKind = 'elemhide' | 'generichide';

/** Отключение косметики на доменах (из @@…$elemhide, @@…$generichide, @@…$document). */
export interface HostException {
  readonly kind: HostExceptionKind;
  readonly domains: readonly string[];
  /** Из @@…$document: на странице не работают и скриптлеты. */
  readonly document?: true;
}

/** Модификаторы, которые меняют запрос, а не блокируют его. У них свои исключения. */
export type ModifierKind = 'redirect' | 'removeparam' | 'csp' | 'permissions' | 'cookie';

export interface RuleModifier {
  readonly kind: ModifierKind;
  /** Путь заглушки, имя параметра, значение заголовка; null — «любое». */
  readonly value: string | null;
}

/**
 * Исключение вида `@@…$redirect`, `@@…$removeparam=x`, `@@…$csp`: отменяет модификатор,
 * но не блокировку. В DNR так не записать (allow-правило разрешило бы и сам запрос), поэтому
 * такие исключения применяются к правилам при сборке ruleset (см. applyModifierExceptions).
 */
export interface ModifierException extends RuleModifier {
  /** Шаблон URL исключения (urlFilter или regex); null — шаблона нет. */
  readonly pattern: string | null;
  /** Хост из шаблона «||host…»; null — шаблона нет или хост из него не выделить. */
  readonly host: string | null;
  /** Шаблон — только хост («||host^»), без пути. */
  readonly hostOnly: boolean;
  /** $domain= исключения: страницы, на которых модификатор отменяется. */
  readonly includeDomains: readonly string[];
  /** Типы запросов исключения; пусто — любые. */
  readonly types: readonly ResourceType[];
}

export interface ConvertedRule {
  readonly rule: DnrRuleDraft;
  /** Для правил вида `||host^` — host; такие правила с одинаковыми опциями сливаются в requestDomains. */
  readonly mergeHost: string | null;
  /** Какой модификатор реализует правило (для исключений модификаторов). */
  readonly modifier?: RuleModifier;
  /**
   * Что остаётся, если исключение отменит модификатор: $redirect — это блокировка плюс подмена,
   * и @@…$redirect отменяет только подмену.
   */
  readonly fallback?: DnrRuleDraft;
  /**
   * Правило из $redirect-rule: «подменить, только если запрос заблокирован». DNR так не умеет,
   * поэтому правило остаётся в сборке, только если запросы к этому хосту блокируются всегда
   * (см. resolveRedirectRules); иначе оно подменяло бы и обычные ресурсы сайта.
   */
  readonly onlyIfBlocked?: string;
  /**
   * Шаблон правила для entity («site.*» в $domain=): в статический ruleset не входит. В условии
   * вместо доменов стоит ENTITY_PLACEHOLDER; service worker создаёт по шаблону динамическое
   * правило для хостов, подходящих под эти entity (см. src/converter/entity-rules.ts).
   */
  readonly entities?: readonly string[];
}

/** Домен-заглушка в условии шаблона правила для entity (зона .invalid не существует). */
export const ENTITY_PLACEHOLDER = 'entity.invalid';

export interface NetworkConversion {
  readonly rules: readonly ConvertedRule[];
  readonly hostExceptions: readonly HostException[];
  readonly modifierExceptions: readonly ModifierException[];
  /** Записи таблицы всплывающих окон ($popup, $all). */
  readonly popups: readonly PopupFilter[];
}

/**
 * Внешняя проверка regex (на этапе сборки — по результатам isRegexSupported из Chromium).
 * Возвращает null, если regex можно использовать, иначе причину пропуска.
 */
export type RegexVerifier = (regex: string, caseSensitive: boolean) => Skip | null;

/** Заглушка для $redirect в пакете расширения. */
export interface RedirectTarget {
  /** Путь в пакете: «/web_accessible_resources/noop.js». */
  readonly path: string;
  /** Типы запросов, которые можно подменить этой заглушкой. */
  readonly types: readonly ResourceType[];
}

/** Имя заглушки или псевдоним (AdGuard, ABP) → заглушка; null — такой нет. */
export type RedirectResolver = (name: string) => RedirectTarget | null;

export interface NetworkConversionOptions {
  readonly verifyRegex?: RegexVerifier;
  readonly resolveRedirect?: RedirectResolver;
}

const TYPE_OPTIONS: Readonly<Record<string, ResourceType>> = {
  script: 'script',
  image: 'image',
  stylesheet: 'stylesheet',
  css: 'stylesheet',
  object: 'object',
  xmlhttprequest: 'xmlhttprequest',
  xhr: 'xmlhttprequest',
  subdocument: 'sub_frame',
  frame: 'sub_frame',
  media: 'media',
  font: 'font',
  ping: 'ping',
  beacon: 'ping',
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

/** Максимальная длина исходника regex: грубая защита от лимита 2 КБ после компиляции в RE2. */
export const MAX_REGEX_SOURCE_LENGTH = 200;

/** Типы, к которым $removeparam применяется, если в фильтре типы не указаны. */
export const REMOVEPARAM_DEFAULT_TYPES: readonly ResourceType[] = [
  'main_frame',
  'sub_frame',
  'xmlhttprequest',
];

/** Документы: $csp и $permissions относятся к заголовкам ответа страницы или фрейма. */
const DOCUMENT_TYPES: readonly ResourceType[] = ['main_frame', 'sub_frame'];

// Как в Adblock Plus: опции — это `$` в конце строки, за которым идёт список name[=value] через запятую.
// Значение может содержать экранированную запятую «\,» (uBO) — например, в $csp.
const OPTIONS_RE = /\$(~?[\w-]+(?:=(?:\\,|[^,])*)?(?:,~?[\w-]+(?:=(?:\\,|[^,])*)?)*)$/;
const PATTERN_HOST_RE = /^\|\|([^/^:?*|]+)/;
const PLAIN_HOST_PATTERN_RE = /^\|\|([a-z0-9._-]+)\^$/;
const HOST_EXCEPTION_PATTERN_RE = /^\|\|([a-z0-9._-]+)(?:\^|\/)?\|?$/;
/** То же для entity: «||site.*^» — сайт на любом домене верхнего уровня. */
const ENTITY_EXCEPTION_PATTERN_RE = /^\|\|([a-z0-9._-]+)\.\*(?:\^|\/)?\|?$/;
/** «noopjs:5» — приоритет перенаправления в uBO; в DNR не нужен. */
const REDIRECT_PRIORITY_SUFFIX_RE = /:-?\d+$/;

type RedirectOption = { readonly name: string; readonly ruleOnly: boolean };

interface ParsedOptions {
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
const NO_VALUE = '';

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

function parseOptions(text: string): ParsedOptions | Skip {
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
  if (text === '') return options;
  for (const raw of splitOptions(text)) {
    const eq = raw.indexOf('=');
    const nameWithNegation = (eq < 0 ? raw : raw.slice(0, eq)).trim().toLowerCase();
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
    switch (name) {
      case 'document':
      case 'doc':
        // $~document у блокирующего правила ничего не меняет: DNR по умолчанию не трогает main_frame.
        if (!negated) options.document = true;
        break;
      case 'all':
        options.all = true;
        break;
      case 'third-party':
      case '3p':
        options.domainType = negated ? 'firstParty' : 'thirdParty';
        break;
      case 'first-party':
      case '1p':
        options.domainType = negated ? 'thirdParty' : 'firstParty';
        break;
      // Строгий third-party (другой хост, а не другой сайт) в DNR не выразить; «другой сайт» —
      // сужение условия, поэтому безопасно.
      case 'strict3p':
      case 'strict-third-party':
        options.domainType = 'thirdParty';
        break;
      case 'domain':
      case 'from': {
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
      case 'ehide':
        options.elemhide = true;
        break;
      case 'generichide':
      case 'ghide':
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
      case 'queryprune':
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

function convertRegex(body: string): DnrCondition | Skip {
  if (body.length > MAX_REGEX_SOURCE_LENGTH) return skip('regex-too-long');
  // RE2 не поддерживает lookahead/lookbehind, атомарные группы, обратные ссылки и possessive-квантификаторы.
  if (/\(\?[=!]|\(\?<[=!]|\(\?>|\\[1-9]|\\k<|[*+?}]\+/.test(body)) {
    return skip('regex-unsupported');
  }
  if (/[^\x20-\x7e]/.test(body)) return skip('regex-unsupported', 'non-ascii');
  try {
    new RegExp(body);
  } catch {
    return skip('regex-invalid');
  }
  return { regexFilter: body };
}

function convertUrlPattern(pattern: string): { urlFilter: string | null } | Skip {
  let p = pattern;
  // DNR запрещает шаблон, начинающийся с «||*» (документация предлагает «*»).
  if (p.startsWith('||*')) p = '*' + p.slice(3);
  if (/^\**$/.test(p)) return { urlFilter: null };
  if (/\s/.test(p)) return skip('invalid-pattern', 'whitespace');

  // «|» допустим только как якорь в начале («|», «||») и в конце.
  const body = p.replace(/^\|\|?/, '').replace(/\|$/, '');
  if (body.includes('|')) return skip('invalid-pattern', 'pipe');

  // IDN в части хоста → punycode.
  const hostMatch = PATTERN_HOST_RE.exec(p);
  if (hostMatch?.[1] && /[^\x21-\x7e]/.test(hostMatch[1])) {
    const ascii = toAsciiHostname(hostMatch[1], { allowSingleLabel: true });
    if (!ascii) return skip('invalid-pattern', 'idn');
    p = '||' + ascii + p.slice(2 + hostMatch[1].length);
  }
  // Остальной не-ASCII (путь, параметры) — percent-encoding, как в канонических URL у Chrome.
  p = p.replace(/[^\x21-\x7e]+/g, (s) => encodeURIComponent(s));
  return { urlFilter: p };
}

function uniqueSorted<T extends string>(values: Iterable<T>): T[] {
  return [...new Set(values)].sort();
}

/**
 * Домен для исключений косметики: из шаблона «||host^» или из $domain=, если шаблон пустой.
 * Для $elemhide и $generichide годится и entity «||site.*^»: косметика ищет по ключу «site.*».
 * Для $document — нет: скриптлеты отключаются по шаблонам адресов, а entity в них не выразить.
 */
function hostExceptionDomains(urlFilter: string | null, options: ParsedOptions): string[] | null {
  if (urlFilter === null) return options.includeDomains.length > 0 ? options.includeDomains : null;
  const pattern = urlFilter.toLowerCase();
  const m = HOST_EXCEPTION_PATTERN_RE.exec(pattern);
  if (m?.[1] && isValidHostname(m[1], { allowSingleLabel: true })) return [m[1]];
  const entity = options.document ? null : ENTITY_EXCEPTION_PATTERN_RE.exec(pattern);
  if (entity?.[1] && isValidHostname(entity[1], { allowSingleLabel: true })) {
    return [`${entity[1]}.*`];
  }
  return null;
}

/** Хост из начала шаблона «||host…» (для исключений модификаторов). */
function patternHost(urlFilter: string | null): string | null {
  if (urlFilter === null) return null;
  const m = /^\|\|([a-z0-9.-]+)(?:[\^/:?]|$)/.exec(urlFilter.toLowerCase());
  return m?.[1] && isValidHostname(m[1], { allowSingleLabel: true }) ? m[1] : null;
}

/**
 * Для документа верхнего уровня uBO сверяет $domain= с хостом самой страницы, а для остальных
 * запросов — с хостом страницы, из которой сделан запрос. В DNR это разные условия
 * (requestDomains и initiatorDomains), поэтому main_frame выносится в отдельное правило.
 */
function splitByDocumentScope(base: DnrCondition, types: readonly ResourceType[]): DnrCondition[] {
  const scoped = base.initiatorDomains !== undefined || base.excludedInitiatorDomains !== undefined;
  const sorted = uniqueSorted(types);
  if (!scoped || !sorted.includes('main_frame')) return [{ ...base, resourceTypes: sorted }];
  const { initiatorDomains, excludedInitiatorDomains, ...rest } = base;
  const others = sorted.filter((t) => t !== 'main_frame');
  const conditions: DnrCondition[] = others.length > 0 ? [{ ...base, resourceTypes: others }] : [];

  const top: DnrCondition = { ...rest, resourceTypes: ['main_frame'] };
  if (initiatorDomains) {
    // Адрес страницы должен подходить и под $domain=, и под $to=: остаётся их пересечение.
    const domains = rest.requestDomains
      ? intersectDomains(initiatorDomains, rest.requestDomains)
      : initiatorDomains;
    if (domains.length === 0) return conditions;
    top.requestDomains = domains;
  }
  if (excludedInitiatorDomains) {
    top.excludedRequestDomains = uniqueSorted([
      ...(rest.excludedRequestDomains ?? []),
      ...excludedInitiatorDomains,
    ]);
  }
  return [top, ...conditions];
}

/** Домены, входящие в оба списка: одинаковые или поддомен одного в другом (остаётся более узкий). */
function intersectDomains(a: readonly string[], b: readonly string[]): string[] {
  const out = new Set<string>();
  for (const x of a) {
    for (const y of b) {
      if (x === y || x.endsWith(`.${y}`)) out.add(x);
      else if (y.endsWith(`.${x}`)) out.add(y);
    }
  }
  return [...out].sort();
}

interface FilterContext {
  readonly exception: boolean;
  readonly options: ParsedOptions;
  readonly base: DnrCondition;
  readonly urlFilter: string | null;
  readonly hasUrl: boolean;
  readonly positive: ResourceType[];
  readonly negative: ResourceType[];
  readonly mergeHost: string | null;
  readonly withTypes: (condition: DnrCondition) => DnrCondition;
}

const empty = (): NetworkConversion => ({
  rules: [],
  hostExceptions: [],
  modifierExceptions: [],
  popups: [],
});

/** В фильтре названы типы запросов, к которым он относится (а не только $popup / $popunder). */
function hasRequestTypes(options: ParsedOptions): boolean {
  return (
    options.types.size > 0 ||
    options.notTypes.size > 0 ||
    options.all ||
    options.document ||
    options.elemhide ||
    options.generichide
  );
}

/** Какой модификатор задан в фильтре (первый по старшинству). */
function modifierOf(options: ParsedOptions): ModifierKind | null {
  if (options.redirect) return 'redirect';
  if (options.removeparam !== null) return 'removeparam';
  if (options.csp !== null) return 'csp';
  if (options.permissions !== null) return 'permissions';
  if (options.cookie !== null) return 'cookie';
  return null;
}

/** Исключение модификатора: @@…$redirect, @@…$removeparam, $redirect=none и т. п. */
function modifierException(
  kind: ModifierKind,
  ctx: FilterContext,
  conversionOptions: NetworkConversionOptions,
): NetworkConversion | Skip {
  const { options } = ctx;
  let value: string | null = null;
  switch (kind) {
    case 'redirect': {
      const name = options.redirect?.name ?? NO_VALUE;
      if (name !== NO_VALUE && name !== 'none') {
        const target = conversionOptions.resolveRedirect?.(name) ?? null;
        if (!target) return skip('redirect-unknown', name);
        value = target.path;
      }
      break;
    }
    case 'removeparam':
      value = options.removeparam || null;
      break;
    case 'csp':
      value = options.csp || null;
      break;
    case 'permissions':
      value = options.permissions || null;
      break;
    case 'cookie':
      value = null;
      break;
  }
  const host = patternHost(ctx.urlFilter);
  return {
    ...empty(),
    modifierExceptions: [
      {
        kind,
        value,
        pattern: ctx.urlFilter ?? ctx.base.regexFilter ?? null,
        host,
        hostOnly: host !== null && HOST_EXCEPTION_PATTERN_RE.test(ctx.urlFilter ?? ''),
        includeDomains: options.includeDomains,
        types: ctx.positive,
      },
    ],
  };
}

function redirectRules(
  ctx: FilterContext,
  conversionOptions: NetworkConversionOptions,
): NetworkConversion | Skip {
  const { options } = ctx;
  const redirect = options.redirect;
  if (!redirect || redirect.name === NO_VALUE) return skip('redirect-unknown');
  const target = conversionOptions.resolveRedirect?.(redirect.name) ?? null;
  if (!target) return skip('redirect-unknown', redirect.name);
  // «Перенаправить, только если запрос заблокирован» DNR не умеет. Безусловная подмена ломает
  // сайты: «*.svg#$image,redirect-rule=1x1.gif» заменил бы пустой картинкой все значки вида
  // sprite.svg#name, «||site.com^$image,1p,redirect-rule=…» — все картинки сайта. Поэтому
  // правило годится, только если известен хост и запросы к нему блокируются всегда: это
  // проверяется при сборке ruleset, когда собраны блокировки всех списков.
  const ruleHost = redirect.ruleOnly ? patternHost(ctx.urlFilter) : null;
  if (redirect.ruleOnly && ruleHost === null) return skip('redirect-rule-generic');

  const allowed = new Set(target.types);
  const types =
    ctx.positive.length > 0
      ? ctx.positive.filter((t) => allowed.has(t))
      : target.types.filter((t) => !options.notTypes.has(t));
  if (types.length === 0) return skip('redirect-type-mismatch', redirect.name);

  const priority = options.important ? PRIORITY.redirectImportant : PRIORITY.redirect;
  const blockPriority = options.important ? PRIORITY.blockImportant : PRIORITY.block;
  const modifier: RuleModifier = { kind: 'redirect', value: target.path };
  const condition: DnrCondition = { ...ctx.base, resourceTypes: uniqueSorted(types) };
  const rules: ConvertedRule[] = [
    {
      rule: {
        priority,
        action: { type: 'redirect', redirect: { extensionPath: target.path } },
        condition,
      },
      mergeHost: ctx.mergeHost,
      modifier,
      ...(ruleHost !== null ? { onlyIfBlocked: ruleHost } : {}),
      // Без типов в фильтре блокирующее правило для всех типов создаётся ниже и так.
      ...(!redirect.ruleOnly && ctx.positive.length > 0
        ? { fallback: { priority: blockPriority, action: { type: 'block' }, condition } }
        : {}),
    },
  ];
  // $redirect — это ещё и блокировка: запросы типов, для которых заглушка не подходит,
  // блокируются, как в uBO. $redirect-rule ничего не блокирует сам.
  if (!redirect.ruleOnly) {
    const rest = ctx.positive.filter((t) => !types.includes(t));
    if (ctx.positive.length === 0) {
      rules.push({
        rule: {
          priority: blockPriority,
          action: { type: 'block' },
          condition: ctx.withTypes(ctx.base),
        },
        mergeHost: ctx.mergeHost,
      });
    } else if (rest.length > 0) {
      rules.push({
        rule: {
          priority: blockPriority,
          action: { type: 'block' },
          condition: { ...ctx.base, resourceTypes: rest },
        },
        mergeHost: ctx.mergeHost,
      });
    }
  }
  return { ...empty(), rules };
}

function removeparamRules(ctx: FilterContext): NetworkConversion | Skip {
  const param = ctx.options.removeparam ?? NO_VALUE;
  // DNR удаляет параметры только по точному имени: без regex и без «все, кроме» (~).
  if (param.startsWith('/') || param.startsWith('~')) {
    return skip('unsupported-option', 'removeparam-pattern');
  }
  if (!/^[\x21-\x7e]*$/.test(param) || /[&=#?]/.test(param)) return skip('invalid-option-value');
  const types = ctx.positive.length > 0 ? ctx.positive : REMOVEPARAM_DEFAULT_TYPES;
  const action: DnrAction = {
    type: 'redirect',
    redirect: {
      transform: param === NO_VALUE ? { query: '' } : { queryTransform: { removeParams: [param] } },
    },
  };
  const modifier: RuleModifier = { kind: 'removeparam', value: param || null };
  return {
    ...empty(),
    rules: splitByDocumentScope(ctx.base, types).map((condition) => ({
      rule: { priority: PRIORITY.removeparam, action, condition },
      mergeHost: null,
      modifier,
    })),
  };
}

/** Значение заголовка: видимые ASCII и пробелы, без переводов строк. */
const VALID_HEADER_VALUE_RE = /^[\x20-\x7e]+$/;

function responseHeaderRules(
  ctx: FilterContext,
  kind: 'csp' | 'permissions',
  value: string,
): NetworkConversion | Skip {
  if (!VALID_HEADER_VALUE_RE.test(value)) return skip('invalid-option-value', kind);
  const header = kind === 'csp' ? 'content-security-policy' : 'permissions-policy';
  const types =
    ctx.positive.length > 0
      ? ctx.positive.filter((t) => DOCUMENT_TYPES.includes(t))
      : DOCUMENT_TYPES;
  if (types.length === 0) return skip('invalid-option-value', kind);
  const modifier: RuleModifier = { kind, value };
  return {
    ...empty(),
    rules: splitByDocumentScope(ctx.base, types).map((condition) => ({
      rule: {
        priority: PRIORITY.modifyHeaders,
        action: {
          type: 'modifyHeaders',
          responseHeaders: [{ header, operation: 'append', value }],
        },
        condition,
      },
      // Слияние записывает хосты в requestDomains — нельзя, если они там уже есть.
      mergeHost: condition.requestDomains ? null : ctx.mergeHost,
      modifier,
    })),
  };
}

function cookieRules(ctx: FilterContext): NetworkConversion | Skip {
  // Удалить отдельную cookie по имени DNR не умеет — только все cookie запроса и ответа.
  if (ctx.options.cookie !== NO_VALUE) return skip('unsupported-option', 'cookie-value');
  return {
    ...empty(),
    rules: [
      {
        rule: {
          priority: PRIORITY.modifyHeaders,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [{ header: 'cookie', operation: 'remove' }],
            responseHeaders: [{ header: 'set-cookie', operation: 'remove' }],
          },
          condition: ctx.withTypes(ctx.base),
        },
        mergeHost: ctx.mergeHost,
        modifier: { kind: 'cookie', value: null },
      },
    ],
  };
}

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

/** Конвертирует одну строку сетевого фильтра. Возвращает Skip, если фильтр не поддерживается. */
export function convertNetworkFilter(
  line: string,
  conversionOptions: NetworkConversionOptions = {},
): NetworkConversion | Skip {
  const exception = line.startsWith('@@');
  const text = exception ? line.slice(2) : line;

  const optionsMatch = OPTIONS_RE.exec(text);
  const pattern = optionsMatch ? text.slice(0, optionsMatch.index) : text;
  const parsed = optionsMatch?.[1] ? parseOptions(optionsMatch[1]) : parseOptions('');
  if ('skip' in parsed) return parsed;
  const options = parsed;
  const modifier = modifierOf(options);

  // Фильтр только про всплывающие окна: правил DNR из него не получается. Закрывать исходную
  // вкладку ($popunder) расширение не умеет.
  const popupOnly =
    (options.popup || options.popunder) && modifier === null && !hasRequestTypes(options);
  if (popupOnly && !options.popup) return skip('popunder');

  // Шаблон адреса: регулярное выражение или urlFilter.
  const isRegex = pattern.length > 2 && pattern.startsWith('/') && pattern.endsWith('/');
  const regexBody = isRegex ? pattern.slice(1, -1) : null;
  let urlFilter: string | null = null;
  if (regexBody === null) {
    const converted = convertUrlPattern(pattern);
    if ('skip' in converted) return converted;
    urlFilter = converted.urlFilter;
  }

  // $all в uBO — это все типы запросов и всплывающие окна.
  let popups: PopupFilter[] = [];
  if ((options.popup || options.all) && modifier === null) {
    const popup = popupFilter({
      exception,
      urlFilter,
      regex: regexBody,
      matchCase: options.matchCase,
      domainType: options.domainType,
      from: options.from,
      to: options.to,
    });
    if (!isSkip(popup)) popups = [popup];
    else if (popupOnly) return popup;
  }
  if (popupOnly) return { ...empty(), popups };

  // Остальные типы запросов — правилами DNR. Если правило не получилось (например, regex не
  // годится для RE2), от фильтра остаётся запись таблицы всплывающих окон.
  const dnr = convertToDnr(exception, options, regexBody, urlFilter, conversionOptions);
  if (isSkip(dnr)) return popups.length > 0 ? { ...empty(), popups } : dnr;
  return popups.length > 0 ? { ...dnr, popups } : dnr;
}

/**
 * Правила DNR из фильтра. Entity в $domain= («site.*») DNR не выражает: для них получается шаблон
 * — то же правило с доменом-заглушкой, — а обычные домены из того же списка дают обычное правило.
 */
function convertToDnr(
  exception: boolean,
  options: ParsedOptions,
  regexBody: string | null,
  urlFilter: string | null,
  conversionOptions: NetworkConversionOptions,
): NetworkConversion | Skip {
  if (options.dnrProblem) return options.dnrProblem;
  const convert = (variant: ParsedOptions): NetworkConversion | Skip =>
    convertVariant(exception, variant, regexBody, urlFilter, conversionOptions);
  const entities = options.includeEntities;
  if (entities.length === 0) return convert(options);

  const plain = options.includeDomains.length > 0 ? convert(options) : null;
  if (plain !== null && isSkip(plain)) return plain;
  const template = convert({ ...options, includeDomains: [ENTITY_PLACEHOLDER] });
  if (isSkip(template)) return plain ?? template;

  const hostExceptions = template.hostExceptions.flatMap((e) => {
    // Домен исключения взят из шаблона адреса, а не из $domain=: у варианта с обычными доменами
    // оно такое же, дублировать незачем.
    if (!e.domains.includes(ENTITY_PLACEHOLDER)) return plain === null ? [e] : [];
    // Для $document (отключение скриптлетов по шаблонам адресов) entity не годится.
    if (e.document) return [];
    // Исключения косметики понимают entity сами: заглушка заменяется именами entity.
    const domains = e.domains.flatMap((d) => (d === ENTITY_PLACEHOLDER ? entities : [d]));
    return [{ ...e, domains }];
  });
  const result: NetworkConversion = {
    rules: [
      ...(plain?.rules ?? []),
      ...template.rules.map((rule) => ({ ...rule, mergeHost: null, entities })),
    ],
    hostExceptions: [...(plain?.hostExceptions ?? []), ...hostExceptions],
    // Исключения модификаторов сверяются с доменами правил при сборке — entity им не подходит.
    modifierExceptions: plain?.modifierExceptions ?? [],
    popups: [],
  };
  // От фильтра ничего не осталось (например, исключение модификатора только для entity) —
  // это пропуск, а не удачная конвертация.
  const isEmpty =
    result.rules.length === 0 &&
    result.hostExceptions.length === 0 &&
    result.modifierExceptions.length === 0;
  return isEmpty ? skip('entity-domain') : result;
}

function convertVariant(
  exception: boolean,
  options: ParsedOptions,
  regexBody: string | null,
  urlFilter: string | null,
  conversionOptions: NetworkConversionOptions,
): NetworkConversion | Skip {
  // Условие по URL.
  let urlCondition: DnrCondition;
  if (regexBody !== null) {
    const regex = convertRegex(regexBody);
    if ('skip' in regex) return regex;
    const problem = conversionOptions.verifyRegex?.(regexBody, options.matchCase) ?? null;
    if (problem) return problem;
    urlCondition = regex;
  } else {
    urlCondition = urlFilter === null ? {} : { urlFilter };
  }

  const hasUrl = regexBody !== null || urlFilter !== null;
  const modifier = modifierOf(options);

  const base: DnrCondition = { ...urlCondition };
  if (options.matchCase) base.isUrlFilterCaseSensitive = true;
  if (options.includeDomains.length > 0) base.initiatorDomains = options.includeDomains;
  if (options.excludeDomains.length > 0) base.excludedInitiatorDomains = options.excludeDomains;
  if (options.requestInclude.length > 0) base.requestDomains = options.requestInclude;
  if (options.requestExclude.length > 0) {
    base.excludedRequestDomains = uniqueSorted(options.requestExclude);
  }
  // Одновременно оба списка методов DNR не принимает; положительный и так точнее.
  if (options.methods.size > 0) base.requestMethods = uniqueSorted(options.methods);
  else if (options.notMethods.size > 0)
    base.excludedRequestMethods = uniqueSorted(options.notMethods);
  if (options.domainType) base.domainType = options.domainType;
  if (options.header) {
    // Подмену, правку адреса и заголовков по заголовку ответа не сделать: ответ уже получен.
    if (modifier || options.document || options.elemhide || options.generichide) {
      return skip('unsupported-option', 'header');
    }
    base.responseHeaders = [options.header];
  }

  const allTypes = options.all ? ALL_RESOURCE_TYPES : [];
  const positive = uniqueSorted(
    [...options.types, ...allTypes].filter((t) => !options.notTypes.has(t)),
  );
  const negative = uniqueSorted(options.notTypes);

  // Правило вида «||host^» без прочих ограничений по URL — кандидат на слияние в requestDomains.
  const plainHost = urlFilter !== null ? PLAIN_HOST_PATTERN_RE.exec(urlFilter) : null;
  const mergeHost =
    plainHost?.[1] &&
    !options.matchCase &&
    options.requestInclude.length === 0 &&
    isValidHostname(plainHost[1].toLowerCase()) &&
    !isIPv4(plainHost[1])
      ? plainHost[1].toLowerCase()
      : null;

  const withTypes = (condition: DnrCondition): DnrCondition => {
    if (positive.length > 0) return { ...condition, resourceTypes: positive };
    if (negative.length > 0) {
      // Если указаны только исключаемые типы, DNR иначе начал бы совпадать и с main_frame.
      return { ...condition, excludedResourceTypes: uniqueSorted([...negative, 'main_frame']) };
    }
    return condition;
  };

  const ctx: FilterContext = {
    exception,
    options,
    base,
    urlFilter,
    hasUrl,
    positive,
    negative,
    mergeHost,
    withTypes,
  };

  // Исключения модификаторов и $redirect=none не разрешают запрос, а отменяют модификатор.
  if (modifier && (exception || options.redirect?.name === 'none')) {
    return modifierException(modifier, ctx, conversionOptions);
  }

  // Фильтр без шаблона URL допустим, только если его сужают домены или типы ресурсов
  // (например, «*$ping,third-party» из EasyPrivacy). Модификаторы проверяют это сами.
  const narrowed =
    options.includeDomains.length > 0 ||
    options.requestInclude.length > 0 ||
    (positive.length > 0 && !options.all);
  if (!hasUrl && !narrowed && modifier !== 'removeparam' && modifier !== 'csp') {
    return skip('too-broad');
  }

  if (!exception) {
    if (options.elemhide || options.generichide) return skip('cosmetic-option-in-block');
    switch (modifier) {
      case 'redirect':
        return redirectRules(ctx, conversionOptions);
      case 'removeparam':
        return removeparamRules(ctx);
      case 'csp':
        if (options.csp === NO_VALUE) return skip('invalid-option-value', 'csp');
        return responseHeaderRules(ctx, 'csp', options.csp ?? NO_VALUE);
      case 'permissions':
        if (options.permissions === NO_VALUE) return skip('invalid-option-value', 'permissions');
        return responseHeaderRules(ctx, 'permissions', options.permissions ?? NO_VALUE);
      case 'cookie':
        return cookieRules(ctx);
      case null:
        break;
    }
    const priority = options.important ? PRIORITY.blockImportant : PRIORITY.block;
    const condition = options.document
      ? { ...base, resourceTypes: uniqueSorted<ResourceType>([...positive, 'main_frame']) }
      : withTypes(base);
    return {
      ...empty(),
      rules: [
        {
          rule: { priority, action: { type: 'block' }, condition },
          mergeHost: options.document ? null : mergeHost,
        },
      ],
    };
  }

  const priority = options.important ? PRIORITY.allowImportant : PRIORITY.allow;
  const special = options.document || options.elemhide || options.generichide;
  const rules: ConvertedRule[] = [];
  const hostExceptions: HostException[] = [];

  if (options.elemhide || options.generichide || options.document) {
    const domains = hostExceptionDomains(urlFilter, options);
    if (domains) {
      // $document отключает на странице и сетевую, и косметическую фильтрацию.
      const kind: HostExceptionKind =
        options.elemhide || options.document ? 'elemhide' : 'generichide';
      hostExceptions.push(options.document ? { kind, domains, document: true } : { kind, domains });
    } else if (!options.document && positive.length === 0) {
      return skip('unsupported-elemhide-pattern');
    }
  }

  if (options.document) {
    rules.push({
      rule: {
        priority,
        action: { type: 'allowAllRequests' },
        condition: { ...base, resourceTypes: ['main_frame', 'sub_frame'] },
      },
      mergeHost: null,
    });
  }
  if (!special || positive.length > 0) {
    rules.push({
      rule: { priority, action: { type: 'allow' }, condition: withTypes(base) },
      mergeHost,
    });
  }
  return { rules, hostExceptions, modifierExceptions: [], popups: [] };
}
