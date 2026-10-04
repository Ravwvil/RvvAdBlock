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

/** «a.b.example.com» → ["a.b.example.com", "b.example.com", "example.com", "com"]. */
export function hostnameChain(host: string): string[] {
  const chain: string[] = [];
  let current = host;
  for (;;) {
    chain.push(current);
    const dot = current.indexOf('.');
    if (dot < 0) break;
    current = current.slice(dot + 1);
  }
  return chain;
}

/** true, если host совпадает с domain или является его поддоменом. */
export function isSameOrSubdomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith('.' + domain);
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
