// Регистрация бандлов скриптлетов (scriptlets/meta.json) как content scripts: Chrome сам внедряет
// их на document_start, до скриптов страницы, только на хостах бандла.
//
// Бандлы правил с entity («site.*»), выражением вместо домена и «host>>» регистрироваться заранее
// не могут: шаблоны Chrome их не выражают. Их внедряет handleDynamicScriptlets по запросу content
// script (при первом визите — с небольшим опозданием) и запоминает хост, после чего бандл
// регистрируется и на нём.
//
// В режиме «только на выбранных сайтах» регистрация есть лишь для хостов включённых сайтов.
// Во фрейм другого сайта во включённой вкладке (встроенный плеер) бандлы его хоста тем же
// способом внедряет handleDynamicScriptlets — каждый раз, без запоминания.
import type { HostPairs } from '../shared/host-pairs.ts';
import { entitySuffixLabels } from '../shared/psl.ts';
import {
  dynamicBundlesFor,
  isRegisteredHost,
  LEARNED_HOSTS_KEY,
  staticBundlesFor,
  SCRIPTLET_SCRIPT_PREFIX,
  SCRIPTLETS_META_PATH,
  scriptletRegistrations,
  suffixHelperFile,
  type ScriptletsMeta,
  type ScriptletWorld,
} from '../shared/scriptlets.ts';
import type { Settings } from '../shared/settings.ts';
import { isSiteProtected } from '../shared/site-scope.ts';
import { syncContentScripts } from './content-scripts.ts';
import { hostStore } from './host-store.ts';
import { packageFiles } from './package-files.ts';
import { loadSuffixList } from './psl.ts';
import type { Schedule } from './queue.ts';
import { senderDocument } from './sender.ts';
import { loadSettings } from './settings-store.ts';

const load = packageFiles((meta: ScriptletsMeta) => meta);

const hosts = hostStore(LEARNED_HOSTS_KEY);
export const loadScriptletsMeta = (): Promise<ScriptletsMeta> => load(SCRIPTLETS_META_PATH);

/** Приводит зарегистрированные бандлы в соответствие с настройками и запомненными хостами. */
export async function reconcileScriptlets(settings: Settings): Promise<void> {
  let desired: chrome.scripting.RegisteredContentScript[] = [];
  // При первой установке список сайтов пуст. Снимать старые регистрации при очистке
  // списка всё равно нужно, а читать таблицы из пакета незачем.
  if (
    settings.enabled &&
    settings.scriptlets &&
    (settings.mode === 'all' || settings.sites.length)
  ) {
    const [meta, learned, suffixes] = await Promise.all([
      loadScriptletsMeta(),
      hosts.load(),
      loadSuffixList(),
    ]);
    desired = scriptletRegistrations(meta, settings, learned, suffixes);
  }
  await syncContentScripts((id) => id.startsWith(SCRIPTLET_SCRIPT_PREFIX), desired);
}

/**
 * Внедряет бандлы entity и «host>>», подходящие документу-отправителю, и запоминает его хост.
 * Для уже запомненного хоста бандл зарегистрирован и сработал сам — внедрять повторно нельзя.
 */
export async function handleDynamicScriptlets(
  sender: chrome.runtime.MessageSender,
  schedule: Schedule,
  reportedTop?: string | null,
): Promise<void> {
  const doc = senderDocument(sender, reportedTop);
  if (!doc) return;
  const { own, top, target } = doc;

  const settings = await loadSettings();
  if (!settings.scriptlets || !isSiteProtected(settings, top)) return;
  const [meta, suffixes] = await Promise.all([loadScriptletsMeta(), loadSuffixList()]);
  // На зарегистрированном хосте обычные бандлы и запомненные бандлы entity Chrome внедрил сам.
  const registered = isRegisteredHost(settings, own);
  let dynamic = dynamicBundlesFor(meta, settings, own, top, suffixes);
  if (registered && dynamic.length > 0) {
    const learned = await hosts.load();
    dynamic = dynamic.filter(
      (bundle) => !learned.some(([id, host]) => id === bundle.id && host === own),
    );
  }
  const matched = [...(registered ? [] : staticBundlesFor(meta, settings, own)), ...dynamic];
  if (matched.length === 0) return;

  // Перед каждым бандлом entity — его скрипт-помощник с длиной публичного суффикса хоста: бандл
  // читает её и сразу удаляет.
  const labels = entitySuffixLabels(own, suffixes);
  const filesOf = (bundle: { readonly file: string }): string[] => {
    const helper = dynamic.some((d) => d.file === bundle.file)
      ? suffixHelperFile(bundle.file, labels)
      : null;
    return helper === null ? [bundle.file] : [helper, bundle.file];
  };
  const worlds: ScriptletWorld[] = ['MAIN', 'ISOLATED'];
  const injections = worlds.map(async (world) => {
    const files = matched.filter((b) => b.world === world).flatMap(filesOf);
    if (files.length === 0) return;
    await chrome.scripting.executeScript({ target, files, world, injectImmediately: true });
  });
  // Документ мог уже исчезнуть (переход, закрытие вкладки) — это не ошибка.
  await Promise.allSettled(injections);

  // Запоминать хост есть смысл, только если на нём возможна регистрация. Хосты из окна
  // инкогнито не запоминаются: запись пережила бы его закрытие. Там бандл внедряется при каждом
  // визите, как при первом.
  if (!registered || dynamic.length === 0 || doc.incognito) return;
  const pairs: HostPairs = dynamic.map((bundle) => [bundle.id, own]);
  await schedule(async () => {
    const current = await loadSettings();
    if (!current.scriptlets || !isSiteProtected(current, top) || !isRegisteredHost(current, own))
      return;
    if (await hosts.remember(pairs)) await reconcileScriptlets(current);
  });
}
