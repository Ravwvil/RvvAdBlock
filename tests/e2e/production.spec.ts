// Проверки отдельной продакшен-сборки с настоящими списками фильтров.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DnrRule } from '../../src/converter/dnr-types.ts';
import type { ScriptletTable } from '../../src/scriptlets/runner.ts';
import type { CosmeticMeta, Shard } from '../../src/shared/cosmetic-format.ts';
import {
  COSMETIC_SIMPLE_PATH,
  cosmeticHash,
  genericFilesFor,
  HIDE_DECLARATION,
  isSimpleSelector,
  matchSimple,
  mayHaveDomain,
  prepareSimpleIndex,
  type GenericSimpleFile,
} from '../../src/shared/cosmetic-format.ts';
import {
  ENTITY_RULE_ID_BASE,
  ENTITY_RULES_PATH,
  type EntityRulesFile,
} from '../../src/shared/entity-rules.ts';
import type { ProceduralSelector } from '../../src/shared/procedural.ts';
import {
  hostEntities,
  prepareSuffixList,
  PSL_PATH,
  registrableDomain,
  type SuffixListFile,
} from '../../src/shared/psl.ts';
import { FILTER_LISTS } from '../../src/shared/filter-lists.ts';
import type { FiltersMeta } from '../../src/shared/filters-meta.ts';
import { NO_ROOM_KEY } from '../../src/shared/rulesets-status.ts';
import {
  MAX_SUFFIX_LABELS,
  SCRIPTLET_SCRIPT_PREFIX,
  suffixHelperFile,
  type ScriptletsMeta,
} from '../../src/shared/scriptlets.ts';
import { YOUTUBE_SCRIPT_ID } from '../../src/shared/youtube.ts';
import {
  DIST_PROD,
  expect,
  launchExtension,
  removeProfileDir,
  tempProfileDir,
  test,
  type ExtensionHandle,
} from './helpers/extension.ts';

interface ExtensionInfo {
  installWarnings: unknown[];
  manifestErrors: unknown[];
  runtimeErrors: unknown[];
}
type DeveloperPrivate = { getExtensionInfo(id: string): Promise<ExtensionInfo> };

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;

/** Шаблоны динамических правил для entity-доменов («site.*» в $domain=). */
const entityTemplates = (): EntityRulesFile['templates'] =>
  readJson<EntityRulesFile>(join(DIST_PROD, ENTITY_RULES_PATH)).templates;

let ext: ExtensionHandle | undefined;
let profile: string;

test.describe('продакшен-сборка', () => {
  test.beforeAll(async () => {
    profile = tempProfileDir();
    ext = await launchExtension(DIST_PROD, profile);
  });
  test.afterAll(async () => {
    await ext?.context.close();
    removeProfileDir(profile);
  });

  const extension = (): ExtensionHandle => {
    if (!ext) throw new Error('Расширение не запущено (ошибка в beforeAll)');
    return ext;
  };

  test('загружается без ошибок и предупреждений, списки по умолчанию включены', async () => {
    const page = await extension().context.newPage();
    await page.goto('chrome://extensions');
    const info = await page.evaluate(
      (id) =>
        (
          chrome as unknown as { developerPrivate: DeveloperPrivate }
        ).developerPrivate.getExtensionInfo(id),
      extension().extensionId,
    );
    expect(info.installWarnings).toEqual([]);
    expect(info.manifestErrors).toEqual([]);
    expect(info.runtimeErrors).toEqual([]);

    const manifest = readJson<{ permissions: string[]; host_permissions: string[] }>(
      join(DIST_PROD, 'manifest.json'),
    );
    expect(manifest.permissions.sort()).toEqual(
      ['activeTab', 'declarativeNetRequest', 'scripting', 'storage'].sort(),
    );
    expect(manifest.host_permissions).toEqual(['http://*/*', 'https://*/*']);
    // В манифесте включены списки в пределах гарантированных 30 000 правил, остальные включает
    // service worker из общего лимита Chrome (в чистом профиле место в нём есть).
    const dnr = readJson<{
      declarative_net_request: { rule_resources: { id: string; enabled: boolean }[] };
    }>(join(DIST_PROD, 'manifest.json')).declarative_net_request.rule_resources;
    const filtersMeta = readJson<FiltersMeta>(join(DIST_PROD, 'filters-meta.json'));
    const inManifest = dnr.filter((r) => r.enabled).map((r) => r.id);
    const manifestRules = filtersMeta.lists
      .filter((l) => inManifest.includes(l.id))
      .reduce((sum, l) => sum + l.ruleCount, 0);
    expect(manifestRules).toBeLessThanOrEqual(30_000);
    expect(inManifest.length).toBeLessThan(dnr.length);
    await expect
      .poll(async () => (await extension().enabledRulesets()).sort(), { timeout: 30_000 })
      .toEqual(
        FILTER_LISTS.filter((l) => l.enabledByDefault)
          .map((l) => l.id)
          .sort(),
      );
    expect(
      await extension().evaluate(
        (key) => chrome.storage.local.get(key).then((s) => s[key] ?? []),
        NO_ROOM_KEY,
      ),
    ).toEqual([]);

    // Скрипт для рекламы в плеере YouTube зарегистрирован только для доменов YouTube.
    const registered = () =>
      extension().evaluate(() => chrome.scripting.getRegisteredContentScripts(), 0);
    const meta = readJson<ScriptletsMeta>(join(DIST_PROD, 'scriptlets', 'meta.json'));
    // Бандлы скриптлетов включённых списков регистрируются все, каждый — на своих хостах.
    const enabledByDefault = new Set(
      FILTER_LISTS.filter((l) => l.enabledByDefault).map((l) => l.id),
    );
    expect(enabledByDefault.size).toBe(FILTER_LISTS.length - 2);
    // Кроме бандлов только для YouTube: пока там работает встроенный скрипт, им негде работать.
    const onYoutube = (host: string): boolean =>
      ['youtube.com', 'youtube-nocookie.com'].some((d) => host === d || host.endsWith(`.${d}`));
    const expected = meta.bundles.filter(
      (b) => enabledByDefault.has(b.list) && b.hosts.some((host) => !onYoutube(host)),
    );
    expect(expected.length).toBeLessThan(meta.bundles.length);
    await expect
      .poll(async () => (await registered()).length, { timeout: 30_000 })
      .toBe(expected.length + 1);
    const scripts = await registered();
    expect(scripts.find((s) => s.id === YOUTUBE_SCRIPT_ID)).toMatchObject({
      js: ['youtube.js'],
      matches: ['*://*.youtube-nocookie.com/*', '*://*.youtube.com/*'],
      world: 'MAIN',
      runAt: 'document_start',
      allFrames: true,
    });
    const scriptlets = scripts.filter((s) => s.id.startsWith(SCRIPTLET_SCRIPT_PREFIX));
    expect(scriptlets.map((s) => s.id).sort()).toEqual(expected.map((b) => b.id).sort());
    for (const script of scriptlets) {
      expect(script, script.id).toMatchObject({ runAt: 'document_start', allFrames: true });
      expect(script.matches?.length, script.id).toBeGreaterThan(0);
    }
    expect(scriptlets.reduce((sum, s) => sum + (s.matches?.length ?? 0), 0)).toBeGreaterThan(
      20_000,
    );
  });

  test('бандлы скриптлетов на месте и не выполняют строки как код', () => {
    const meta = readJson<ScriptletsMeta>(join(DIST_PROD, 'scriptlets', 'meta.json'));
    expect(meta.bundles.length).toBeGreaterThan(50);
    // Бандлы entity и «host>>» внедряет service worker: у каждого есть ключи.
    expect(meta.dynamic.length).toBeGreaterThan(10);
    for (const bundle of meta.dynamic) expect(bundle.keys.length, bundle.id).toBeGreaterThan(0);
    for (const bundle of [...meta.bundles, ...meta.dynamic]) {
      const text = readFileSync(join(DIST_PROD, bundle.file), 'utf8');
      expect(text, bundle.file).toContain('runScriptlets');
      // Таблица аргументов — данные (в них бывает текст «eval(»), проверяется только код.
      const literal = /JSON\.parse\(("(?:[^"\\]|\\.)*")\)\);\s*\}\)\(\);\s*$/.exec(text);
      if (!literal?.[1]) throw new Error('Нет таблицы вызовов в ' + bundle.file);
      const code = text.slice(0, literal.index);
      expect(/\beval\s*\(|\bnew\s+Function\b/.test(code), bundle.file).toBe(false);
      // Проверяем и общие бандлы, где в метаданных нет имени скриптлета.
      expect(bundle.scriptlet, bundle.file).not.toBe('google-ima-dai');
      expect(code.includes('uboResource_google_ima_dai_js'), bundle.file).toBe(false);
      if (bundle.scriptlet === 'trusted-replace-node-text') {
        const table = JSON.parse(JSON.parse(literal[1]) as string) as ScriptletTable;
        // Только замена в script. Образец поиска может содержать те же строки.
        const forbidden = table.calls.some(([, ...indices]) => {
          const [tag, , replacement = ''] = indices.map((i) => table.args[i]);
          return (
            tag?.toLowerCase() === 'script' &&
            /\/rewarded\/complete\b|\bAIP_REWARDEDCOMPLETE\s*\(/i.test(replacement)
          );
        });
        expect(forbidden, bundle.file).toBe(false);
      }
    }
  });

  test('все regex-правила проходят isRegexSupported', async () => {
    const checks: { regex: string; isCaseSensitive: boolean }[] = [];
    const rules = [
      ...readdirSync(join(DIST_PROD, 'rulesets')).flatMap((file) =>
        readJson<DnrRule[]>(join(DIST_PROD, 'rulesets', file)),
      ),
      // Шаблоны правил для entity-доменов становятся динамическими правилами.
      ...entityTemplates().map((t) => t.rule as Pick<DnrRule, 'condition'>),
    ];
    for (const rule of rules) {
      const regex = rule.condition.regexFilter;
      if (regex) checks.push({ regex, isCaseSensitive: !!rule.condition.isUrlFilterCaseSensitive });
    }
    expect(checks.length).toBeGreaterThan(0);
    const unsupported = await extension().evaluate(
      async (items) =>
        (
          await Promise.all(
            items.map(async (item) => ({
              ...item,
              result: await chrome.declarativeNetRequest.isRegexSupported(item),
            })),
          )
        ).filter((r) => !r.result.isSupported),
      checks,
    );
    expect(unsupported).toEqual([]);
  });

  test('заглушки $redirect есть в пакете и объявлены в web_accessible_resources', () => {
    const manifest = readJson<{
      web_accessible_resources: {
        resources: string[];
        matches: string[];
        use_dynamic_url: boolean;
      }[];
    }>(join(DIST_PROD, 'manifest.json'));
    const [war] = manifest.web_accessible_resources;
    expect(war).toMatchObject({ matches: ['<all_urls>'], use_dynamic_url: true });
    const declared = new Set(war?.resources);
    expect(existsSync(join(DIST_PROD, 'web_accessible_resources', 'google-ima-dai.js'))).toBe(
      false,
    );

    const targets = new Set<string>();
    const rules = [
      ...readdirSync(join(DIST_PROD, 'rulesets')).flatMap((file) =>
        readJson<DnrRule[]>(join(DIST_PROD, 'rulesets', file)),
      ),
      ...entityTemplates().map((t) => t.rule as Pick<DnrRule, 'action'>),
    ];
    for (const rule of rules) {
      if (rule.action.type !== 'redirect') continue;
      const path = rule.action.redirect.extensionPath;
      if (path) targets.add(path.slice(1));
    }
    expect(targets.size).toBeGreaterThan(10);
    for (const target of targets) {
      expect(declared.has(target), `${target} в web_accessible_resources`).toBe(true);
      expect(existsSync(join(DIST_PROD, target)), target).toBe(true);
    }
    // Лишнего в web_accessible_resources нет: только заглушки, на которые ссылаются правила.
    expect([...declared].sort()).toEqual([...targets].sort());
  });

  test('шаблоны правил для entity: Chrome принимает каждый как динамическое правило', async () => {
    const file = readJson<EntityRulesFile>(join(DIST_PROD, ENTITY_RULES_PATH));
    expect(file.templates.length).toBeGreaterThan(300);
    expect(file.blockCount).toBeGreaterThan(200);
    expect(readJson<FiltersMeta>(join(DIST_PROD, 'filters-meta.json')).entityRules).toEqual({
      firstId: ENTITY_RULE_ID_BASE,
      blockMaxId: ENTITY_RULE_ID_BASE + file.blockCount - 1,
    });
    // Все шаблоны сразу: так же service worker создаёт правила для запомненных хостов.
    const rules = file.templates.map((template, index) => ({
      id: ENTITY_RULE_ID_BASE + index,
      priority: template.rule.priority,
      action: template.rule.action,
      condition: { ...template.rule.condition, [template.field]: ['entity-check.example'] },
    }));
    const error = await extension().evaluate(async (addRules) => {
      const ids = (addRules as { id: number }[]).map((rule) => rule.id);
      try {
        await chrome.declarativeNetRequest.updateDynamicRules({
          addRules: addRules as chrome.declarativeNetRequest.Rule[],
        });
        const created = (await chrome.declarativeNetRequest.getDynamicRules()).length;
        await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: ids });
        return created >= ids.length ? null : `создано ${created} из ${ids.length}`;
      } catch (e) {
        return String(e);
      }
    }, rules);
    expect(error).toBeNull();
  });

  test('скрипты-помощники скриптлетов: свои у каждого бандла entity, на каждую длину суффикса', () => {
    const meta = readJson<ScriptletsMeta>(join(DIST_PROD, 'scriptlets', 'meta.json'));
    expect(meta.dynamic.length).toBeGreaterThan(50);
    const helpers = new Set<string>();
    for (const bundle of meta.dynamic) {
      for (let labels = 1; labels <= MAX_SUFFIX_LABELS; labels++) {
        const helper = suffixHelperFile(bundle.file, labels) ?? '';
        const code = readFileSync(join(DIST_PROD, helper), 'utf8');
        expect(code, helper).toContain(`value: ${labels},`);
        expect(code, helper).not.toMatch(/eval\(|new Function/);
        helpers.add(helper);
      }
    }
    // Ни один файл не общий: одинаковый файл Chrome выполнил бы во фрейме только один раз.
    expect(helpers.size).toBe(meta.dynamic.length * MAX_SUFFIX_LABELS);
    // Суффиксы длиннее помощников — редкость (служебные адреса облачных хостингов).
    const file = readJson<SuffixListFile>(join(DIST_PROD, PSL_PATH));
    const rules = [...file.rules, ...file.wildcards.map((rule) => `x.${rule}`)];
    const longer = rules.filter((rule) => rule.split('.').length > MAX_SUFFIX_LABELS);
    expect(longer.length / rules.length).toBeLessThan(0.05);
  });

  test('список публичных суффиксов: в пакете, разбирает настоящие суффиксы', () => {
    const file = readJson<SuffixListFile>(join(DIST_PROD, PSL_PATH));
    expect(file.rules.length).toBeGreaterThan(5000);
    expect(file.wildcards.length).toBeGreaterThan(100);
    // В пакете — только punycode в нижнем регистре.
    for (const rule of [...file.rules, ...file.wildcards, ...file.exceptions]) {
      expect(rule).toMatch(/^[a-z0-9_.-]+$/);
    }
    const list = prepareSuffixList(file);
    const site = (host: string): string => registrableDomain(host, list);
    expect(site('www.example.co.uk')).toBe('example.co.uk');
    expect(site('music.yandex.ru')).toBe('yandex.ru');
    expect(site('www.kino.pp.ua')).toBe('kino.pp.ua');
    expect(site('user.github.io')).toBe('user.github.io');
    expect(site('a.site.pages.dev')).toBe('site.pages.dev');
    // Шаблон «*.ck» и исключение «!www.ck».
    expect(site('a.b.ck')).toBe('a.b.ck');
    expect(site('x.www.ck')).toBe('www.ck');
    // IDN: суффикс «рф» из одной метки, «москва.рф» в списке нет.
    expect(site('www.xn--80aanufhx.xn--p1ai')).toBe('xn--80aanufhx.xn--p1ai');
    expect(hostEntities('eda.yandex.ru', list).map(([entity]) => entity)).toEqual([
      'eda.yandex.*',
      'yandex.*',
    ]);
  });

  test('таблицы всплывающих окон: есть у каждого списка, выражения компилируются', async () => {
    const result = await extension().evaluate(
      async (ids) => {
        let hosts = 0;
        let rules = 0;
        const broken: string[] = [];
        for (const id of ids) {
          const response = await fetch(chrome.runtime.getURL(`popups/${id}.json`));
          const list = (await response.json()) as {
            hosts: string[];
            rules: { re?: string; cs?: true }[];
            exceptions: { re?: string; cs?: true }[];
          };
          hosts += list.hosts.length;
          for (const rule of [...list.rules, ...list.exceptions]) {
            rules++;
            if (rule.re === undefined) continue;
            try {
              new RegExp(rule.re, rule.cs ? '' : 'i');
            } catch {
              broken.push(`${id}: ${rule.re}`);
            }
          }
        }
        return { hosts, rules, broken };
      },
      FILTER_LISTS.map((list) => list.id),
    );
    expect(result.broken).toEqual([]);
    expect(result.hosts).toBeGreaterThan(5000);
    expect(result.rules).toBeGreaterThan(800);
  });

  test('общий CSS: AdGuard Base рядом с EasyList вставляется без повторов, ничего не теряя', () => {
    const meta = readJson<CosmeticMeta>(join(DIST_PROD, 'cosmetic', 'meta.json'));
    const selectorsOf = (file: string | null | undefined): string[] =>
      file
        ? readFileSync(join(DIST_PROD, file), 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((line) => line.replace(HIDE_DECLARATION, '').replace(/,$/, ''))
        : [];
    const base = meta.lists.adguardbase;
    expect(base.genericWithout?.list).toBe('easylist');
    const full = selectorsOf(base.genericFile);
    const rest = selectorsOf(base.genericWithout?.file);
    const easylist = new Set(selectorsOf(meta.lists.easylist.genericFile));
    // Повторов — сотни (простые селекторы сюда не входят: они в общей таблице).
    expect(full.length - rest.length).toBeGreaterThan(400);
    expect(rest.some((selector) => easylist.has(selector))).toBe(false);
    // Вместе с EasyList файл без повторов даёт ровно те же селекторы, что полный.
    const together = new Set([...easylist, ...rest]);
    expect(full.filter((selector) => !together.has(selector))).toEqual([]);

    const all = FILTER_LISTS.map((list) => list.id);
    expect(genericFilesFor(meta, all)).toContain(base.genericWithout?.file);
    expect(genericFilesFor(meta, all)).not.toContain(base.genericFile);
    expect(genericFilesFor(meta, ['adguardbase'])).toEqual([base.genericFile]);
  });

  test('простые общие селекторы — в общей таблице, в CSS-файлах их нет', () => {
    const meta = readJson<CosmeticMeta>(join(DIST_PROD, 'cosmetic', 'meta.json'));
    const simple = readJson<GenericSimpleFile>(join(DIST_PROD, COSMETIC_SIMPLE_PATH));
    expect(simple.lists).toEqual(FILTER_LISTS.map((list) => list.id));
    const all = simple.groups.flatMap(([, selectors]) => selectors);
    expect(all.length).toBeGreaterThan(10_000);
    expect(new Set(all).size).toBe(all.length);
    expect(all.filter((selector) => !isSimpleSelector(selector))).toEqual([]);
    for (const [mask] of simple.groups) {
      expect(mask).toBeGreaterThan(0);
      expect(mask).toBeLessThan(2 ** simple.lists.length);
    }

    // Селектор, общий для EasyList и AdGuard Base, записан один раз — с маской обоих списков.
    const index = prepareSimpleIndex(simple);
    const both = (index.bits.get('easylist') ?? 0) | (index.bits.get('adguardbase') ?? 0);
    expect(
      all.filter((selector) => ((index.masks.get(selector) ?? 0) & both) === both).length,
    ).toBeGreaterThan(10_000);
    const lists = FILTER_LISTS.map((list) => list.id);
    expect([...matchSimple(index, ['#AD_300', '.page-content'], lists, false).keys()]).toEqual([
      '#AD_300',
    ]);
    expect(matchSimple(index, ['#AD_300'], ['ruadlist'], false).size).toBe(0);

    // В CSS-файлах и в «условных» селекторах простых не осталось; файлы стали небольшими.
    let cssBytes = 0;
    for (const list of Object.values(meta.lists)) {
      expect(list.conditional.filter(isSimpleSelector)).toEqual([]);
      for (const file of [list.genericFile, list.genericWithout?.file]) {
        if (!file) continue;
        const css = readFileSync(join(DIST_PROD, file), 'utf8');
        cssBytes += css.length;
        const selectors = css
          .split('\n')
          .filter(Boolean)
          .map((line) => line.replace(HIDE_DECLARATION, '').replace(/,$/, ''));
        expect(selectors.filter(isSimpleSelector), file).toEqual([]);
      }
    }
    expect(cssBytes).toBeLessThan(150_000);
  });

  test('индекс позволяет найти все записи доменов, включая исключения', () => {
    const meta = readJson<CosmeticMeta>(join(DIST_PROD, 'cosmetic', 'meta.json'));
    for (const [id, list] of Object.entries(meta.lists)) {
      for (let i = 0; i < meta.shardCount; i++) {
        const path = join(DIST_PROD, 'cosmetic', id, `s${String(i).padStart(2, '0')}.json`);
        const keys = Object.keys(readJson<Shard>(path));
        expect(
          keys.filter((key) => !mayHaveDomain(list.domainIndex, cosmeticHash(key))),
          path,
        ).toEqual([]);
      }
    }
  });

  test('все CSS-селекторы корректны в Chromium', async () => {
    const meta = readJson<CosmeticMeta>(join(DIST_PROD, 'cosmetic', 'meta.json'));
    const selectors = new Set<string>();
    // Простые общие селекторы вставляются по одному правилу на селектор — как и доменные.
    for (const [, group] of readJson<GenericSimpleFile>(join(DIST_PROD, COSMETIC_SIMPLE_PATH))
      .groups) {
      group.forEach((s) => selectors.add(s));
    }
    const styles = new Set<string>();
    const procedural: ProceduralSelector[] = [];
    const genericFiles: { css: string; rules: number }[] = [];
    for (const [id, list] of Object.entries(meta.lists)) {
      list.conditional.forEach((s) => selectors.add(s));
      for (const file of [list.genericFile, list.genericWithout?.file]) {
        if (!file) continue;
        const css = readFileSync(join(DIST_PROD, file), 'utf8');
        genericFiles.push({ css, rules: css.split(HIDE_DECLARATION).length - 1 });
      }
      for (let i = 0; i < meta.shardCount; i++) {
        const path = join(DIST_PROD, 'cosmetic', id, `s${String(i).padStart(2, '0')}.json`);
        for (const entry of Object.values(readJson<Shard>(path))) {
          // В x бывают и ключи процедурных фильтров — это не CSS, в выдачу они не попадают.
          entry.h?.forEach((s) => selectors.add(s));
          entry.s?.forEach(([, css]) => styles.add(css));
          entry.p?.forEach(([, filter]) => procedural.push(filter));
        }
      }
    }

    // Каждое правило общего CSS-файла должно разобраться: один неверный селектор отменил бы группу.
    const parsed = await extension().evaluate(
      (files) =>
        files.map(({ css }) => {
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(css);
          return sheet.cssRules.length;
        }),
      genericFiles,
    );
    expect(parsed).toEqual(genericFiles.map((f) => f.rules));

    // Каждый селектор (в том числе список через запятую) должен дать ровно одно CSS-правило.
    const invalid = await extension().evaluate(
      (list) =>
        list.filter((s) => {
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(`${s}{display:none}`);
          return sheet.cssRules.length !== 1;
        }),
      [...selectors],
    );
    expect(invalid).toEqual([]);

    // Стили: каждое правило «селектор{объявления}» разбирается, объявления не отброшены.
    const badStyles = await extension().evaluate(
      (list) =>
        list.filter((css) => {
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(css);
          const rule = sheet.cssRules[0] as CSSStyleRule | undefined;
          return sheet.cssRules.length !== 1 || !rule || rule.style.length === 0;
        }),
      [...styles],
    );
    expect(styles.size).toBeGreaterThan(100);
    expect(badStyles).toEqual([]);

    // Процедурные: CSS-префиксы и продолжения (spath) — корректные селекторы для querySelectorAll.
    const cssParts: string[] = [];
    const collect = (sel: ProceduralSelector, relative: boolean): void => {
      if (sel.selector !== '') {
        cssParts.push(
          /^[>+~]/.test(sel.selector) && relative ? `:scope ${sel.selector}` : sel.selector,
        );
      }
      for (const task of sel.tasks) {
        if (task[0] === 'spath') cssParts.push(`:scope > :nth-child(1)${task[1]}`);
        if (task[0] === 'upward' && typeof task[1] === 'string') cssParts.push(task[1]);
        if (task[0] === 'if' || task[0] === 'if-not') collect(task[1], true);
      }
    };
    for (const filter of procedural) collect(filter, false);
    expect(procedural.length).toBeGreaterThan(100);
    const badParts = await extension().evaluate(
      (list) =>
        list.filter((css) => {
          try {
            document.body.querySelectorAll(css);
            return false;
          } catch {
            return true;
          }
        }),
      [...new Set(cssParts)],
    );
    expect(badParts).toEqual([]);
  });
});
