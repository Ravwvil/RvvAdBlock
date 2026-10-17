// Встроенный скрипт для страниц YouTube: убирает рекламу из данных плеера и обходит блокировку
// плеера за блокировщик рекламы. Регистрируется service worker'ом
// (chrome.scripting.registerContentScripts) в мире MAIN на document_start — раньше любых скриптов
// страницы. Работает только на youtube.com и youtube-nocookie.com, в том числе во встроенных
// плеерах на других сайтах.
//
// Скрипт выполняется в контексте страницы: у него нет доступа к chrome.* и никакой связи
// с расширением. Он ничего не загружает и не отправляет. Что он делает:
//   1. ytInitialPlayerResponse (первая загрузка) — без рекламных полей (prune.ts);
//   2. ответы плеера по сети (fetch и XHR) — рекламные поля переименованы, на m.youtube.com из
//      ответа /get_watch убраны рекламные карточки (network.ts);
//   3. JSON.parse — лента Shorts без рекламы, а вне www — и ответы плеера без рекламных полей;
//   4. на www.youtube.com — защита перехватов от обхода, ускорение штрафной задержки
//      (guards.ts) и обход экрана «блокировщики рекламы запрещены» и вшитой рекламы (recovery.ts).
// Выбор приёмов для каждого хоста повторяет правила uBlock Origin для YouTube (октябрь 2026).
import { YOUTUBE_WWW_HOSTS } from '../shared/youtube.ts';
import {
  hookAbnormalityHandlers,
  hookPenaltyTimer,
  neuterBypassScripts,
  preventDomBypass,
} from './guards.ts';
import { hookFetch, hookXhr } from './network.ts';
import { INITIAL_AD_KEYS, pruneAds, pruneShorts, type AdKey } from './prune.ts';
import { callOriginal, hookMethod } from './proxy.ts';
import { startRecovery } from './recovery.ts';

/** Перехват присваивания глобальной переменной: `var ytInitialPlayerResponse = {…}`. */
function trapGlobal(name: string, keys: readonly AdKey[]): void {
  let stored: unknown = Reflect.get(window, name);
  pruneAds(stored, keys);
  try {
    // Для уже существующего свойства окна `var` в скрипте страницы не создаёт новое,
    // а вызывает сеттер.
    Object.defineProperty(window, name, {
      configurable: true,
      enumerable: true,
      get: () => stored,
      set: (value: unknown) => {
        pruneAds(value, keys);
        stored = value;
      },
    });
  } catch {
    // Свойство уже неконфигурируемое — остаются перехваты сети.
  }
}

function hookJsonParse(prune: (value: unknown) => boolean): void {
  hookMethod(JSON, 'parse', (target, thisArg, args) => {
    const result = callOriginal(target, thisArg, args);
    prune(result);
    return result;
  });
}

const www = YOUTUBE_WWW_HOSTS.includes(location.hostname);
// YouTube TV: перезапрашивать ролик там нельзя (как и в правилах uBO; встроенный плеер /embed/
// правила uBO с октября 2026 обрабатывают так же, как страницу ролика).
const recoverable = www && location.pathname !== '/tv';

trapGlobal('ytInitialPlayerResponse', INITIAL_AD_KEYS);
trapGlobal('playerResponse', ['adPlacements']);
// На www разбор JSON трогает только Shorts, а ответы плеера правятся на уровне сети —
// так сейчас устроены правила uBO для www.youtube.com.
hookJsonParse(www ? pruneShorts : (value) => pruneAds(value));
// На мобильном сайте рекламные карточки приходят в ответе /get_watch (правило uBO для m.youtube.com).
hookFetch(location.hostname === 'm.youtube.com');
hookXhr();
if (www) {
  hookPenaltyTimer();
  preventDomBypass();
  neuterBypassScripts();
  if (recoverable) {
    hookAbnormalityHandlers();
    startRecovery();
  }
}
