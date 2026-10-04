import { beforeEach, describe, expect, it } from 'vitest';
import { installChromeMock } from '../helpers/chrome-mock.ts';

type Sender = chrome.runtime.MessageSender;
let documentHosts: (
  sender: Sender,
  reportedTop?: string | null,
) => { own: string | null; top: string | null };

const sender = (patch: Partial<Sender>): Sender => ({
  id: 'test-extension-id',
  documentId: 'doc-1',
  ...patch,
});
const tab = (url: string): chrome.tabs.Tab => ({ id: 7, url }) as chrome.tabs.Tab;

beforeEach(async () => {
  await installChromeMock();
  ({ documentHosts } = await import('../../../src/background/sender.ts'));
});

describe('documentHosts', () => {
  it('главный фрейм вкладки — сам себе страница', () => {
    expect(
      documentHosts(sender({ frameId: 0, url: 'https://www.site.com/a', tab: tab('https://x/') })),
    ).toEqual({ own: 'www.site.com', top: 'www.site.com' });
  });

  it('фрейм: страница — адрес вкладки, сообщённое content script значение не используется', () => {
    const frame = sender({ frameId: 4, url: 'https://ads.net/f', tab: tab('https://site.com/') });
    expect(documentHosts(frame)).toEqual({ own: 'ads.net', top: 'site.com' });
    expect(documentHosts(frame, 'evil.example')).toEqual({ own: 'ads.net', top: 'site.com' });
  });

  it('about:blank во фрейме: хост берётся из origin документа', () => {
    expect(
      documentHosts(
        sender({
          frameId: 2,
          url: 'about:blank',
          origin: 'https://site.com',
          tab: tab('https://site.com/'),
        }),
      ),
    ).toEqual({ own: 'site.com', top: 'site.com' });
  });

  describe('страница, которую Chrome загружает заранее (пререндер)', () => {
    // frameId главного фрейма не нулевой, а во вкладке пока показана прежняя страница.
    const prerender = (url: string): Sender =>
      sender({
        frameId: 12,
        url,
        documentLifecycle: 'prerender',
        tab: tab('https://old-page.example/'),
      });

    it('главный фрейм (поля top нет): страница — он сам, а не адрес вкладки', () => {
      expect(documentHosts(prerender('https://new.site.com/'))).toEqual({
        own: 'new.site.com',
        top: 'new.site.com',
      });
    });

    it('фрейм внутри неё: страница — та, что сообщил content script', () => {
      expect(documentHosts(prerender('https://ads.net/f'), 'New.Site.com')).toEqual({
        own: 'ads.net',
        top: 'new.site.com',
      });
    });

    it('страница не http(s) или мусор в поле — сайта нет', () => {
      expect(documentHosts(prerender('https://ads.net/f'), null).top).toBeNull();
      expect(documentHosts(prerender('https://ads.net/f'), 'not a host').top).toBeNull();
      expect(documentHosts(prerender('https://ads.net/f'), 'a.com/path').top).toBeNull();
    });
  });
});
