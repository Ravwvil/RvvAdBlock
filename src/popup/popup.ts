// Popup: текущий сайт, статус защиты, переключатели, число заблокированного на странице (всего и
// по спискам), что ещё списки делают на сайте и какие окна с рекламой закрыты, подсказка о
// встроенном плеере YouTube, возраст списков фильтров.
import { TOGGLE_SITE_COMMAND } from '../shared/commands.ts';
import { httpHostOf } from '../shared/domain.ts';
import { DYNAMIC_RULESET_ID } from '../shared/entity-rules.ts';
import type { FilterListId } from '../shared/filter-lists.ts';
import { listsAge } from '../shared/filters-age.ts';
import type { FiltersMeta } from '../shared/filters-meta.ts';
import type { UiRequest } from '../shared/messages.ts';
import { toUnicodeHostname } from '../shared/punycode.ts';
import { watchFailedRulesets } from '../shared/rulesets-status.ts';
import {
  canonicalAllowlistHost,
  enabledLists,
  normalizeSettings,
  SETTINGS_KEY,
  type Settings,
} from '../shared/settings.ts';
import { CLOSED_POPUPS_KEY, closedPopupsOf, normalizeClosedPopups } from '../shared/site-info.ts';
import { findAllowlistEntry, isSiteProtected } from '../shared/site-scope.ts';
import { uncoveredYoutubeDomains } from '../shared/youtube.ts';
import { blockedOnPage } from '../ui/blocked-count.ts';
import { byId, h, isSwitchOn, setSwitch } from '../ui/dom.ts';
import { applyI18n, formatNumber, relativeDays, t } from '../ui/i18n.ts';
import { call, errorCode, loadFiltersMeta, siteInfo } from '../ui/rpc.ts';

interface TabInfo {
  readonly id: number;
  /** null — служебная страница (chrome://, магазин расширений и т. п.). */
  readonly host: string | null;
}

const hostEl = byId('site-host');
const statusEl = byId('site-status');
const statusTextEl = byId('site-status-text');
const networkWarning = byId('network-warning');
const networkWarningText = byId('network-warning-text');
const countEl = byId('blocked-count');
const blockedDetails = byId('blocked-details');
const blockedLists = byId('blocked-lists');
const siteDetails = byId('site-details');
const siteDetailsList = byId('site-details-list');
const siteToggle = byId<HTMLButtonElement>('site-toggle');
const globalToggle = byId<HTMLButtonElement>('global-toggle');
const allowedByEl = byId('allowed-by');
const youtubeHint = byId('youtube-hint');
const youtubeHintText = byId('youtube-hint-text');
const youtubeHintEnable = byId<HTMLButtonElement>('youtube-hint-enable');
const listsAgeEl = byId('lists-age');
const reloadBanner = byId('reload-banner');
const errorEl = byId('error');

let settings: Settings;
let failedRulesets: FilterListId[] = [];
let pendingChanges = 0;
let filtersMeta: FiltersMeta | null = null;
let tab: TabInfo | null = null;
/** Хосты всех фреймов страницы вкладки (пусто — узнать не удалось). */
let frameHosts: readonly string[] = [];
let changed = false;

/** Вкладка, для которой открыт popup. `?tabId=` — для автотестов, где popup открыт как страница. */
async function currentTab(): Promise<TabInfo | null> {
  const param = new URLSearchParams(location.search).get('tabId');
  const tabInfo =
    param !== null && /^\d+$/.test(param)
      ? await chrome.tabs.get(Number(param))
      : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (tabInfo?.id === undefined) return null;
  return { id: tabInfo.id, host: httpHostOf(tabInfo.url) };
}

function render(): void {
  const host = tab?.host ?? null;
  const selected = settings.mode === 'selected';
  // Запись списка, которая покрывает сайт: в режиме «selected» — список включённых сайтов,
  // в режиме «all» — белый список.
  const entry = host
    ? findAllowlistEntry(host, selected ? settings.sites : settings.allowlist)
    : null;
  const siteOn = host !== null && isSiteProtected({ ...settings, enabled: true }, host);

  hostEl.textContent = host ? toUnicodeHostname(host) : t('popupUnsupported');
  hostEl.title = host ?? '';
  statusEl.hidden = host === null;
  const on = settings.enabled && siteOn;
  statusEl.dataset.state = on ? 'on' : 'off';
  statusTextEl.textContent = t(
    on ? 'popupStatusOn' : settings.enabled ? 'popupStatusSiteOff' : 'popupStatusGlobalOff',
  );

  setSwitch(siteToggle, siteOn, host === null);
  // Подсказка, если сайт покрыт записью родительского домена: выключатель снимет именно её.
  const coveredByParent = host !== null && entry !== null && entry !== canonicalAllowlistHost(host);
  allowedByEl.hidden = !coveredByParent;
  allowedByEl.textContent = coveredByParent
    ? t(selected ? 'popupEnabledBy' : 'popupAllowedBy', toUnicodeHostname(entry))
    : '';

  setSwitch(globalToggle, settings.enabled);
  reloadBanner.hidden = !changed || host === null;
  renderYoutubeHint();
  renderNetworkWarning();
  renderListsAge();
}

function renderNetworkWarning(): void {
  const count = failedRulesets.filter((id) => settings.rulesets[id]).length;
  networkWarning.hidden = count === 0 || !tab?.host || !isSiteProtected(settings, tab.host);
  if (networkWarning.hidden) return;
  networkWarningText.textContent = t(
    count === 1 ? 'popupNetworkWarningOne' : 'popupNetworkWarningMany',
    formatNumber(count),
  );
}

/**
 * Домены YouTube, чьи плееры встроены в страницу, а скрипт для них не работает. Подсказка нужна
 * только на сайте с защитой: на остальных расширение не делает ничего, и это видно по статусу.
 */
function youtubeDomainsToEnable(): string[] {
  const host = tab?.host ?? null;
  if (host === null || !isSiteProtected(settings, host)) return [];
  return uncoveredYoutubeDomains(settings, frameHosts);
}

function renderYoutubeHint(): void {
  const domains = youtubeDomainsToEnable();
  youtubeHint.hidden = domains.length === 0;
  if (domains.length === 0) return;
  const names = domains.join(', ');
  youtubeHintText.textContent = t('popupYoutubeHint', names);
  youtubeHintEnable.textContent = t('popupYoutubeEnable', names);
}

/** Строка о возрасте включённых списков; устаревшие выделяются цветом. */
function renderListsAge(): void {
  const age = filtersMeta ? listsAge(filtersMeta.lists, enabledLists(settings), Date.now()) : null;
  listsAgeEl.hidden = age === null;
  if (!age) return;
  listsAgeEl.dataset.state = age.stale ? 'stale' : 'fresh';
  listsAgeEl.textContent = t(
    age.stale ? 'popupListsStale' : 'popupListsAge',
    relativeDays(age.days),
  );
}

async function apply(request: UiRequest): Promise<void> {
  pendingChanges++;
  errorEl.hidden = true;
  try {
    settings = await call(request, () => {
      // Настройки сохранены, но service worker не применил их сразу — повторит при первом
      // пробуждении. Показываем предупреждение, а не «не удалось».
      errorEl.textContent = t('errorPending');
      errorEl.hidden = false;
    });
    changed = true;
    render();
  } catch (error) {
    // Настройки могли сохраниться, даже если применить их целиком не удалось: показываем то,
    // что действует на самом деле, а не прежнее положение переключателей.
    settings = await call({ type: 'getSettings' }).catch(() => settings);
    render();
    errorEl.textContent = t(errorCode(error));
    errorEl.hidden = false;
  } finally {
    pendingChanges--;
  }
}

/** Хосты фреймов страницы: по ним видно, есть ли на ней встроенный плеер YouTube. */
async function loadFrameHosts(): Promise<void> {
  if (!tab?.host) return;
  try {
    const frames = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: () => location.hostname,
    });
    frameHosts = frames.flatMap((frame) =>
      typeof frame.result === 'string' ? [frame.result] : [],
    );
  } catch {
    // Служебная страница или вкладка уже закрыта — подсказки не будет.
  }
  renderYoutubeHint();
}

/** Сочетание клавиш переключателя сайта — во всплывающей подсказке к нему (если назначено). */
async function showShortcut(): Promise<void> {
  const commands = await chrome.commands.getAll();
  const shortcut = commands.find((command) => command.name === TOGGLE_SITE_COMMAND)?.shortcut;
  if (shortcut) siteToggle.title = t('popupShortcut', shortcut);
}

async function showBlockedCount(meta: FiltersMeta): Promise<void> {
  const blocked = tab?.host ? await blockedOnPage(tab.id, meta) : null;
  countEl.textContent = blocked === null ? '—' : formatNumber(blocked.total);
  countEl.title = blocked === null ? t('popupBlockedUnknown') : '';
  // Разбивка по спискам: какой список сколько заблокировал.
  const titles = new Map<string, string>(meta.lists.map((list) => [list.id, list.title]));
  titles.set(DYNAMIC_RULESET_ID, t('popupBlockedEntity'));
  blockedLists.replaceChildren(
    ...(blocked?.lists ?? []).map(({ id, count }) =>
      h('li', {}, h('span', {}, titles.get(id) ?? id), h('span', {}, formatNumber(count))),
    ),
  );
  blockedDetails.hidden = !blocked || blocked.total === 0;
}

/**
 * Что расширение делает на сайте, кроме блокировки запросов: правила списков, написанные для
 * него, и окна с рекламой, закрытые у этой вкладки (журнал — в chrome.storage.session).
 */
async function showSiteDetails(): Promise<void> {
  const host = tab?.host;
  if (!tab || !host) return;
  const [info, stored] = await Promise.all([
    siteInfo(host),
    chrome.storage.session.get(CLOSED_POPUPS_KEY),
  ]);
  const closed = closedPopupsOf(normalizeClosedPopups(stored[CLOSED_POPUPS_KEY]), tab.id, host);
  /** Строка «название — число» и, если есть что назвать, строка с именами под ней. */
  const rows = (label: string, count: number, names = ''): HTMLElement[] =>
    count === 0
      ? []
      : [
          h('li', {}, h('span', {}, label), h('span', {}, formatNumber(count))),
          names !== '' && h('li', { class: 'counter__names' }, names),
        ].filter((row) => row !== false);
  siteDetailsList.replaceChildren(
    ...rows(t('popupSiteCosmetic'), info?.cosmetic ?? 0),
    ...rows(t('popupSiteScriptlets'), info?.scriptlets.length ?? 0, info?.scriptlets.join(', ')),
    ...rows(
      t('popupSiteClosed'),
      closed.reduce((sum, { count }) => sum + count, 0),
      closed
        .map(({ host: name, count }) =>
          count > 1 ? `${toUnicodeHostname(name)} ×${count}` : toUnicodeHostname(name),
        )
        .join(', '),
    ),
  );
  siteDetails.hidden = siteDetailsList.childElementCount === 0;
}

siteToggle.addEventListener('click', () => {
  const host = tab?.host;
  if (!host) return;
  const on = !isSwitchOn(siteToggle);
  if (settings.mode === 'selected') {
    void apply(on ? { type: 'enableSite', host } : { type: 'disableSite', host });
  } else {
    void apply(on ? { type: 'disallowSite', host } : { type: 'allowSite', host });
  }
});

globalToggle.addEventListener('click', () => {
  void apply({ type: 'setEnabled', enabled: !isSwitchOn(globalToggle) });
});

youtubeHintEnable.addEventListener('click', () => {
  void (async () => {
    // Записи добавляются по одной: каждая — отдельный запрос к service worker.
    for (const host of youtubeDomainsToEnable()) await apply({ type: 'enableSite', host });
  })();
});

byId('reload').addEventListener('click', () => {
  if (tab) void chrome.tabs.reload(tab.id).then(() => window.close());
});

byId('open-options').addEventListener('click', () => {
  void chrome.runtime.openOptionsPage().then(() => window.close());
});

async function showFilterStats(): Promise<void> {
  filtersMeta = await loadFiltersMeta();
  renderListsAge();
  await showBlockedCount(filtersMeta);
}

async function init(): Promise<void> {
  applyI18n();
  [tab, settings] = await Promise.all([currentTab(), call({ type: 'getSettings' })]);
  render();
  // Учитываем изменения извне. Для своих переключателей ждём ответа worker:
  // запись в storage.local опережает применение правил.
  chrome.storage.onChanged.addListener((changes, area) => {
    const change = changes[SETTINGS_KEY];
    if (area !== 'local' || !change || pendingChanges > 0) return;
    settings = normalizeSettings(change.newValue);
    render();
  });
  const status = watchFailedRulesets((ids) => {
    failedRulesets = ids;
    renderNetworkWarning();
  });
  // Разделы заполняются независимо. Готовый счётчик ещё не означает, что известны
  // хосты фреймов и сведения о сайте.
  await Promise.all([
    status,
    showShortcut(),
    loadFrameHosts(),
    showSiteDetails(),
    showFilterStats(),
  ]);
}

void init()
  .catch((error: unknown) => {
    errorEl.textContent = t(errorCode(error));
    errorEl.hidden = false;
  })
  .finally(() => document.querySelector('main')?.setAttribute('aria-busy', 'false'));
