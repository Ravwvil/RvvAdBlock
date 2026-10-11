// Кто прислал сообщение: страница расширения или content script, какому документу и какой
// странице он принадлежит — одно место для косметики, скриптлетов и правил для entity-доменов.
import { httpHostOf, toAsciiHostname } from '../shared/domain.ts';

/** Изменяющие запросы принимаются только со страниц самого расширения (не от content scripts). */
export function isExtensionPage(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id !== chrome.runtime.id || !sender.url) return false;
  try {
    return new URL(sender.url).origin === new URL(chrome.runtime.getURL('/')).origin;
  } catch {
    return false;
  }
}

export interface DocumentHosts {
  /** Хост документа-отправителя; у about:blank и подобных фреймов — хост его origin. */
  readonly own: string | null;
  /** Хост страницы, в которой находится документ (сайт вкладки); null — не http(s). */
  readonly top: string | null;
}

/**
 * Обычно страница вкладки — это sender.tab.url, а её главный фрейм имеет frameId 0. У страницы,
 * которую Chrome загружает заранее (пререндер по адресу из адресной строки или по speculation
 * rules), всё иначе: frameId главного фрейма не нулевой, а sender.tab — вкладка, в которой пока
 * показана другая страница. Главный фрейм такой страницы — сам себе страница. Для её фреймов
 * сайт страницы сообщает content script (reportedTop; главный фрейм поля не присылает): он знает
 * его по location.ancestorOrigins. Сообщение может прислать только content script расширения, а
 * значение решает лишь, будет ли обработан его же документ и запомнен его же хост.
 *
 * Хост страницы, загруженной заранее, запоминается наравне с обычным визитом, даже если Chrome
 * её так и не показал: заранее он загружает только то, куда пользователь ходит часто.
 */
export function documentHosts(
  sender: chrome.runtime.MessageSender,
  reportedTop?: string | null,
): DocumentHosts {
  const own = httpHostOf(sender.url) ?? httpHostOf(sender.origin);
  if (sender.frameId === 0) return { own, top: own };
  if (sender.documentLifecycle === 'prerender') {
    if (reportedTop === undefined) return { own, top: own };
    const top = reportedTop ? toAsciiHostname(reportedTop, { allowSingleLabel: true }) : null;
    return { own, top };
  }
  return { own, top: httpHostOf(sender.tab?.url) };
}

/** Документ во вкладке, из которого content script прислал сообщение. */
export interface SenderDocument {
  /** Куда вставлять CSS и скрипты: именно этот документ, а не тот, что придёт ему на смену. */
  readonly target: { readonly tabId: number; readonly documentIds: [string] };
  readonly own: string;
  readonly top: string | null;
  /** Вкладка окна инкогнито: её хосты не запоминаются. */
  readonly incognito: boolean;
}

/** null — сообщение пришло не из документа http(s) во вкладке: обрабатывать нечего. */
export function senderDocument(
  sender: chrome.runtime.MessageSender,
  reportedTop?: string | null,
): SenderDocument | null {
  const tabId = sender.tab?.id;
  const documentId = sender.documentId;
  if (tabId === undefined || tabId < 0 || !documentId) return null;
  const { own, top } = documentHosts(sender, reportedTop);
  if (!own) return null;
  return {
    target: { tabId, documentIds: [documentId] },
    own,
    top,
    incognito: sender.tab?.incognito === true,
  };
}
