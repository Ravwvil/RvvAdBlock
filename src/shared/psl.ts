// Список публичных суффиксов (Public Suffix List, publicsuffix.org): по нему определяется, где в
// хосте кончается «сайт» и начинается суффикс, под которым сайты регистрируют (com, co.uk,
// github.io). Нужен для двух вещей:
// - entity в фильтрах («site.*» — сайт на любом публичном суффиксе), как в uBlock Origin;
// - «свой» или «чужой» сайт там, где этого не делает Chrome (фильтры $popup с $third-party).
//
// Данные — vendor/psl/public_suffix_list.dat; сборка превращает их в psl.json (scripts/lib/psl.ts),
// service worker загружает его лениво (src/background/psl.ts). Здесь — формат и чистые функции,
// общие для сборки, service worker и тестов: список всегда передаётся параметром.
import { isIPv4 } from './domain.ts';
import { hostnameChain } from './scriptlet-keys.ts';

export const PSL_PATH = 'psl.json';

/** psl.json в пакете: всё в punycode, в нижнем регистре. */
export interface SuffixListFile {
  /** Суффиксы из нескольких меток: «co.uk», «github.io». */
  readonly rules: readonly string[];
  /** Шаблоны «*.x» (записана часть после «*.»): любая метка под x — тоже суффикс. */
  readonly wildcards: readonly string[];
  /** Исключения «!x» из шаблонов: x — не суффикс, а сайт. */
  readonly exceptions: readonly string[];
}

export interface SuffixList {
  readonly rules: ReadonlySet<string>;
  readonly wildcards: ReadonlySet<string>;
  readonly exceptions: ReadonlySet<string>;
}

export function prepareSuffixList(file: SuffixListFile): SuffixList {
  return {
    rules: new Set(file.rules),
    wildcards: new Set(file.wildcards),
    exceptions: new Set(file.exceptions),
  };
}

/** Пустой список: суффикс — всегда последняя метка (правило PSL по умолчанию). */
export const EMPTY_SUFFIX_LIST: SuffixList = prepareSuffixList({
  rules: [],
  wildcards: [],
  exceptions: [],
});

/**
 * Разбирает public_suffix_list.dat. Правила из одной метки (com, ru) не сохраняются: по алгоритму
 * PSL зона, которой нет в списке, и так считается суффиксом из одной метки. toAscii переводит
 * IDN-правило в punycode (null — правило некорректно и пропускается).
 */
export function parseSuffixList(
  text: string,
  toAscii: (domain: string) => string | null,
): SuffixListFile {
  const rules = new Set<string>();
  const wildcards = new Set<string>();
  const exceptions = new Set<string>();
  for (const rawLine of text.split(/\r?\n/)) {
    // Правило — до первого пробела; строки-комментарии начинаются с «//».
    const line = rawLine.trim().split(/\s/)[0] ?? '';
    if (line === '' || line.startsWith('//')) continue;
    const exception = line.startsWith('!');
    const wildcard = line.startsWith('*.');
    const domain = toAscii(line.slice(exception ? 1 : wildcard ? 2 : 0));
    if (!domain) continue;
    if (exception) exceptions.add(domain);
    else if (wildcard) wildcards.add(domain);
    else if (domain.includes('.')) rules.add(domain);
  }
  const sorted = (set: Set<string>): string[] => [...set].sort();
  return { rules: sorted(rules), wildcards: sorted(wildcards), exceptions: sorted(exceptions) };
}

/**
 * Сколько меток хоста занимает публичный суффикс. Алгоритм publicsuffix.org: исключение
 * побеждает, иначе действует самое длинное подходящее правило (обычное или «*.x»), а если не
 * подошло ни одно — суффикс из одной метки. Не больше числа меток хоста.
 */
export function publicSuffixLabels(host: string, list: SuffixList): number {
  const labels = host.split('.');
  // От самого длинного кандидата к самому короткому: первое совпадение — самое длинное правило.
  for (let i = 0; i < labels.length; i++) {
    const candidate = labels.slice(i).join('.');
    // Исключение «!www.ck»: суффикс — на метку короче самого исключения.
    if (list.exceptions.has(candidate)) return labels.length - i - 1;
    if (list.rules.has(candidate)) return labels.length - i;
    // Шаблон «*.ck»: суффикс — «что угодно».ck.
    if (i + 1 < labels.length && list.wildcards.has(labels.slice(i + 1).join('.'))) {
      return labels.length - i;
    }
  }
  return 1;
}

/**
 * «Сайт» хоста — публичный суффикс и ещё одна метка (registrable domain, eTLD+1). Сам суффикс и
 * IP-адрес — сами себе сайт.
 */
export function registrableDomain(host: string, list: SuffixList): string {
  if (isIPv4(host) || host.includes(':')) return host;
  const labels = host.split('.');
  const size = publicSuffixLabels(host, list) + 1;
  return size >= labels.length ? host : labels.slice(-size).join('.');
}

/**
 * Entity, под которые подходит хост: пары [entity, домен] — для самого хоста и его родительских
 * доменов до «сайта». Entity — домен, в котором публичный суффикс заменён на «*»: у
 * «www.kino.co.uk» это [«www.kino.*», «www.kino.co.uk»] и [«kino.*», «kino.co.uk»]. Правило DNR
 * с таким доменом покрывает и поддомены.
 */
export function hostEntities(host: string, list: SuffixList): [string, string][] {
  if (host === '' || isIPv4(host) || host.includes(':')) return [];
  const labels = host.split('.');
  const suffix = publicSuffixLabels(host, list);
  const pairs: [string, string][] = [];
  for (let start = 0; start < labels.length - suffix; start++) {
    pairs.push([
      `${labels.slice(start, labels.length - suffix).join('.')}.*`,
      labels.slice(start).join('.'),
    ]);
  }
  return pairs;
}

/**
 * Длина публичного суффикса хоста в метках — для бандла скриптлетов (он сам строит entity хоста,
 * см. exactEntityKeys в scriptlet-keys.ts). У IP-адреса entity нет: «суффикс» — весь адрес.
 */
export function entitySuffixLabels(host: string, list: SuffixList): number {
  if (isIPv4(host) || host.includes(':')) return host.split('.').length;
  return publicSuffixLabels(host, list);
}

/**
 * Ключи поиска правил для хоста: сам хост, родительские домены и entity. «www.google.co.uk» →
 * www.google.co.uk, google.co.uk, co.uk, uk, www.google.*, google.*
 */
export function hostKeys(host: string, list: SuffixList): string[] {
  return [...hostnameChain(host), ...hostEntities(host, list).map(([entity]) => entity)];
}
