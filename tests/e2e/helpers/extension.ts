// Фикстуры Playwright: браузер с загруженным распакованным расширением и локальный сервер.
import { test as base, chromium, expect, type BrowserContext, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { UiRequest, UiResponse } from '../../../src/shared/messages.ts';
import { RECONCILE_PENDING_KEY, SETTINGS_KEY } from '../../../src/shared/settings.ts';
import { startServer, type TestServer } from './server.ts';

const ROOT = join(import.meta.dirname, '..', '..', '..');
export const DIST_E2E = join(ROOT, 'dist-e2e');
export const DIST_PROD = join(ROOT, 'build', 'e2e-prod');

/**
 * Профиль браузера — в коротком временном каталоге, а не в test-results/: в Windows длинный путь
 * (глубокий каталог проекта + имя теста) превышает 260 символов, и LevelDB хранилища не открывается.
 */
export function tempProfileDir(): string {
  return mkdtempSync(join(tmpdir(), 'rvv-e2e-'));
}

export function removeProfileDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

export interface ExtensionHandle {
  readonly context: BrowserContext;
  readonly extensionId: string;
  /** Адрес popup для вкладки tabId (в автотесте popup открывается обычной страницей). */
  popupUrl(tabId: number): string;
  /** Адрес страницы настроек. */
  optionsUrl(): string;
  /** Динамические правила DNR и включённые rulesets — как их видит Chrome. */
  dynamicRules(): Promise<chrome.declarativeNetRequest.Rule[]>;
  enabledRulesets(): Promise<string[]>;
  /** Страница расширения для вызовов chrome.* и RPC (открывается лениво). */
  extensionPage(): Promise<Page>;
  rpc(request: UiRequest): Promise<UiResponse>;
  /** Выполнить функцию в контексте страницы расширения (доступ к chrome.*). */
  evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R>;
  /** id вкладки, в которой открыта страница page. */
  tabIdOf(page: Page): Promise<number>;
  /** Остановить service worker расширения (как это делает Chrome при простое). */
  stopServiceWorker(): Promise<void>;
  /** Есть ли сейчас запущенный service worker расширения. */
  serviceWorkerRunning(): Promise<boolean>;
}

export interface LaunchOptions {
  /**
   * По умолчанию включаем «all». «preserve» оставляет исходные настройки профиля
   * без записи и принудительной сверки (первый запуск или перезапуск браузера).
   */
  readonly mode?: 'all' | 'preserve';
  /**
   * Включить кэш переходов «назад/вперёд»: Playwright по умолчанию запускает Chromium с
   * --disable-back-forward-cache.
   */
  readonly backForwardCache?: boolean;
}

export async function launchExtension(
  extensionPath: string,
  userDataDir: string,
  options: LaunchOptions = {},
): Promise<ExtensionHandle> {
  const executablePath = process.env.RVV_TEST_CHROME;
  if (executablePath !== undefined && !isAbsolute(executablePath)) {
    throw new Error('В RVV_TEST_CHROME нужен абсолютный путь к Chrome for Testing');
  }
  const context = await chromium.launchPersistentContext(userDataDir, {
    // У Chrome 128 старый headless не поддерживает расширения. Указываем новый режим явно.
    ...(executablePath
      ? { executablePath, chromiumSandbox: true, headless: false }
      : { channel: 'chromium', headless: true }),
    ...(options.backForwardCache ? { ignoreDefaultArgs: ['--disable-back-forward-cache'] } : {}),
    args: [
      ...(executablePath ? ['--headless=new', '--disable-background-networking'] : []),
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
      // Все хосты — на локальный сервер, без системного прокси: тесты не ходят в интернет.
      '--host-resolver-rules=MAP * 127.0.0.1',
      '--no-proxy-server',
    ],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const extensionId = new URL(worker.url()).host;
  let extPage: Page | null = null;

  const handle: ExtensionHandle = {
    context,
    extensionId,
    popupUrl: (tabId) => `chrome-extension://${extensionId}/popup/popup.html?tabId=${tabId}`,
    optionsUrl: () => `chrome-extension://${extensionId}/options/options.html`,
    dynamicRules: () =>
      handle.evaluate(() => chrome.declarativeNetRequest.getDynamicRules(), undefined),
    enabledRulesets: () =>
      handle.evaluate(() => chrome.declarativeNetRequest.getEnabledRulesets(), undefined),
    async extensionPage() {
      if (!extPage || extPage.isClosed()) {
        extPage = await context.newPage();
        await extPage.goto(handle.optionsUrl());
      }
      return extPage;
    },
    async evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R> {
      const page = await handle.extensionPage();
      // Аргумент сериализуется Playwright как есть; приведение только для перегрузок evaluate.
      return page.evaluate(fn as (arg: unknown) => R | Promise<R>, arg as unknown);
    },
    rpc(request) {
      return handle.evaluate((r) => chrome.runtime.sendMessage<UiRequest, UiResponse>(r), request);
    },
    async tabIdOf(page) {
      const url = page.url();
      const id = await handle.evaluate(
        async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id,
        url,
      );
      if (id === undefined) throw new Error(`Не найдена вкладка ${url}`);
      return id;
    },
    async serviceWorkerRunning() {
      const cdp = await context.newCDPSession(await handle.extensionPage());
      const { targetInfos } = await cdp.send('Target.getTargets');
      await cdp.detach();
      return targetInfos.some(
        (t) =>
          t.type === 'service_worker' && t.url.startsWith(`chrome-extension://${extensionId}/`),
      );
    },
    async stopServiceWorker() {
      const close = async (): Promise<void> => {
        const cdp = await context.newCDPSession(await handle.extensionPage());
        const { targetInfos } = await cdp.send('Target.getTargets');
        for (const target of targetInfos) {
          if (
            target.type === 'service_worker' &&
            target.url.startsWith(`chrome-extension://${extensionId}/`)
          ) {
            await cdp.send('Target.closeTarget', { targetId: target.targetId });
          }
        }
        await cdp.detach();
      };
      await close();
      // Только что загруженная страница ещё может прислать обзор (class и id, отправка с паузой)
      // и разбудить service worker снова — тогда он останавливается ещё раз.
      await expect
        .poll(async () => {
          await new Promise((resolve) => setTimeout(resolve, 300));
          if (!(await handle.serviceWorkerRunning())) return false;
          await close();
          return true;
        })
        .toBe(false);
    },
  };

  try {
    // Запись настроек предшествует применению DNR. RPC в той же очереди дождётся
    // уже начатой сверки. При её сбое метка останется даже после getSettings.
    await expect
      .poll(() => handle.evaluate((key) => chrome.storage.local.get(key), SETTINGS_KEY))
      .toHaveProperty(SETTINGS_KEY);
    const response = await handle.rpc(
      options.mode === 'preserve' ? { type: 'getSettings' } : { type: 'setMode', mode: 'all' },
    );
    expect(response).toMatchObject({ ok: true });
    expect(response).not.toHaveProperty('pending');
    expect(
      await handle.evaluate((key) => chrome.storage.session.get(key), RECONCILE_PENDING_KEY),
    ).toEqual({});
  } catch (error) {
    await context.close();
    throw error;
  }
  return handle;
}

/** Расширение на время одного теста, в своём профиле. */
async function withExtension(
  server: TestServer,
  options: LaunchOptions,
  use: (extension: ExtensionHandle) => Promise<void>,
): Promise<void> {
  server.reset();
  const profile = tempProfileDir();
  try {
    const extension = await launchExtension(DIST_E2E, profile, options);
    try {
      await use(extension);
    } finally {
      await extension.context.close();
    }
  } finally {
    removeProfileDir(profile);
  }
}

export const test = base.extend<
  {
    /** Параметры запуска: test.use({ launch: { backForwardCache: true } }). */
    launch: LaunchOptions;
    /** Расширение в режиме «везде, кроме белого списка»: защита работает на любом сайте. */
    extension: ExtensionHandle;
    /** Расширение как сразу после установки: режим «только на выбранных сайтах». */
    fresh: ExtensionHandle;
  },
  { server: TestServer }
>({
  server: [
    // eslint-disable-next-line no-empty-pattern -- Playwright требует деструктуризацию фикстур
    async ({}, use) => {
      const server = await startServer();
      await use(server);
      await server.close();
    },
    { scope: 'worker' },
  ],
  launch: [{}, { option: true }],
  extension: ({ server, launch }, use) => withExtension(server, launch, use),
  fresh: ({ server, launch }, use) => withExtension(server, { ...launch, mode: 'preserve' }, use),
});

export { expect };

/** Значение CSS display элемента на странице или во фрейме. */
export function displayOf(
  target: Page | ReturnType<Page['frame']>,
  selector: string,
): Promise<string> {
  if (!target) throw new Error('Фрейм не найден');
  return target.$eval(selector, (el) => getComputedStyle(el).display);
}

/** Страница test-сервера на заданном хосте. */
export async function openTestPage(
  context: BrowserContext,
  server: TestServer,
  host = 'site.localhost',
): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${server.origin(host)}/page.html`);
  return page;
}
