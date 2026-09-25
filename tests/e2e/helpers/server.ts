// Локальный HTTP-сервер для e2e: сам раздаёт тестовую страницу и «рекламные» ресурсы
// и записывает каждый полученный запрос. Если запроса нет в журнале — его заблокировал браузер.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

// 1×1 прозрачный GIF.
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

export interface ServedRequest {
  readonly host: string;
  readonly path: string;
}

export interface TestServer {
  readonly port: number;
  /** http://<host>:<port> */
  origin(host: string): string;
  readonly requests: ServedRequest[];
  /** Был ли запрос к host с путём path (точное совпадение пути без query). */
  requested(host: string, path: string): boolean;
  reset(): void;
  close(): Promise<void>;
}

function page(o: (host: string) => string): string {
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<title>RvvAdBlock e2e</title>
<style>
  /* Страница пытается перебить скрытие: user-стили расширения должны победить. */
  .test-ad { display: block !important; }
</style>
</head>
<body>
<div id="content" class="content">Контент страницы</div>
<div id="generic-ad" class="test-ad">generic ad</div>
<div id="site-ad" class="site-only-ad">site-specific ad</div>
<div id="excepted-ad" class="excepted-ad">excepted ad</div>
<div id="ru-ad" class="ru-test-ad">ru ad</div>
<img id="banner" src="${o('cdn.localhost')}/img/banner-ad.png" alt="">
<img id="pixel" src="${o('tracker.localhost')}/pixel/track.gif" alt="">
<script src="${o('ads.localhost')}/ad.js"></script>
<script src="${o('ads.localhost')}/allowed-by-list.js"></script>
<script src="${o('cdn.localhost')}/regex-ad-123.js"></script>
<script src="${o('xn--80aanufhx.localhost')}/idn.js"></script>
<script src="${o('cdn.localhost')}/ok.js"></script>
<iframe id="frame" src="${o('frame.localhost')}/frame.html"></iframe>
</body>
</html>`;
}

function frame(o: (host: string) => string): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"></head><body>
<div id="frame-ad" class="test-ad">frame ad</div>
<div id="frame-content">frame content</div>
<script src="${o('ads.localhost')}/frame-ad.js"></script>
</body></html>`;
}

export async function startServer(): Promise<TestServer> {
  const requests: ServedRequest[] = [];
  let port = 0;
  const origin = (host: string): string => `http://${host}:${port}`;

  const handler = (req: IncomingMessage, res: ServerResponse): void => {
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    requests.push({ host, path });
    res.setHeader('cache-control', 'no-store');
    if (path === '/page.html') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(page(origin));
    } else if (path === '/frame.html') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(frame(origin));
    } else if (path.endsWith('.js')) {
      res.setHeader('content-type', 'text/javascript');
      res.end(`(self.__loaded ??= []).push(${JSON.stringify(host + path)});`);
    } else if (path.endsWith('.png') || path.endsWith('.gif')) {
      res.setHeader('content-type', 'image/gif');
      res.end(GIF);
    } else {
      res.statusCode = 404;
      res.end();
    }
  };

  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;

  return {
    port,
    origin,
    requests,
    requested: (host, path) => requests.some((r) => r.host === host && r.path === path),
    reset: () => {
      requests.length = 0;
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
