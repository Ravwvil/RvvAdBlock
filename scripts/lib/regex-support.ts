// Проверка regex-правил в настоящем Chromium через chrome.declarativeNetRequest.isRegexSupported.
// Статически предсказать лимит памяти RE2 (2 КБ после компиляции) нельзя, поэтому
// `npm run filters:update` проверяет каждый regex и сохраняет результат в regex-support.json.
// Сборка читает этот файл и не включает непроверенные или неподдерживаемые regex.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserType } from '@playwright/test';

export const REGEX_SUPPORT_FILE = 'regex-support.json';

export interface RegexCheck {
  readonly regex: string;
  readonly caseSensitive: boolean;
}

export interface RegexVerdict {
  readonly supported: boolean;
  /** Причина от Chrome: syntaxError, memoryLimitExceeded. */
  readonly reason?: string;
}

export interface RegexSupportFile {
  readonly checkedAt: string;
  readonly browser: string;
  readonly results: Record<string, RegexVerdict>;
}

export const regexKey = ({ regex, caseSensitive }: RegexCheck): string =>
  `${caseSensitive ? 'cs' : 'ci'}:${regex}`;

export function readRegexSupport(dir: string): RegexSupportFile | null {
  const path = join(dir, REGEX_SUPPORT_FILE);
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as RegexSupportFile) : null;
}

export function writeRegexSupport(dir: string, data: RegexSupportFile): void {
  const sorted = Object.fromEntries(
    Object.entries(data.results).sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  writeFileSync(
    join(dir, REGEX_SUPPORT_FILE),
    JSON.stringify({ ...data, results: sorted }, null, 2) + '\n',
  );
}

/**
 * Запускает Chromium из Playwright с временным расширением (только разрешение declarativeNetRequest)
 * и проверяет список regex. Если браузер недоступен — возвращает null.
 */
export async function verifyRegexesInChromium(
  checks: readonly RegexCheck[],
): Promise<{ browser: string; results: Record<string, RegexVerdict> } | null> {
  let chromium: BrowserType;
  try {
    ({ chromium } = await import('@playwright/test'));
  } catch {
    return null;
  }
  const workDir = mkdtempSync(join(tmpdir(), 'rvv-regex-'));
  const extDir = join(workDir, 'ext');
  try {
    mkdirSync(extDir);
    writeFileSync(
      join(extDir, 'manifest.json'),
      JSON.stringify({
        manifest_version: 3,
        name: 'regex-probe',
        version: '1',
        permissions: ['declarativeNetRequest'],
        background: { service_worker: 'sw.js' },
      }),
    );
    writeFileSync(join(extDir, 'sw.js'), '');
    const context = await chromium.launchPersistentContext(join(workDir, 'profile'), {
      channel: 'chromium',
      headless: true,
      args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
    });
    try {
      const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
      const verdicts = await worker.evaluate(
        async (items) =>
          Promise.all(
            items.map(async ({ regex, caseSensitive }) => {
              const r = await chrome.declarativeNetRequest.isRegexSupported({
                regex,
                isCaseSensitive: caseSensitive,
              });
              return r.reason
                ? { supported: r.isSupported, reason: r.reason }
                : { supported: r.isSupported };
            }),
          ),
        checks.map((c) => ({ regex: c.regex, caseSensitive: c.caseSensitive })),
      );
      const results: Record<string, RegexVerdict> = {};
      checks.forEach((check, i) => {
        const verdict = verdicts[i];
        if (verdict) results[regexKey(check)] = verdict;
      });
      const userAgent = await worker.evaluate(() => navigator.userAgent);
      const version = /Chrome\/([\d.]+)/.exec(userAgent)?.[1] ?? 'unknown';
      return { browser: `Chromium ${version}`, results };
    } finally {
      await context.close();
    }
  } catch (error) {
    console.warn(`Не удалось проверить regex в Chromium: ${String(error)}`);
    return null;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
