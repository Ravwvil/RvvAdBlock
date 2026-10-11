// Страница настроек: глобальный выключатель, режим (только выбранные сайты или все, кроме белого
// списка) и список сайтов этого режима, встроенные списки, экспорт и импорт настроек,
// «О расширении».
import { parseAllowlistInput, type AllowlistInputError } from '../shared/allowlist.ts';
import type { FilterListId } from '../shared/filter-lists.ts';
import { listsAge } from '../shared/filters-age.ts';
import type { FilterListMeta, FiltersMeta } from '../shared/filters-meta.ts';
import { toUnicodeHostname } from '../shared/punycode.ts';
import { NO_ROOM_KEY, normalizeNoRoom } from '../shared/rulesets-status.ts';
import { parseSettingsFile, settingsFile, settingsFileName } from '../shared/settings-file.ts';
import {
  enabledLists,
  normalizeSettings,
  SETTINGS_KEY,
  type Settings,
} from '../shared/settings.ts';
import { findAllowlistEntry, type SiteMode } from '../shared/site-scope.ts';
import { byId, h, isSwitchOn, setSwitch } from '../ui/dom.ts';
import { applyI18n, relativeDays, t } from '../ui/i18n.ts';
import { call, errorCode, loadFiltersMeta } from '../ui/rpc.ts';

const INPUT_ERRORS: Record<AllowlistInputError, string> = {
  empty: 'allowlistErrorEmpty',
  wildcard: 'allowlistErrorWildcard',
  scheme: 'allowlistErrorScheme',
  port: 'allowlistErrorPort',
  path: 'allowlistErrorPath',
  invalid: 'allowlistErrorInvalid',
};

/**
 * Список сайтов под переключателем режима — один редактор на два списка: в режиме «selected»
 * это сайты с защитой, в режиме «all» — белый список. Здесь ключи локализации для каждого.
 */
const LIST_TEXT: Record<SiteMode, Record<string, string>> = {
  selected: {
    title: 'sitesTitle',
    help: 'sitesHelp',
    empty: 'sitesEmpty',
    removeLabel: 'sitesRemoveLabel',
    added: 'sitesAdded',
    removed: 'sitesRemoved',
    duplicate: 'sitesDuplicate',
  },
  all: {
    title: 'allowlistTitle',
    help: 'allowlistHelp',
    empty: 'allowlistEmpty',
    removeLabel: 'allowlistRemoveLabel',
    added: 'allowlistAdded',
    removed: 'allowlistRemoved',
    duplicate: 'allowlistDuplicate',
  },
};

/** Файлы лицензий из каталога licenses/ (кроме лицензий списков — они берутся из filters-meta). */
const EXTENSION_LICENSE_FILES = ['GPL-3.0.txt', 'MPL-2.0.txt'];
const ATTRIBUTION_FILE = 'ATTRIBUTION.md';

const globalToggle = byId<HTMLButtonElement>('global-toggle');
const youtubeToggle = byId<HTMLButtonElement>('youtube-toggle');
const youtubeListsToggle = byId<HTMLButtonElement>('youtube-lists-toggle');
const scriptletsToggle = byId<HTMLButtonElement>('scriptlets-toggle');
const popupsToggle = byId<HTMLButtonElement>('popups-toggle');
const modeInputs = [...document.querySelectorAll<HTMLInputElement>('input[name="mode"]')];
const protectionStatus = byId('protection-status');
const form = byId<HTMLFormElement>('allowlist-form');
const input = byId<HTMLInputElement>('allowlist-input');
const inputError = byId('allowlist-error');
const allowlistStatus = byId('allowlist-status');
const allowlistItems = byId<HTMLUListElement>('allowlist-items');
const allowlistEmpty = byId('allowlist-empty');
const listsItems = byId('lists-items');
const listsStatus = byId('lists-status');
const listsAgeEl = byId('lists-age');
const listsStaleEl = byId('lists-stale');
const backupFile = byId<HTMLInputElement>('backup-file');
const backupConfirm = byId('backup-confirm');
const backupSummary = byId('backup-summary');
const backupStatus = byId('backup-status');

let settings: Settings;
let filtersMeta: FiltersMeta = { lists: [], entityRules: { firstId: 0, blockMaxId: -1 } };
/** Списки, чьи сетевые правила Chrome не включил из-за общего лимита (пишет service worker). */
let noRoom: FilterListId[] = [];
/** Что сейчас отрисовано в белом списке — чтобы не перестраивать его без нужды и не терять фокус. */
let renderedAllowlist: string | null = null;

function showInputError(key: string | null): void {
  inputError.textContent = key ? t(key) : '';
  inputError.hidden = key === null;
  input.setAttribute('aria-invalid', String(key !== null));
}

function hostLabel(host: string): HTMLElement {
  const unicode = toUnicodeHostname(host);
  return h(
    'span',
    { class: 'allowlist__host' },
    unicode,
    unicode !== host ? h('span', { class: 'allowlist__ascii' }, host) : null,
  );
}

/** Список сайтов текущего режима и его подписи. */
const currentList = (): readonly string[] =>
  settings.mode === 'selected' ? settings.sites : settings.allowlist;
const listText = (name: string, substitution?: string): string =>
  t(LIST_TEXT[settings.mode][name] ?? name, substitution);

function renderAllowlist(): void {
  const list = currentList();
  const key = `${settings.mode}\n${list.join('\n')}`;
  if (key === renderedAllowlist) return;
  renderedAllowlist = key;
  byId('allowlist-nav').textContent = listText('title');
  byId('allowlist-title').textContent = listText('title');
  byId('allowlist-help').textContent = listText('help');
  allowlistEmpty.textContent = listText('empty');
  allowlistItems.replaceChildren(
    ...list.map((host) => {
      const remove = h(
        'button',
        {
          type: 'button',
          class: 'button',
          'aria-label': listText('removeLabel', toUnicodeHostname(host)),
          'data-host': host,
        },
        t('allowlistRemove'),
      );
      return h('li', {}, hostLabel(host), remove);
    }),
  );
  allowlistEmpty.hidden = list.length > 0;
}

function listMetaLine(list: FilterListMeta): HTMLElement {
  const parts: (string | Node)[] = [];
  if (list.version) parts.push(t('listsVersion', list.version));
  const modified = list.lastModified ?? new Date(list.downloadedAt).toLocaleString(t('langCode'));
  parts.push(t('listsModified', modified));
  parts.push(t('listsRules', list.ruleCount.toLocaleString(t('langCode'))));
  const line = h('p', { class: 'list-item__meta', id: `list-${list.id}-meta` });
  parts.forEach((part, index) => {
    if (index > 0) line.append(' · ');
    line.append(part);
  });
  line.append(
    ' · ',
    h(
      'a',
      { href: list.homepage, target: '_blank', rel: 'noopener noreferrer' },
      t('listsHomepage'),
    ),
  );
  return line;
}

function renderLists(): void {
  listsItems.replaceChildren(
    ...filtersMeta.lists.map((list) => {
      const checkbox = h('input', {
        type: 'checkbox',
        id: `list-${list.id}`,
        'data-list': list.id,
        'aria-describedby': `list-${list.id}-meta`,
        checked: settings.rulesets[list.id],
      });
      return h(
        'div',
        { class: 'list-item' },
        checkbox,
        h('label', { for: `list-${list.id}` }, list.title),
        listMetaLine(list),
        h(
          'p',
          { class: 'list-item__warning', id: `list-${list.id}-noroom`, hidden: true },
          t('listsNoRoom'),
        ),
      );
    }),
  );
}

/** Пометка у списков, которым не хватило места в общем лимите правил Chrome. */
function renderNoRoom(): void {
  for (const list of filtersMeta.lists) {
    const warning = document.getElementById(`list-${list.id}-noroom`);
    if (warning) warning.hidden = !noRoom.includes(list.id);
  }
}

/** Когда скачаны включённые списки; устаревшим — пояснение, как их обновить. */
function renderListsAge(): void {
  const age = listsAge(filtersMeta.lists, enabledLists(settings), Date.now());
  listsAgeEl.hidden = age === null;
  listsStaleEl.hidden = age?.stale !== true;
  if (!age) return;
  const date = new Date(age.downloadedAt).toLocaleDateString(t('langCode'));
  listsAgeEl.textContent = t('listsAge', [date, relativeDays(age.days)]);
}

function render(): void {
  setSwitch(globalToggle, settings.enabled);
  setSwitch(youtubeToggle, settings.youtubeAds);
  // Способ выбирать незачем, пока реклама в плеере не убирается вовсе.
  setSwitch(youtubeListsToggle, settings.youtubeFromLists, !settings.youtubeAds);
  setSwitch(scriptletsToggle, settings.scriptlets);
  setSwitch(popupsToggle, settings.popups);
  for (const radio of modeInputs) radio.checked = radio.value === settings.mode;
  renderAllowlist();
  // Чекбоксы списков обновляем на месте, чтобы не терять фокус.
  for (const list of filtersMeta.lists) {
    const checkbox = document.getElementById(`list-${list.id}`) as HTMLInputElement | null;
    if (checkbox) checkbox.checked = settings.rulesets[list.id];
  }
  renderListsAge();
}

function renderAbout(): void {
  byId('about-version').textContent = t('aboutVersion', chrome.runtime.getManifest().version);
  byId('about-lists').replaceChildren(
    ...filtersMeta.lists.map((list) =>
      h(
        'tr',
        {},
        h(
          'td',
          {},
          h('a', { href: list.homepage, target: '_blank', rel: 'noopener noreferrer' }, list.title),
        ),
        h('td', {}, list.authors),
        h('td', {}, list.license),
      ),
    ),
  );

  const files = [
    ...new Set([...EXTENSION_LICENSE_FILES, ...filtersMeta.lists.flatMap((l) => l.licenseFiles)]),
  ];
  const entries: [title: string, file: string][] = [
    ...files.map((file): [string, string] => [file.replace(/\.txt$/, ''), file]),
    [t('aboutAttribution'), ATTRIBUTION_FILE],
  ];
  byId('license-texts').replaceChildren(
    ...entries.map(([title, file]) => {
      const pre = h('pre', { tabindex: '0' });
      const details = h('details', {}, h('summary', {}, title), pre);
      // Текст подгружается при первом раскрытии: он лежит в пакете расширения, не в сети.
      details.addEventListener('toggle', () => {
        if (!details.open || pre.textContent) return;
        void fetch(chrome.runtime.getURL(`licenses/${file}`))
          .then((response) => response.text())
          .then((text) => {
            pre.textContent = text;
          });
      });
      return details;
    }),
  );
}

/** Сообщение в области статуса: успех — зелёным, ошибка — красным. */
function showStatus(status: HTMLElement, text: string, kind: 'ok' | 'error' = 'ok'): void {
  status.dataset.kind = kind;
  status.textContent = text;
}

async function apply(request: Parameters<typeof call>[0], status: HTMLElement): Promise<boolean> {
  try {
    settings = await call(request);
    render();
    return true;
  } catch (error) {
    showStatus(status, t(errorCode(error)), 'error');
    render();
    return false;
  }
}

globalToggle.addEventListener('click', () => {
  protectionStatus.textContent = '';
  void apply({ type: 'setEnabled', enabled: !isSwitchOn(globalToggle) }, protectionStatus);
});

youtubeToggle.addEventListener('click', () => {
  protectionStatus.textContent = '';
  void apply({ type: 'setYoutubeAds', enabled: !isSwitchOn(youtubeToggle) }, protectionStatus);
});

youtubeListsToggle.addEventListener('click', () => {
  protectionStatus.textContent = '';
  void apply(
    { type: 'setYoutubeFromLists', enabled: !isSwitchOn(youtubeListsToggle) },
    protectionStatus,
  );
});

scriptletsToggle.addEventListener('click', () => {
  protectionStatus.textContent = '';
  void apply({ type: 'setScriptlets', enabled: !isSwitchOn(scriptletsToggle) }, protectionStatus);
});

popupsToggle.addEventListener('click', () => {
  protectionStatus.textContent = '';
  void apply({ type: 'setPopups', enabled: !isSwitchOn(popupsToggle) }, protectionStatus);
});

for (const radio of modeInputs) {
  radio.addEventListener('change', () => {
    if (!radio.checked) return;
    protectionStatus.textContent = '';
    allowlistStatus.textContent = '';
    void apply(
      { type: 'setMode', mode: radio.value === 'all' ? 'all' : 'selected' },
      protectionStatus,
    );
  });
}

input.addEventListener('input', () => showInputError(null));

form.addEventListener('submit', (event) => {
  event.preventDefault();
  allowlistStatus.textContent = '';
  const parsed = parseAllowlistInput(input.value);
  if (!parsed.ok) {
    showInputError(INPUT_ERRORS[parsed.error]);
    input.focus();
    return;
  }
  showInputError(null);
  const label = toUnicodeHostname(parsed.host);
  if (findAllowlistEntry(parsed.host, currentList()) === parsed.host) {
    showStatus(allowlistStatus, listText('duplicate', label));
    return;
  }
  const add = settings.mode === 'selected' ? 'enableSite' : 'allowSite';
  void apply({ type: add, host: parsed.host }, allowlistStatus).then((ok) => {
    if (!ok) return;
    showStatus(allowlistStatus, listText('added', label));
    input.value = '';
    input.focus();
  });
});

allowlistItems.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-host]');
  const host = button?.dataset.host;
  if (!host) return;
  // Куда вернуть фокус после удаления: на следующую запись, иначе — на поле ввода.
  const index = currentList().indexOf(host);
  const remove = settings.mode === 'selected' ? 'removeSiteEntry' : 'removeAllowlistEntry';
  void apply({ type: remove, host }, allowlistStatus).then((ok) => {
    if (!ok) return;
    showStatus(allowlistStatus, listText('removed', toUnicodeHostname(host)));
    const buttons = allowlistItems.querySelectorAll<HTMLButtonElement>('button[data-host]');
    (buttons[Math.min(index, buttons.length - 1)] ?? input).focus();
  });
});

listsItems.addEventListener('change', (event) => {
  const checkbox = event.target as HTMLInputElement;
  const id = filtersMeta.lists.find((l) => l.id === checkbox.dataset.list)?.id;
  if (!id) return;
  listsStatus.textContent = '';
  void apply({ type: 'setRulesetEnabled', id, enabled: checkbox.checked }, listsStatus).then(
    (ok) => {
      if (ok) showStatus(listsStatus, t('listsSaved'));
    },
  );
});

// --- Экспорт и импорт настроек ---

/** Настройки из выбранного файла: ждут подтверждения. */
let pendingImport: Settings | null = null;

function closeImport(): void {
  pendingImport = null;
  backupConfirm.hidden = true;
  // Иначе повторный выбор того же файла не вызовет события change.
  backupFile.value = '';
}

byId('backup-export').addEventListener('click', () => {
  closeImport();
  const now = new Date();
  const text = `${JSON.stringify(settingsFile(settings, now), null, 2)}\n`;
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  h('a', { href: url, download: settingsFileName(now) }).click();
  // Браузер начинает загрузку сразу по нажатию; адрес больше не нужен.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showStatus(backupStatus, t('backupExported'));
});

byId('backup-import').addEventListener('click', () => {
  backupStatus.textContent = '';
  backupFile.click();
});

backupFile.addEventListener('change', () => {
  const file = backupFile.files?.[0];
  if (!file) return;
  closeImport();
  void file.text().then(
    (text) => {
      const parsed = parseSettingsFile(text);
      if (!parsed.ok) {
        showStatus(backupStatus, t(parsed.error), 'error');
        return;
      }
      pendingImport = parsed.settings;
      const number = (value: number): string => value.toLocaleString(t('langCode'));
      const summary = t('backupSummary', [
        t(parsed.settings.mode === 'all' ? 'optionsModeAll' : 'optionsModeSelected'),
        number(parsed.settings.sites.length),
        number(parsed.settings.allowlist.length),
        number(enabledLists(parsed.settings).length),
      ]);
      const skipped = parsed.skipped > 0 ? ` ${t('backupSkipped', number(parsed.skipped))}` : '';
      backupSummary.textContent = summary + skipped;
      backupConfirm.hidden = false;
      byId('backup-apply').focus();
    },
    () => showStatus(backupStatus, t('importNotJson'), 'error'),
  );
});

byId('backup-cancel').addEventListener('click', closeImport);

byId('backup-apply').addEventListener('click', () => {
  const imported = pendingImport;
  if (!imported) return;
  closeImport();
  void apply({ type: 'importSettings', settings: imported }, backupStatus).then((ok) => {
    if (ok) showStatus(backupStatus, t('backupImported'));
  });
});

// Изменения из popup (или другой вкладки настроек) сразу отражаются здесь.
chrome.storage.onChanged.addListener((changes, area) => {
  const status = changes[NO_ROOM_KEY];
  if (area === 'local' && status) {
    noRoom = normalizeNoRoom(status.newValue);
    renderNoRoom();
  }
  const change = changes[SETTINGS_KEY];
  if (area !== 'local' || !change || settings === undefined) return;
  settings = normalizeSettings(change.newValue);
  render();
});

async function init(): Promise<void> {
  applyI18n();
  const [loaded, meta, stored] = await Promise.all([
    call({ type: 'getSettings' }),
    loadFiltersMeta(),
    chrome.storage.local.get(NO_ROOM_KEY),
  ]);
  [settings, filtersMeta, noRoom] = [loaded, meta, normalizeNoRoom(stored[NO_ROOM_KEY])];
  renderLists();
  render();
  renderNoRoom();
  renderAbout();
}

init().catch((error: unknown) => {
  showStatus(allowlistStatus, t(errorCode(error)), 'error');
});
