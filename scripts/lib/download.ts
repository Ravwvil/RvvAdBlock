// Скачивание файла по HTTPS для `npm run filters:update`, с поддержкой HTTPS_PROXY/NO_PROXY.
// Встроенный fetch в Node 24 при работе через прокси (NODE_USE_ENV_PROXY) нестабилен,
// поэтому здесь простой клиент на node:https с туннелем CONNECT.
import { request as httpRequest } from 'node:http';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import type { Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';

const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 120_000;

export interface Download {
  readonly bytes: Buffer;
  /** Итоговый адрес после редиректов. */
  readonly finalUrl: string;
}

function proxyFor(url: URL): URL | null {
  const env = process.env;
  const proxy = env.HTTPS_PROXY ?? env.https_proxy ?? env.ALL_PROXY ?? env.all_proxy;
  if (!proxy) return null;
  const noProxy = (env.NO_PROXY ?? env.no_proxy ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const host = url.hostname.toLowerCase();
  const bypass = noProxy.some(
    (entry) =>
      entry === '*' ||
      host === entry.replace(/^\./, '') ||
      host.endsWith('.' + entry.replace(/^\./, '')),
  );
  if (bypass) return null;
  const parsed = new URL(proxy.includes('://') ? proxy : `http://${proxy}`);
  // Туннель строится обычным CONNECT к HTTP-прокси; TLS-прокси здесь не поддерживается.
  if (parsed.protocol !== 'http:') {
    throw new Error(
      `Прокси ${parsed.protocol}//${parsed.host} не поддерживается: ожидается http:// (HTTPS_PROXY=http://…)`,
    );
  }
  return parsed;
}

/** Открывает туннель CONNECT через HTTP-прокси. */
function openTunnel(proxy: URL, target: URL): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { host: `${target.hostname}:443` };
    if (proxy.username) {
      const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
      headers['proxy-authorization'] = `Basic ${Buffer.from(credentials).toString('base64')}`;
    }
    const req = httpRequest({
      host: proxy.hostname,
      port: proxy.port || '80',
      method: 'CONNECT',
      path: `${target.hostname}:443`,
      headers,
      timeout: TIMEOUT_MS,
    });
    req.once('connect', (res, socket) => {
      if (res.statusCode === 200) resolve(socket);
      else {
        socket.destroy();
        reject(new Error(`Прокси ${proxy.host} ответил ${res.statusCode} на CONNECT`));
      }
    });
    req.once('timeout', () => req.destroy(new Error('Таймаут подключения к прокси')));
    req.once('error', reject);
    req.end();
  });
}

async function getOnce(url: URL): Promise<{ status: number; location?: string; body: Buffer }> {
  if (url.protocol !== 'https:') throw new Error(`Разрешены только https-адреса: ${url.href}`);
  const proxy = proxyFor(url);
  const options: RequestOptions = {
    method: 'GET',
    headers: {
      // Явно: с собственным createConnection Node пишет в Host порт 80 («filters.adtidy.org:80»),
      // а CDN AdGuard на такой запрос отвечает 404.
      host: url.host,
      'user-agent': 'rvv-adblock-build (filters:update)',
      accept: 'text/plain,*/*',
    },
    timeout: TIMEOUT_MS,
  };
  if (proxy) {
    const tunnel = await openTunnel(proxy, url);
    // agent не задаём: только тогда http(s).request использует createConnection (agent: false
    // создал бы новый Agent, который подключился бы напрямую, мимо прокси).
    options.createConnection = () => tlsConnect({ socket: tunnel, servername: url.hostname });
  }
  return new Promise((resolve, reject) => {
    // timeout в RequestOptions — только на простой сокета: сервер, который капает по байту,
    // не даст ему сработать. Общий предел на весь запрос — отдельным таймером.
    const req = httpsRequest(url, options, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.once('end', () => {
        const result = { status: res.statusCode ?? 0, body: Buffer.concat(chunks) };
        const location = res.headers.location;
        settle(undefined, location ? { ...result, location } : result);
      });
      res.once('error', (error) => settle(error));
    });
    const deadline = setTimeout(
      () => req.destroy(new Error(`Таймаут запроса ${url.href} (больше ${TIMEOUT_MS / 1000} с)`)),
      TIMEOUT_MS,
    );
    const settle = (
      error: Error | undefined,
      value?: { status: number; location?: string; body: Buffer },
    ) => {
      clearTimeout(deadline);
      if (error) reject(error);
      else if (value) resolve(value);
    };
    req.once('timeout', () => req.destroy(new Error(`Таймаут запроса ${url.href}`)));
    req.once('error', (error) => settle(error));
    req.end();
  });
}

export async function download(address: string): Promise<Download> {
  let url = new URL(address);
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const res = await getOnce(url);
    if (res.status >= 300 && res.status < 400 && res.location) {
      url = new URL(res.location, url);
      continue;
    }
    if (res.status !== 200) throw new Error(`${url.href}: HTTP ${res.status}`);
    return { bytes: res.body, finalUrl: url.href };
  }
  throw new Error(`${address}: слишком много перенаправлений`);
}
