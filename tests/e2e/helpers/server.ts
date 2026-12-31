// Локальный HTTP-сервер для e2e: сам раздаёт тестовую страницу и «рекламные» ресурсы
// и записывает каждый полученный запрос. Если запроса нет в журнале — его заблокировал браузер.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

// 1×1 прозрачный GIF.
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

export interface ServedRequest {
  readonly host: string;
  readonly path: string;
  readonly method: string;
  /** Строка запроса с «?» или пустая. */
  readonly search: string;
}

export interface TestServer {
  /** http://<host>:<port> */
  origin(host: string): string;
  readonly requests: ServedRequest[];
  /** Был ли запрос к host с путём path (точное совпадение пути без query), с методом method. */
  requested(host: string, path: string, method?: string): boolean;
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
<div id="entity-ad" class="entity-ad">entity ad</div>
<div id="shared-ad" class="shared-ad">shared ad</div>
<div id="base-ad" class="base-only-ad">base ad</div>
<div id="shared-attr-ad" data-shared-ad="1">shared attr ad</div>
<div id="base-attr-ad" data-base-only-ad="1">base attr ad</div>
<div id="attr-ad" data-test-ad="1">attr ad</div>
<div id="upper-ad" class="TEST-AD">upper-case class</div>
<img id="banner" src="${o('cdn.localhost')}/img/banner-ad.png" alt="">
<img id="pixel" src="${o('tracker.localhost')}/pixel/track.gif" alt="">
<script src="${o('ads.localhost')}/ad.js"></script>
<script src="${o('ads.localhost')}/allowed-by-list.js"></script>
<script src="${o('cdn.localhost')}/regex-ad-123.js"></script>
<script src="${o('xn--80aanufhx.localhost')}/idn.js"></script>
<script src="${o('cdn.localhost')}/ok.js"></script>
<script src="${o('adguard.localhost')}/ad.js"></script>
<script src="${o('ublock.localhost')}/ad.js"></script>
<script src="${o('fixes.localhost')}/ad.js"></script>
<script src="${o('lists.localhost')}/ublockunbreak.js"></script>
<script src="${o('lists.localhost')}/ublockprivacy.js"></script>
<script src="${o('lists.localhost')}/rucounters.js"></script>
<script src="${o('lists.localhost')}/adguardtracking.js"></script>
<script src="${o('lists.localhost')}/adguardurltracking.js"></script>
<script src="${o('lists.localhost')}/adguardmobile.js"></script>
<script src="${o('lists.localhost')}/adguardbase.js"></script>
<script src="${o('other-platform.localhost')}/ok.js"></script>
<img id="sprite" src="${o('cdn.localhost')}/sprite.svg#icon" alt="">
<script src="${o('rr-free.localhost')}/lib.js"></script>
<script src="${o('rr-blocked.localhost')}/tag.js"></script>
<script src="${o('entityad.localhost')}/ad.js"></script>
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

/** Страница со встроенным фреймом другого сайта (как сайт с чужим плеером). */
function embedPage(o: (host: string) => string): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"></head><body>
<h1>embed</h1>
<iframe id="player" src="${o('scriptlets.localhost')}/scriptlets.html"></iframe>
</body></html>`;
}

/**
 * Страница, которая открывает новые вкладки и окна всеми способами (фильтры $popup — в фикстурах
 * ublock.txt и easylist.txt). Кнопка — потому что без нажатия Chrome сам блокирует window.open.
 */
function popupsPage(o: (host: string) => string, slow: boolean): string {
  const ad = `${o('popad.localhost')}/landing.html`;
  const plain = `${o('plain.localhost')}/landing.html`;
  const buttons: Record<string, string> = {
    'open-ad': `window.open('${ad}')`,
    'open-plain': `window.open('${plain}')`,
    'open-window': `window.open('${ad}', '_blank', 'width=300,height=200')`,
    'open-noopener': `window.open('${ad}', '_blank', 'noopener')`,
    'open-blank': `const w = window.open('about:blank'); setTimeout(() => { w.location = '${ad}'; }, 200)`,
    'open-redirect': `window.open('${o('popad.localhost')}/redirect?to=' + encodeURIComponent('${plain}'))`,
    'open-excepted': `window.open('${o('popad.localhost')}/allowed.html')`,
    'open-3p': `window.open('${o('pop3p.localhost')}/landing.html')`,
    'open-domain': `window.open('${o('plain.localhost')}/landing-ad.html')`,
    'open-platform': `window.open('${o('shop.platform.localhost')}/landing.html')`,
  };
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>popups</title></head><body>
${Object.keys(buttons)
  .map((id) => `<button id="${id}">${id}</button>`)
  .join('\n')}
<a id="link-ad" href="${ad}" target="_blank">ad link</a>
<a id="link-redirect" href="${o('plain.localhost')}/redirect?to=${encodeURIComponent(ad)}" target="_blank">redirect link</a>
<a id="link-shadow" href="${ad}" target="_blank"><x-label></x-label></a>
<iframe id="popframe" src="${o('popframe.localhost')}/popframe.html"></iframe>
<script>
${Object.entries(buttons)
  .map(([id, code]) => `document.getElementById('${id}').onclick = () => { ${code}; };`)
  .join('\n')}
// Ссылка, содержимое которой лежит в shadow root: нажатие приходится внутрь него.
customElements.define('x-label', class extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' }).innerHTML =
      '<span style="display:inline-block;padding:8px">shadow link</span>';
  }
});
</script>
${
  // Страница, которая долго не заканчивает загрузку: скрипт в конце держит разбор документа.
  slow ? '<script src="/slow.js"></script>' : ''
}
</body></html>`;
}

/** Фрейм чужого сайта (как встроенный плеер), из которого открывается окно. */
function popupFramePage(o: (host: string) => string): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"></head><body>
<button id="frame-open">frame-open</button>
<script>
const trigger = document.getElementById('frame-open');
trigger.onclick = (event) => {
  const popup = window.open('${o('plain.localhost')}/landing.html');
  trigger.dataset.opened = event.isTrusted && popup ? 'yes' : 'blocked';
};
</script>
</body></html>`;
}

/** Страница, на которую ведут окна; на ней — ссылка на партнёрский адрес из фильтров $popup. */
const landingPage = (o: (host: string) => string): string => `<!doctype html>
<html><head><meta charset="utf-8"><title>landing</title></head><body>
<p id="landing">landing</p>
<a id="go-partner" href="${o('popad.localhost')}/redirect?to=${encodeURIComponent(
  `${o('plain.localhost')}/landing-ad.html`,
)}">partner link</a>
</body></html>`;

/** Ответ плеера с рекламными полями, как у /youtubei/v1/player. */
const PLAYER_RESPONSE = {
  videoDetails: { videoId: 'test-video' },
  adPlacements: [{ adPlacementRenderer: {} }],
  adSlots: [{ adSlotRenderer: {} }],
  playerAds: [{ playerLegacyDesktopWatchAdsRenderer: {} }],
};

/** Лента Shorts с одним рекламным роликом. */
const REEL_SEQUENCE = {
  entries: ['v1', 'ad', 'v2'].map((id) => ({
    id,
    command: { reelWatchEndpoint: id === 'ad' ? { adClientParams: { isAd: true } } : {} },
  })),
};

const html = (head: string, body: string): string => `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<title>YouTube e2e</title>
${head}
</head>
<body>
${body}
</body>
</html>`;

/**
 * Имитация страницы ролика YouTube: данные плеера приходят всеми путями, которые перехватывает
 * скрипт расширения. Страница записывает в window.__ytResult, какие рекламные поля она увидела.
 */
function playerDataPage(): string {
  return html(
    `<script>var ytInitialPlayerResponse = ${JSON.stringify(PLAYER_RESPONSE)};</script>`,
    `<script>
(async () => {
  const AD_KEYS = ['adPlacements', 'adSlots', 'playerAds'];
  const ads = (o) => AD_KEYS.filter((k) => o && typeof o === 'object' && k in o);
  const xhr = (responseType) => new Promise((resolve) => {
    const request = new XMLHttpRequest();
    request.open('GET', '/youtubei/v1/player');
    request.responseType = responseType;
    request.onload = () => resolve(responseType === 'json' ? request.response : JSON.parse(request.responseText));
    request.send();
  });
  const result = {};
  result.initial = ads(window.ytInitialPlayerResponse);
  result.initialVideo = window.ytInitialPlayerResponse.videoDetails.videoId;
  const wrapper = JSON.parse(${JSON.stringify(JSON.stringify({ playerResponse: PLAYER_RESPONSE }))});
  result.jsonParse = ads(wrapper.playerResponse);
  result.fetchJson = ads(await (await fetch('/youtubei/v1/player')).json());
  result.fetchText = ads(JSON.parse(await (await fetch('/youtubei/v1/player')).text()));
  result.xhrJson = ads(await xhr('json'));
  result.xhrText = ads(await xhr(''));
  const reels = await (await fetch('/youtubei/v1/reel/reel_watch_sequence')).json();
  result.reels = reels.entries.map((e) => e.id);
  window.__ytResult = result;
})();
</script>`,
  );
}

/**
 * Приёмы YouTube против блокировщиков: встроенный скрипт, берущий «чистый» fetch, штрафной
 * таймер на 17 с, пустой iframe с неперехваченными функциями, обработчик onAbnormalityDetected.
 */
function guardsPage(): string {
  return html(
    `<script>window.__bypassScriptRan = false;</script>
<script>/* window,"fetch" */ window.__bypassScriptRan = true;</script>`,
    `<script>
(async () => {
  const result = { bypassScriptRan: window.__bypassScriptRan };
  const started = performance.now();
  result.penalty = await Promise.race([
    new Promise((resolve) => setTimeout((() => resolve('fired')).bind(null), 17000)),
    new Promise((resolve) => setTimeout(() => resolve('timeout'), 3000)),
  ]);
  result.penaltyFast = performance.now() - started < 1000;
  const frame = document.createElement('iframe');
  document.body.appendChild(frame);
  const w = frame.contentWindow;
  result.frameShared = w.fetch === window.fetch && w.Request === window.Request && w.JSON.parse === window.JSON.parse;
  result.abnormalityCalled = await new Promise((resolve) => {
    let called = false;
    Promise.resolve().then(function onAbnormalityDetected() { called = true; });
    setTimeout(() => resolve(called), 100);
  });
  result.toStrings = [JSON.parse.toString(), window.fetch.toString(), Promise.prototype.then.toString()];
  window.__ytResult = result;
})();
</script>`,
  );
}

/** Экран «блокировщики рекламы запрещены» в ответе плеера (как у YouTube). */
const ADBLOCK_WALL_RESPONSE = {
  videoDetails: { videoId: 'wall-video' },
  playerConfig: { playbackStartConfig: { startSeconds: 12 } },
  playabilityStatus: {
    status: 'UNPLAYABLE',
    errorScreen: {
      playerErrorMessageRenderer: {
        subreason: {
          runs: [
            {
              navigationEndpoint: {
                commandMetadata: { webCommandMetadata: { webPageType: 'WEB_PAGE_TYPE_UNKNOWN' } },
                urlEndpoint: { url: 'https://support.google.com/youtube/answer/3037019' },
              },
            },
          ],
        },
      },
    },
  },
};

/**
 * Имитация плеера #movie_player с API YouTube. Сценарий wall: плеер показывает экран блокировки;
 * ssap: играет реклама, вшитая в поток. Вызовы API записываются в window.__calls.
 */
function playerPage(scenario: 'wall' | 'wall-steady' | 'ssap'): string {
  return html(
    '',
    `<div id="movie_player"></div>
<script>
window.ytcfg = { data_: { INNERTUBE_CONTEXT: { client: {
  clientName: 'WEB', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
} } } };
const calls = [];
window.__calls = calls;
const player = document.getElementById('movie_player');
let response = ${JSON.stringify(ADBLOCK_WALL_RESPONSE)};
let stats = { debug_info: ${JSON.stringify(scenario === 'ssap' ? 'SSAP, AD 1/1' : '')}, buffer_health_seconds: '5.00 s', resolution: '1280x720' };
if (${JSON.stringify(scenario)} === 'ssap') response = { videoDetails: { videoId: 'ssap-video' } };
player.getPlayerResponse = () => response;
player.getStatsForNerds = () => stats;
player.getProgressState = () => ({ current: 2, duration: 15, loaded: 15 });
player.getPlayerStateObject = () => ({ isBuffering: false });
player.getPlaylistId = () => 'PL';
player.loadVideoById = (id, start) => {
  calls.push(['load', id, start, window.ytcfg.data_.INNERTUBE_CONTEXT.client.userAgent]);
  // wall-steady: стена не уходит ни при какой стратегии — автомат должен остановиться сам.
  if (${JSON.stringify(scenario)} !== 'wall-steady') response = { videoDetails: { videoId: id } };
};
player.seekTo = (to) => {
  calls.push(['seek', to]);
  stats = { debug_info: '', buffer_health_seconds: '5.00 s', resolution: '1280x720' };
};
window.addEventListener('load', () => setTimeout(() => {
  // Запрос плеера, как его отправляет YouTube: userAgent берётся из ytcfg.
  const body = JSON.parse(JSON.stringify({
    attestationRequest: { omitBotguardData: true },
    context: { client: window.ytcfg.data_.INNERTUBE_CONTEXT.client },
    playbackContext: { contentPlaybackContext: { referer: location.href, lactMilliseconds: '-1' } },
  }));
  window.__ytResult = { calls, body };
}, 200));
</script>`,
  );
}

/** Рекламный VAST: если бы расширение не подменило ответ, плеер показал бы ролик ad-1. */
const AD_VAST =
  '<VAST version="3.0"><Ad id="ad-1"><InLine><AdTitle>ad</AdTitle></InLine></Ad></VAST>';

/**
 * Страница с «плеером»: IMA SDK, VAST-запрос, преролл, маячок. Результаты — в window.__result.
 * Правила для этих адресов — в фикстуре tests/e2e/fixtures/filters/ublock.txt.
 */
function playerAdsPage(o: (host: string) => string): string {
  const player = o('player.localhost');
  return html(
    `<script src="${player}/ima3.js"></script>
<script src="${player}/excepted.js" onerror="window.__exceptedBlocked = true"></script>`,
    `<video id="preroll" src="${player}/preroll.mp4" preload="auto" muted></video>
<script>
(async () => {
  const result = {};
  result.ima = typeof window.google?.ima?.AdsLoader === 'function';
  result.exceptedBlocked = window.__exceptedBlocked === true;
  result.vast = await (await fetch('${player}/vast.xml')).text();
  const video = document.getElementById('preroll');
  await new Promise((resolve) => {
    if (video.readyState >= 1) return resolve();
    video.onloadedmetadata = resolve;
    video.onerror = resolve;
    setTimeout(resolve, 5000);
  });
  result.videoDuration = video.duration;
  const send = (method) => fetch('${player}/beacon', { method, mode: 'no-cors' }).then(() => 'sent', () => 'blocked');
  result.beaconPost = await send('POST');
  result.beaconGet = await send('GET');
  window.__result = result;
})();
</script>`,
  );
}

/** Страница, к ответу которой расширение добавляет CSP (правило $csp в фикстуре). */
const CSP_PAGE = html('', '<script>window.__inlineRan = true;</script>');

/** Страница для процедурной косметики и стилей (правила — в фикстурах ublock, ruadlist, adguardru). */
const PROCEDURAL_PAGE = html(
  '',
  `<div class="card" id="card-ad">Реклама здесь</div>
<div class="card" id="card-ok">Контент</div>
<div id="wrap"><div><span class="label">Спонсор</span></div></div>
<div class="ad-box" id="ad-box">ad box</div>
<div class="promo" id="promo">promo</div>
<section data-kind="ad" id="xsec">section</section>
<div class="feed-item" id="feed-ad"><div class="meta">sponsored</div></div>
<div class="feed-item" id="feed-ok"><div class="meta">news</div></div>
<div class="old" id="old"><div class="inner-ad"></div></div>
<div class="sticky" id="sticky" style="position: fixed">sticky</div>
<div class="banner" id="banner-buy">Купить сейчас</div>
<div class="banner" id="banner-ok">Новости</div>
<div class="excepted-proc" id="excepted">Реклама, но с исключением</div>
<div class="path-ad" id="path-ad">реклама раздела</div>
<div class="path-style" id="path-style">стиль раздела</div>
<div class="path-main" id="path-main">только на главной</div>
<script>
setTimeout(() => {
  const late = document.createElement('div');
  late.className = 'late';
  late.id = 'late';
  late.textContent = 'Реклама, добавленная позже';
  document.body.appendChild(late);
}, 300);
</script>`,
);

/** HLS-плейлист с рекламным сегментом (m3u-prune в фикстуре убирает ad-segment). */
const PLAYLIST = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXTINF:5.0,',
  'content-1.ts',
  '#EXTINF:5.0,',
  'ad-segment-1.ts',
  '#EXTINF:5.0,',
  'content-2.ts',
  '#EXT-X-ENDLIST',
  '',
].join('\n');

/**
 * Страница для скриптлетов (правила — в фикстурах ublock.txt, easylist.txt, adguardru.txt).
 * Первый скрипт страницы читает то, что скриптлеты должны были подготовить до него.
 */
const SCRIPTLETS_PAGE = html(
  `<script>
window.__early = {
  adsEnabled: window.adsEnabled,
  adguardFlag: window.adguardFlag,
  trustedOk: window.trustedOk,
  trustedFlag: window.trustedFlag,
  genericFlag: window.genericFlag,
  entityFlag: window.entityFlag,
  patternFlag: window.patternFlag,
  patternAdg: window.patternAdg,
};
try { void window.adBlockDetected; window.__early.aopr = 'no-throw'; } catch { window.__early.aopr = 'threw'; }
try { void window.entityTrap; window.__early.entityTrap = 'no-throw'; } catch { window.__early.entityTrap = 'threw'; }
</script>`,
  `<div id="banner" class="banner ad-class entity-class">banner</div>
<script>
(async () => {
  const result = { ...window.__early };
  result.jsonParse = Object.keys(JSON.parse('{"ads":[1],"content":2}'));
  result.vast = await (await fetch('/vast.xml')).text();
  result.m3u = await (await fetch('/playlist.m3u8')).text();
  result.feed = Object.keys(await (await fetch('/api/feed')).json());
  await new Promise((resolve) => setTimeout(resolve, 300));
  result.bannerClass = document.getElementById('banner').className;
  window.__result = result;
})();
</script>`,
);

function watchPage(scenario: string | null): string {
  if (scenario === 'guards') return guardsPage();
  if (scenario === 'wall' || scenario === 'wall-steady' || scenario === 'ssap') {
    return playerPage(scenario);
  }
  return playerDataPage();
}

/** Записывает, как страница была показана: persisted — из кэша переходов «назад/вперёд». */
const QUIET_PAGE = html(
  '',
  `<p id="quiet">quiet</p>
<script>
window.__shown = [];
addEventListener('pageshow', (event) => window.__shown.push(event.persisted));
</script>`,
);

export async function startServer(): Promise<TestServer> {
  const requests: ServedRequest[] = [];
  let port = 0;
  const origin = (host: string): string => `http://${host}:${port}`;

  const handler = (req: IncomingMessage, res: ServerResponse): void => {
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname;
    requests.push({ host, path, method: req.method ?? 'GET', search: url.search });
    res.setHeader('cache-control', 'no-store');
    // Страницы тестов читают ответы других *.localhost через fetch.
    res.setHeader('access-control-allow-origin', '*');
    if (path === '/player.html') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(playerAdsPage(origin));
    } else if (path === '/embed.html') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(embedPage(origin));
    } else if (path === '/popups.html') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(popupsPage(origin, url.searchParams.has('slow')));
    } else if (path === '/hdr.js') {
      // Скрипт с заголовком ответа из параметра h=имя:значение — для правил $header.
      const [name = '', value = ''] = (url.searchParams.get('h') ?? '').split(':');
      if (name !== '') res.setHeader(name, value);
      res.setHeader('content-type', 'text/javascript');
      res.end('');
    } else if (path === '/slow.js') {
      setTimeout(() => {
        res.setHeader('content-type', 'text/javascript');
        res.end('');
      }, 4000);
    } else if (path === '/popframe.html') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(popupFramePage(origin));
    } else if (
      path === '/landing.html' ||
      path === '/landing-ad.html' ||
      path === '/allowed.html'
    ) {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(landingPage(origin));
    } else if (path === '/redirect') {
      // Рекламная сеть: адрес сразу ведёт на сайт рекламодателя. Пауза — как сетевая задержка.
      setTimeout(() => {
        res.statusCode = 302;
        res.setHeader('location', url.searchParams.get('to') ?? '/landing.html');
        res.end();
      }, 100);
    } else if (path === '/csp.html') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(CSP_PAGE);
    } else if (path === '/procedural.html') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(PROCEDURAL_PAGE);
    } else if (path === '/scriptlets.html') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(SCRIPTLETS_PAGE);
    } else if (path === '/playlist.m3u8') {
      res.setHeader('content-type', 'application/vnd.apple.mpegurl');
      res.end(PLAYLIST);
    } else if (path === '/api/feed') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ads: [{ id: 'ad' }], items: [1, 2] }));
    } else if (path === '/vast.xml') {
      res.setHeader('content-type', 'text/xml');
      res.end(AD_VAST);
    } else if (path === '/beacon') {
      res.statusCode = 204;
      res.end();
    } else if (
      ['/page.html', '/shop/page.html', '/plain/page.html', '/news/page.html'].includes(path)
    ) {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(page(origin));
    } else if (path === '/benchmark.html') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      const blocks =
        '<div id="generic" class="test-ad">Общий</div><div id="specific" class="site-only-ad">Доменный</div>';
      // В шаблоне классы ещё не видны обзору документа. В статическом случае
      // ставим отметку прямо перед тем, как парсер добавит блоки в DOM.
      res.end(
        html(
          '',
          '<p id="content">Контент</p>' +
            (url.searchParams.has('static')
              ? '<script>performance.mark("added")</script>' + blocks
              : '<template>' + blocks + '</template>'),
        ),
      );
    } else if (path === '/quirks.html') {
      // Без doctype — режим совместимости: class и id сравниваются без учёта регистра.
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(
        '<html><head><meta charset="utf-8"><title>quirks</title></head><body>' +
          '<div id="content">content</div><div id="generic-ad" class="test-ad">ad</div>' +
          // Класса «late-ad» в нижнем регистре на странице нет: найти селектор можно, только
          // сравнивая без учёта регистра.
          '<div id="upper-ad" class="Late-AD">upper-case class</div></body></html>',
      );
    } else if (path === '/quiet.html') {
      // Простая страница без «no-store»: такую Chrome кладёт в кэш переходов «назад/вперёд».
      res.setHeader('cache-control', 'no-cache');
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(QUIET_PAGE);
    } else if (path === '/frame.html') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(frame(origin));
    } else if (path === '/watch') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(watchPage(url.searchParams.get('scenario')));
    } else if (path === '/youtubei/v1/player') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(PLAYER_RESPONSE));
    } else if (path === '/youtubei/v1/reel/reel_watch_sequence') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(REEL_SEQUENCE));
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
    origin,
    requests,
    requested: (host, path, method) =>
      requests.some(
        (r) => r.host === host && r.path === path && (method === undefined || r.method === method),
      ),
    reset: () => {
      requests.length = 0;
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
