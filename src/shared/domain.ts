// Работа с доменами: нормализация в punycode, проверка, цепочка родительских доменов.
// Используется и сборкой (конвертер), и расширением (белый список, косметика).

const LABEL_RE = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/;
const IPV4_RE = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
// Символы, которые в хосте недопустимы, а URL-парсер истолковал бы по-своему (порт, путь, логин…).
const FORBIDDEN_HOST_CHARS_RE = /[\s/\\?#@:%*[\]<>^|"'`{}]/;

export interface HostnameOptions {
  /** Разрешить домен из одной метки (например, «ru» в косметическом фильтре). */
  readonly allowSingleLabel?: boolean;
}

export function isIPv4(host: string): boolean {
  return IPV4_RE.test(host);
}

/** Проверяет уже нормализованный (ASCII, нижний регистр) hostname. */
export function isValidHostname(host: string, options: HostnameOptions = {}): boolean {
  if (host.length === 0 || host.length > 253) return false;
  const labels = host.split('.');
  if (labels.length < 2 && !options.allowSingleLabel) return false;
  return labels.every((label) => LABEL_RE.test(label));
}

/**
 * Приводит домен к ASCII-виду (IDN → punycode), нижнему регистру и без завершающей точки.
 * Возвращает null, если строка не является корректным доменом.
 */
export function toAsciiHostname(raw: string, options: HostnameOptions = {}): string | null {
  let host = raw.trim().toLowerCase();
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (host === '' || FORBIDDEN_HOST_CHARS_RE.test(host)) return null;
  if (/[^a-z0-9._-]/.test(host)) {
    // Не-ASCII (кириллические домены и т. п.): WHATWG URL сам делает IDNA/punycode.
    try {
      host = new URL(`http://${host}/`).hostname;
    } catch {
      return null;
    }
  }
  return isValidHostname(host, options) ? host : null;
}

/**
 * Хост и его родительские домены: «a.b.example.com» → ["a.b.example.com", "b.example.com",
 * "example.com", "com"]. У пустой строки цепочка пустая.
 */
export function hostnameChain(host: string): string[] {
  const chain: string[] = [];
  for (let rest = host; rest !== '';) {
    chain.push(rest);
    const dot = rest.indexOf('.');
    rest = dot < 0 ? '' : rest.slice(dot + 1);
  }
  return chain;
}

/**
 * Ключ-выражение «/…/»: в правиле скрытия или скриптлета вместо домена стоит регулярное выражение
 * для хоста документа (uBO «/^www\.site\d+\.xyz$/##…», AdGuard «[$domain=/site\d+/]##…»). Хост
 * с «/» не начинается.
 */
export function isPatternKey(key: string): boolean {
  return key.startsWith('/');
}

/** Подходит ли хост под ключ-выражение. Некорректные выражения отсеивает сборка. */
export function matchesPattern(key: string, host: string): boolean {
  try {
    return new RegExp(key.slice(1, -1)).test(host);
  } catch {
    return false;
  }
}

/** true, если host совпадает с domain или является его поддоменом. */
export function isSameOrSubdomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith('.' + domain);
}

/**
 * Хост из пользовательского ввода (белый список): как httpHostOf, но принимает и голый хост —
 * в том числе одну метку («localhost», «intranet») и IP-адреса в любой записи («0177.0.0.1»
 * → «127.0.0.1», «[::1]» — со скобками, как у DNR и в match patterns). Фильтры списков так не
 * пишут — для них остаётся toAsciiHostname.
 */
export function userHostOf(raw: string): string | null {
  const text = raw.trim();
  // Скобки допустимы только вокруг IPv6 целиком (тогда «:» внутри — часть адреса, а не порт).
  const bracketed = /^\[[^\]]+\]$/.test(text);
  const inner = bracketed ? text.slice(1, -1) : text;
  if (inner === '' || (bracketed && !inner.includes(':'))) return null;
  if (FORBIDDEN_HOST_CHARS_RE.test(bracketed ? inner.replaceAll(':', '') : inner)) return null;
  try {
    const { hostname } = new URL(`http://${text}/`);
    if (hostname === '') return null;
    // URL превращает «1», «1.2.3» и «0x7f.1» в IPv4, которого пользователь не писал.
    const looksLikeIpv4 = /^\d+\.\d+\.\d+\.\d+$/.test(text);
    if (isIPv4(hostname) && !looksLikeIpv4) return null;
    return hostname;
  } catch {
    return null;
  }
}

/** IP-адрес (IPv4 или IPv6 в скобках): шаблон адреса — без «*.». */
export function isIpAddress(host: string): boolean {
  return isIPv4(host) || (host.startsWith('[') && host.endsWith(']'));
}

/** Хост адреса http(s) без завершающей точки; null — адрес другого вида или некорректный. */
export function httpHostOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'http:' || protocol === 'https:' ? hostname.replace(/\.$/, '') : null;
  } catch {
    return null;
  }
}
