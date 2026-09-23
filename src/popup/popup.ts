// Popup: текущий сайт, статус защиты, переключатели, число заблокированного на странице.
import { findAllowlistEntry } from '../shared/allowlist.ts';
import type { UiRequest } from '../shared/messages.ts';
import { toUnicodeHostname } from '../shared/punycode.ts';
import { canonicalAllowlistHost, type Settings } from '../shared/settings.ts';
import { blockedOnPage } from '../ui/blocked-count.ts';
import { byId, isSwitchOn, setSwitch } from '../ui/dom.ts';
import { applyI18n, t } from '../ui/i18n.ts';
import { call, errorCode, loadFiltersMeta } from '../ui/rpc.ts';

interface TabInfo {
  readonly id: number;
  /** null — служебная страница (chrome://, магазин расширений и т. п.). */
  readonly host: string | null;
}

const hostEl = byId('site-host');
const statusEl = byId('site-status');
const statusTextEl = byId('site-status-text');
const countEl = byId('blocked-count');
const siteToggle = byId<HTMLButtonElement>('site-toggle');
const globalToggle = byId<HTMLButtonElement>('global-toggle');
const allowedByEl = byId('allowed-by');
const reloadBanner = byId('reload-banner');
const errorEl = byId('error');

let settings: Settings;
let tab: TabInfo | null = null;
let changed = false;

function hostOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'http:' || protocol === 'https:' ? hostname : null;
  } catch {
    return null;
  }
}

/** Вкладка, для которой открыт popup. `?tabId=` — для автотестов, где popup открыт как страница. */
async function currentTab(): Promise<TabInfo | null> {
  const param = new URLSearchParams(location.search).get('tabId');
  const tabInfo =
    param !== null && /^\d+$/.test(param)
      ? await chrome.tabs.get(Number(param))
      : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (tabInfo?.id === undefined) return null;
  return { id: tabInfo.id, host: hostOf(tabInfo.url) };
}

function render(): void {
  const host = tab?.host ?? null;
  const entry = host ? findAllowlistEntry(host, settings.allowlist) : null;

  hostEl.textContent = host ? toUnicodeHostname(host) : t('popupUnsupported');
  hostEl.title = host ?? '';
  statusEl.hidden = host === null;
  if (!settings.enabled) {
    statusEl.dataset.state = 'off';
    statusTextEl.textContent = t('popupStatusGlobalOff');
  } else if (entry) {
    statusEl.dataset.state = 'off';
    statusTextEl.textContent = t('popupStatusSiteOff');
  } else {
    statusEl.dataset.state = 'on';
    statusTextEl.textContent = t('popupStatusOn');
  }

  setSwitch(siteToggle, host !== null && entry === null, host === null);
  // Подсказка, если сайт покрыт записью родительского домена: выключатель снимет именно её.
  const coveredByParent = host !== null && entry !== null && entry !== canonicalAllowlistHost(host);
  allowedByEl.hidden = !coveredByParent;
  allowedByEl.textContent = coveredByParent ? t('popupAllowedBy', toUnicodeHostname(entry)) : '';

  setSwitch(globalToggle, settings.enabled);
  reloadBanner.hidden = !changed || host === null;
}

async function apply(request: UiRequest): Promise<void> {
  errorEl.hidden = true;
  try {
    settings = await call(request);
    changed = true;
    render();
  } catch (error) {
    errorEl.textContent = t(errorCode(error));
    errorEl.hidden = false;
  }
}

async function showBlockedCount(): Promise<void> {
  const count = tab?.host ? await blockedOnPage(tab.id, await loadFiltersMeta()) : null;
  countEl.textContent = count === null ? '—' : count.toLocaleString(t('langCode'));
  countEl.title = count === null ? t('popupBlockedUnknown') : '';
}

siteToggle.addEventListener('click', () => {
  const host = tab?.host;
  if (!host) return;
  void apply(isSwitchOn(siteToggle) ? { type: 'allowSite', host } : { type: 'disallowSite', host });
});

globalToggle.addEventListener('click', () => {
  void apply({ type: 'setEnabled', enabled: !isSwitchOn(globalToggle) });
});

byId('reload').addEventListener('click', () => {
  if (tab) void chrome.tabs.reload(tab.id).then(() => window.close());
});

byId('open-options').addEventListener('click', () => {
  void chrome.runtime.openOptionsPage().then(() => window.close());
});

async function init(): Promise<void> {
  applyI18n();
  [tab, settings] = await Promise.all([currentTab(), call({ type: 'getSettings' })]);
  render();
  await showBlockedCount();
}

init().catch((error: unknown) => {
  errorEl.textContent = t(errorCode(error));
  errorEl.hidden = false;
});
