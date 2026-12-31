// Конвертация всех встроенных списков: rulesets DNR, косметика, скриптлеты, таблицы всплывающих
// окон, filters-meta.json и отчёт.
// Используется и `npm run build`, и `npm run filters:update` / `filters:convert`.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BadfilterIndex } from '../../src/converter/badfilter.ts';
import { collectBadfilters, compileList } from '../../src/converter/compile.ts';
import { buildCosmetic, type CosmeticOutput } from '../../src/converter/cosmetic-build.ts';
import type { DnrRule } from '../../src/converter/dnr-types.ts';
import type { ListTrace } from '../../src/converter/trace.ts';
import { buildEntityRules } from '../../src/converter/entity-rules.ts';
import { checkStaticLimits, manifestEnabled } from '../../src/converter/limits.ts';
import { formatReport, type ListReport } from '../../src/converter/report.ts';
import type { RegexVerifier } from '../../src/converter/network.ts';
import { buildPopupList } from '../../src/converter/popup.ts';
import { skip } from '../../src/converter/reasons.ts';
import { blockedHosts, buildRuleset } from '../../src/converter/ruleset.ts';
import { FILTER_LISTS } from '../../src/shared/filter-lists.ts';
import {
  FILTERS_META_PATH,
  type FilterListMeta,
  type FiltersMeta,
} from '../../src/shared/filters-meta.ts';
import {
  COSMETIC_DIR,
  COSMETIC_META_PATH,
  COSMETIC_SIMPLE_PATH,
  shardPath,
} from '../../src/shared/cosmetic-format.ts';
import {
  ENTITY_RULES_PATH,
  entityBlockIdRange,
  type EntityRulesFile,
} from '../../src/shared/entity-rules.ts';
import {
  MAX_NUMBER_OF_REGEX_RULES,
  MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES,
} from '../../src/shared/dnr-limits.ts';
import { POPUPS_DIR, popupListPath } from '../../src/shared/popups.ts';
import { PSL_PATH } from '../../src/shared/psl.ts';
import type { RulesetResource } from './manifest.ts';
import { verifyAdguardVendor, withAdguardScriptlets } from './adguard-vendor.ts';
import { ROOT } from './paths.ts';
import { buildSuffixList } from './psl.ts';
import { readRawList } from './raw-lists.ts';
import { readRegexSupport, regexKey, type RegexCheck } from './regex-support.ts';
import { writeScriptletBundles } from './scriptlet-bundles.ts';
import {
  loadRedirectCatalog,
  loadScriptletLibrary,
  UBO_DIR,
  verifyUboVendor,
} from './ubo-vendor.ts';

export type BuildProfile = 'prod' | 'e2e';

export interface ConversionOptions {
  readonly profile: BuildProfile;
  /** Куда писать rulesets/ и filters-meta.json (обычно каталог сборки). */
  readonly outDir: string;
}

export interface ConversionResult {
  readonly rulesets: RulesetResource[];
  /** Заглушки для $redirect, скопированные в пакет (пути относительно корня пакета). */
  readonly redirectFiles: readonly string[];
}

/** Исходники списков: реальные (filters/raw) или фикстуры для e2e-тестов. */
function rawListsDir(profile: BuildProfile): string {
  return profile === 'e2e'
    ? join(ROOT, 'tests', 'e2e', 'fixtures', 'filters')
    : join(ROOT, 'filters', 'raw');
}

/** Один ruleset — JSON-массив, по одному правилу на строку (читаемо и удобно для diff). */
function serializeRules(rules: readonly DnrRule[]): string {
  return '[\n' + rules.map((rule) => JSON.stringify(rule)).join(',\n') + '\n]\n';
}

/** regex допускается, только если Chromium подтвердил его через isRegexSupported. */
function regexVerifierFromFile(rawDir: string): RegexVerifier {
  const support = readRegexSupport(rawDir);
  return (regex, caseSensitive) => {
    const verdict = support?.results[regexKey({ regex, caseSensitive })];
    if (!verdict) return skip('regex-unverified');
    return verdict.supported ? null : skip('regex-unsupported', verdict.reason ?? 'chrome');
  };
}

/** Все regex из списков профиля — для проверки в Chromium (`npm run filters:update`). */
export function collectRegexCandidates(profile: BuildProfile): RegexCheck[] {
  const rawDir = rawListsDir(profile);
  const found = new Map<string, RegexCheck>();
  const verifyRegex: RegexVerifier = (regex, caseSensitive) => {
    const check = { regex, caseSensitive };
    found.set(regexKey(check), check);
    return null;
  };
  for (const list of FILTER_LISTS) compileList(readRawList(rawDir, list.id).text, { verifyRegex });
  return [...found.values()];
}

/** Пути заглушек, на которые ссылаются правила (без ведущего «/»). */
function usedRedirectFiles(rulesets: readonly (readonly Pick<DnrRule, 'action'>[])[]): string[] {
  const files = new Set<string>();
  for (const rules of rulesets) {
    for (const rule of rules) {
      if (rule.action.type !== 'redirect') continue;
      const path = rule.action.redirect.extensionPath;
      if (path) files.add(path.replace(/^\/+/, ''));
    }
  }
  return [...files].sort();
}

/** Одна и та же конвертация для сборки и диагностики, без записи файлов. */
export async function convertStaticLists(
  profile: BuildProfile,
  traces?: ReadonlyMap<string, ListTrace>,
) {
  const rawDir = rawListsDir(profile);
  const verifyRegex = regexVerifierFromFile(rawDir);
  verifyUboVendor();
  verifyAdguardVendor();
  const redirects = await loadRedirectCatalog();
  const scriptletLibrary = withAdguardScriptlets(await loadScriptletLibrary());
  const raws = FILTER_LISTS.map((list) => ({ list, raw: readRawList(rawDir, list.id) }));

  // $badfilter и исключения модификаторов действуют на все списки сразу, как в uBO.
  const badfilters = new BadfilterIndex();
  for (const { raw, list } of raws)
    collectBadfilters(raw.text, badfilters, traces ? list.id : undefined);
  const compiledLists = raws.map(({ list, raw }) => {
    const trace = traces?.get(list.id);
    return {
      list,
      raw,
      trace,
      compiled: compileList(raw.text, {
        ...(trace ? { trace } : {}),
        verifyRegex,
        resolveRedirect: redirects.resolve,
        badfilters,
        scriptlets: {
          catalog: scriptletLibrary.catalog,
          trusted: list.trusted,
        },
      }),
    };
  });

  const modifierExceptions = compiledLists.flatMap((c) => c.compiled.modifierExceptions);
  // $redirect-rule («подменить, если заблокировано») остаётся только для хостов, которые
  // блокируются всегда — по фильтрам всех списков.
  const blocked = blockedHosts(compiledLists.map((c) => c.compiled.network));
  const built = compiledLists.map((c) => ({
    ...c,
    popups: buildPopupList(c.compiled.popups),
    ruleset: buildRuleset(c.compiled.network, {
      modifierExceptions,
      blockedHosts: blocked,
      ...(c.trace ? { trace: c.trace } : {}),
    }),
  }));
  return { built, scriptletLibrary, modifierExceptions, blocked };
}

export async function runConversion(options: ConversionOptions): Promise<ConversionResult> {
  const reports: ListReport[] = [];
  const { built, scriptletLibrary, modifierExceptions, blocked } = await convertStaticLists(
    options.profile,
  );
  // Скриптлеты: где они не нужны вовсе — @@…$document из списков.
  const documentHosts = built.flatMap((c) =>
    c.compiled.hostExceptions.filter((e) => e.document).flatMap((e) => e.domains),
  );
  const scriptlets = await writeScriptletBundles(
    options.outDir,
    built.map((c) => ({ id: c.list.id, filters: c.compiled.scriptlets })),
    scriptletLibrary,
    { excludedHosts: [...new Set(documentHosts)] },
  );
  // Фильтры с entity («site.*») в $domain= — шаблоны динамических правил, одним файлом на все списки.
  const entityRules = buildEntityRules(
    built.map((c) => ({ id: c.list.id, rules: c.compiled.network })),
    { modifierExceptions, blockedHosts: blocked },
  );

  const cosmetic = buildCosmetic(
    built.map((b) => ({
      id: b.list.id,
      filters: b.compiled.cosmetic,
      hostExceptions: b.compiled.hostExceptions,
    })),
  );
  for (const { list, raw, compiled, ruleset, popups } of built) {
    const cosmeticStats = cosmetic.stats.get(list.id);
    const scriptletStats = scriptlets.stats.get(list.id);
    reports.push({
      id: list.id,
      title: list.title,
      version: raw.meta.version,
      stats: compiled.stats,
      ruleset: ruleset.stats,
      popups: {
        hosts: popups.hosts.length,
        rules: popups.rules.length,
        exceptions: popups.exceptions.length,
      },
      ...(cosmeticStats ? { cosmetic: cosmeticStats } : {}),
      ...(scriptletStats ? { scriptlets: scriptletStats } : {}),
    });
  }

  // В манифесте включены первые списки в пределах гарантированного минимума правил.
  const inManifest = manifestEnabled(
    built.map((b) => ({
      id: b.list.id,
      ruleCount: b.ruleset.rules.length,
      wanted: b.list.enabledByDefault,
    })),
  );
  const limits = checkStaticLimits(
    built.map((b) => ({
      id: b.list.id,
      rules: b.ruleset.rules,
      enabled: inManifest.has(b.list.id),
    })),
  );
  console.log(formatReport(reports, limits));
  console.log(
    `Шаблонов правил для entity («site.*»): ${entityRules.templates.length}, ` +
      `из них блокирующих ${entityRules.blockCount}.`,
  );
  // Все шаблоны разом превращаются в динамические правила в худшем случае; запас — с избытком.
  if (entityRules.templates.length > MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES) {
    throw new Error(
      `Шаблонов правил для entity ${entityRules.templates.length} — больше лимита динамических ` +
        `правил (${MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES}).`,
    );
  }
  // Лимит regex-правил у динамического набора свой (MAX_NUMBER_OF_REGEX_RULES), отдельный от
  // статических rulesets.
  const regexTemplates = entityRules.templates.filter((t) => {
    const condition = t.rule.condition as { regexFilter?: unknown };
    return typeof condition.regexFilter === 'string';
  }).length;
  if (regexTemplates > MAX_NUMBER_OF_REGEX_RULES) {
    throw new Error(
      `Regex-шаблонов для entity ${regexTemplates} — больше лимита regex-правил ` +
        `(${MAX_NUMBER_OF_REGEX_RULES}).`,
    );
  }

  const reportDir = join(ROOT, 'build', 'reports');
  mkdirSync(reportDir, { recursive: true });
  writeFileSync(
    join(reportDir, `filters-report-${options.profile}.json`),
    JSON.stringify({ lists: reports, limits }, null, 2) + '\n',
  );

  if (limits.errors.length > 0) {
    throw new Error(
      `Конвертация фильтров не прошла проверку (${limits.errors.length}):\n  ` +
        limits.errors.slice(0, 50).join('\n  '),
    );
  }

  const rulesetDir = join(options.outDir, 'rulesets');
  mkdirSync(rulesetDir, { recursive: true });
  const metaLists: FilterListMeta[] = [];
  const rulesets: RulesetResource[] = [];
  for (const { list, raw, ruleset } of built) {
    const path = `rulesets/${list.id}.json`;
    writeFileSync(join(options.outDir, path), serializeRules(ruleset.rules));
    rulesets.push({ id: list.id, path, enabled: inManifest.has(list.id) });
    metaLists.push({
      id: list.id,
      title: list.title,
      homepage: list.homepage,
      sourceUrl: list.sourceUrl,
      authors: list.authors,
      license: list.license,
      licenseFiles: list.licenseFiles,
      version: raw.meta.version,
      lastModified: raw.meta.lastModified,
      downloadedAt: raw.meta.downloadedAt,
      rulesetPath: path,
      ruleCount: ruleset.rules.length,
      blockMaxId: ruleset.blockMaxId,
    });
  }
  const meta: FiltersMeta = { lists: metaLists, entityRules: entityBlockIdRange(entityRules) };
  writeEntityRules(options.outDir, entityRules);
  writeFileSync(join(options.outDir, FILTERS_META_PATH), JSON.stringify(meta, null, 2) + '\n');
  writeCosmetic(options.outDir, cosmetic);
  // Таблица всплывающих окон — файл на список, даже пустой: service worker читает их по id.
  mkdirSync(join(options.outDir, POPUPS_DIR), { recursive: true });
  for (const { list, popups } of built) {
    writeFileSync(join(options.outDir, popupListPath(list.id)), JSON.stringify(popups));
  }
  // Список публичных суффиксов — для entity («site.*») и «своего/чужого» сайта в service worker.
  const psl = buildSuffixList(options.profile);
  writeFileSync(join(options.outDir, PSL_PATH), JSON.stringify(psl.file));
  console.log(
    `Список публичных суффиксов (версия ${psl.version ?? '—'}): правил из нескольких меток ` +
      `${psl.file.rules.length}, шаблонов ${psl.file.wildcards.length}, исключений ` +
      `${psl.file.exceptions.length}.`,
  );
  const redirectFiles = usedRedirectFiles([
    ...built.map((b) => b.ruleset.rules),
    entityRules.templates.map((t) => t.rule as Pick<DnrRule, 'action'>),
  ]);
  copyRedirectFiles(options.outDir, redirectFiles);
  return { rulesets, redirectFiles };
}

/** Шаблоны правил для entity — JSON, по шаблону на строку (читаемо и удобно для diff). */
function writeEntityRules(outDir: string, file: EntityRulesFile): void {
  const templates = file.templates.map((t) => JSON.stringify(t)).join(',\n');
  writeFileSync(
    join(outDir, ENTITY_RULES_PATH),
    `{"blockCount":${file.blockCount},"templates":[\n${templates}\n]}\n`,
  );
}

/** Заглушки uBO, на которые ссылаются правила, — в пакет (vendor/ubo/web_accessible_resources). */
function copyRedirectFiles(outDir: string, files: readonly string[]): void {
  for (const file of files) {
    const target = join(outDir, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(UBO_DIR, file), target);
  }
}

function writeCosmetic(outDir: string, cosmetic: CosmeticOutput): void {
  for (const [id, css] of cosmetic.genericCss) {
    mkdirSync(join(outDir, COSMETIC_DIR, id), { recursive: true });
    const file = cosmetic.meta.lists[id].genericFile;
    if (file) writeFileSync(join(outDir, file), css);
    const without = cosmetic.meta.lists[id].genericWithout?.file;
    if (without) writeFileSync(join(outDir, without), cosmetic.genericWithoutCss.get(id) ?? '');
    cosmetic.shards.get(id)?.forEach((shard, index) => {
      writeFileSync(join(outDir, shardPath(id, index)), JSON.stringify(shard));
    });
  }
  writeFileSync(join(outDir, COSMETIC_META_PATH), JSON.stringify(cosmetic.meta));
  writeFileSync(join(outDir, COSMETIC_SIMPLE_PATH), JSON.stringify(cosmetic.simple));
}
