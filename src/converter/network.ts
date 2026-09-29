// Конвертация сетевого фильтра ABP в правила declarativeNetRequest.
// Поддерживаемое подмножество: ||, |, ^, *, @@, /regex/, $third-party/$~third-party, $domain=,
// типы ресурсов (в т. ч. с ~), $important, $match-case, $document, $elemhide, $generichide.
import { isIPv4, isValidHostname, toAsciiHostname } from '../shared/domain.ts';
import {
  PRIORITY,
  type DnrCondition,
  type DnrRuleDraft,
  type DomainType,
  type ResourceType,
} from './dnr-types.ts';
import { skip, type Skip } from './reasons.ts';

export type HostExceptionKind = 'elemhide' | 'generichide';

/** Отключение косметики на доменах (из @@…$elemhide, @@…$generichide, @@…$document). */
export interface HostException {
  readonly kind: HostExceptionKind;
  readonly domains: readonly string[];
}

export interface ConvertedRule {
  readonly rule: DnrRuleDraft;
  /** Для правил вида `||host^` — host; такие правила с одинаковыми опциями сливаются в requestDomains. */
  readonly mergeHost: string | null;
}

export interface NetworkConversion {
  readonly rules: readonly ConvertedRule[];
  readonly hostExceptions: readonly HostException[];
}

/**
 * Внешняя проверка regex (на этапе сборки — по результатам isRegexSupported из Chromium).
 * Возвращает null, если regex можно использовать, иначе причину пропуска.
 */
export type RegexVerifier = (regex: string, caseSensitive: boolean) => Skip | null;

export interface NetworkConversionOptions {
  readonly verifyRegex?: RegexVerifier;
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
  'all',
  'app',
  'cname',
  'content',
  'cookie',
  'csp',
  'denyallow',
  'empty',
  'extension',
  'genericblock',
  'header',
  'hls',
  'inline-font',
  'inline-script',
  'ipaddress',
  'jsinject',
  'jsonprune',
  'method',
  'mp4',
  'network',
  'object-subrequest',
  'permissions',
  'queryprune',
  'redirect',
  'redirect-rule',
  'referrerpolicy',
  'removeheader',
  'removeparam',
  'replace',
  'rewrite',
  'shide',
  'sitekey',
  'specifichide',
  'stealth',
  'strict-first-party',
  'strict-third-party',
  'strict1p',
  'strict3p',
  'to',
  'uritransform',
  'urlblock',
  'urlskip',
  'urltransform',
  'webrtc',
]);

/** Максимальная длина исходника regex: грубая защита от лимита 2 КБ после компиляции в RE2. */
export const MAX_REGEX_SOURCE_LENGTH = 200;

// Как в Adblock Plus: опции — это `$` в конце строки, за которым идёт список name[=value] через запятую.
const OPTIONS_RE = /\$(~?[\w-]+(?:=[^,]*)?(?:,~?[\w-]+(?:=[^,]*)?)*)$/;
const PATTERN_HOST_RE = /^\|\|([^/^:?*|]+)/;
const PLAIN_HOST_PATTERN_RE = /^\|\|([a-z0-9._-]+)\^$/;
const HOST_EXCEPTION_PATTERN_RE = /^\|\|([a-z0-9._-]+)(?:\^|\/)?\|?$/;

interface ParsedOptions {
  types: Set<ResourceType>;
  notTypes: Set<ResourceType>;
  document: boolean;
  elemhide: boolean;
  generichide: boolean;
  important: boolean;
  matchCase: boolean;
  domainType: DomainType | null;
  includeDomains: string[];
  excludeDomains: string[];
}

function parseDomainList(value: string): { include: string[]; exclude: string[] } | Skip {
  const include = new Set<string>();
  const exclude = new Set<string>();
  for (const raw of value.split('|')) {
    const item = raw.trim();
    if (item === '') continue;
    const negated = item.startsWith('~');
    const name = negated ? item.slice(1) : item;
    if (name.endsWith('.*')) return skip('entity-domain');
    const ascii = toAsciiHostname(name, { allowSingleLabel: true });
    if (!ascii) return skip('invalid-domain');
    (negated ? exclude : include).add(ascii);
  }
  return { include: [...include].sort(), exclude: [...exclude].sort() };
}

function parseOptions(text: string): ParsedOptions | Skip {
  const options: ParsedOptions = {
    types: new Set(),
    notTypes: new Set(),
    document: false,
    elemhide: false,
    generichide: false,
    important: false,
    matchCase: false,
    domainType: null,
    includeDomains: [],
    excludeDomains: [],
  };
  if (text === '') return options;
  for (const raw of text.split(',')) {
    const eq = raw.indexOf('=');
    const nameWithNegation = (eq < 0 ? raw : raw.slice(0, eq)).trim().toLowerCase();
    const value = eq < 0 ? undefined : raw.slice(eq + 1);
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
      case 'third-party':
      case '3p':
        options.domainType = negated ? 'firstParty' : 'thirdParty';
        break;
      case 'first-party':
      case '1p':
        options.domainType = negated ? 'thirdParty' : 'firstParty';
        break;
      case 'domain':
      case 'from': {
        if (!value) return skip('invalid-domain');
        const domains = parseDomainList(value);
        if ('skip' in domains) return domains;
        options.includeDomains = domains.include;
        options.excludeDomains = domains.exclude;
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
      case 'popup':
      case 'popunder':
        return skip('popup');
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

/** Домен для исключений косметики: из шаблона «||host^» или из $domain=, если шаблон пустой. */
function hostExceptionDomains(urlFilter: string | null, options: ParsedOptions): string[] | null {
  if (urlFilter === null) return options.includeDomains.length > 0 ? options.includeDomains : null;
  const m = HOST_EXCEPTION_PATTERN_RE.exec(urlFilter.toLowerCase());
  if (!m?.[1] || !isValidHostname(m[1], { allowSingleLabel: true })) return null;
  return [m[1]];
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

  // Условие по URL.
  const isRegex = pattern.length > 2 && pattern.startsWith('/') && pattern.endsWith('/');
  let urlCondition: DnrCondition;
  let urlFilter: string | null = null;
  if (isRegex) {
    const body = pattern.slice(1, -1);
    const regex = convertRegex(body);
    if ('skip' in regex) return regex;
    const problem = conversionOptions.verifyRegex?.(body, options.matchCase) ?? null;
    if (problem) return problem;
    urlCondition = regex;
  } else {
    const converted = convertUrlPattern(pattern);
    if ('skip' in converted) return converted;
    urlFilter = converted.urlFilter;
    urlCondition = urlFilter === null ? {} : { urlFilter };
  }

  // Фильтр без шаблона URL допустим, только если его сужают домены или типы ресурсов
  // (например, «*$ping,third-party» из EasyPrivacy).
  const hasUrl = isRegex || urlFilter !== null;
  if (!hasUrl && options.includeDomains.length === 0 && options.types.size === 0) {
    return skip('too-broad');
  }

  const base: DnrCondition = { ...urlCondition };
  if (options.matchCase) base.isUrlFilterCaseSensitive = true;
  if (options.includeDomains.length > 0) base.initiatorDomains = options.includeDomains;
  if (options.excludeDomains.length > 0) base.excludedInitiatorDomains = options.excludeDomains;
  if (options.domainType) base.domainType = options.domainType;

  const positive = uniqueSorted([...options.types].filter((t) => !options.notTypes.has(t)));
  const negative = uniqueSorted(options.notTypes);

  // Правило вида «||host^» без прочих ограничений по URL — кандидат на слияние в requestDomains.
  const plainHost = urlFilter !== null ? PLAIN_HOST_PATTERN_RE.exec(urlFilter) : null;
  const mergeHost =
    plainHost?.[1] &&
    !options.matchCase &&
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

  const rules: ConvertedRule[] = [];
  const hostExceptions: HostException[] = [];

  if (!exception) {
    if (options.elemhide || options.generichide) return skip('cosmetic-option-in-block');
    const priority = options.important ? PRIORITY.blockImportant : PRIORITY.block;
    const condition = options.document
      ? { ...base, resourceTypes: uniqueSorted<ResourceType>([...positive, 'main_frame']) }
      : withTypes(base);
    rules.push({
      rule: { priority, action: { type: 'block' }, condition },
      mergeHost: options.document ? null : mergeHost,
    });
    return { rules, hostExceptions };
  }

  const priority = options.important ? PRIORITY.allowImportant : PRIORITY.allow;
  const special = options.document || options.elemhide || options.generichide;

  if (options.elemhide || options.generichide || options.document) {
    const domains = hostExceptionDomains(urlFilter, options);
    if (domains) {
      // $document отключает на странице и сетевую, и косметическую фильтрацию.
      const kind: HostExceptionKind =
        options.elemhide || options.document ? 'elemhide' : 'generichide';
      hostExceptions.push({ kind, domains });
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
  return { rules, hostExceptions };
}
