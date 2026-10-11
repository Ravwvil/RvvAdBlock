// Сведения о сайте для popup: какие правила списков написаны именно для него. Считает service
// worker — у него уже загружены данные скрытия и таблица бандлов скриптлетов.
import { dynamicBundlesFor, staticBundlesFor } from '../shared/scriptlets.ts';
import { enabledLists } from '../shared/settings.ts';
import type { SiteInfo } from '../shared/site-info.ts';
import { isSiteProtected } from '../shared/site-scope.ts';
import { planCosmetics } from './cosmetic.ts';
import { loadSuffixList } from './psl.ts';
import { loadScriptletsMeta } from './scriptlets.ts';
import { loadSettings } from './settings-store.ts';

/** Что списки делают на страницах сайта host; на сайте без защиты — ничего. */
export async function siteInfo(host: string): Promise<SiteInfo> {
  const settings = await loadSettings();
  if (!isSiteProtected(settings, host)) return { cosmetic: 0, scriptlets: [] };
  const [plan, meta, suffixes] = await Promise.all([
    planCosmetics(host, host, enabledLists(settings)),
    loadScriptletsMeta(),
    loadSuffixList(),
  ]);
  // У бандла общих правил («##+js(…)» без доменов) имени скриптлета нет: он не про этот сайт.
  const bundles = [
    ...staticBundlesFor(meta, settings, host),
    ...dynamicBundlesFor(meta, settings, host, host, suffixes),
  ];
  const scriptlets = new Set(bundles.flatMap((bundle) => bundle.scriptlet ?? []));
  return { cosmetic: plan?.specific ?? 0, scriptlets: [...scriptlets].sort() };
}
