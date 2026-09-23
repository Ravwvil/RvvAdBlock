// Конвертация всех встроенных списков: rulesets DNR + filters-meta.json + отчёт.
// Используется и `npm run build`, и `npm run filters:update` / `filters:convert`.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compileList } from '../../src/converter/compile.ts';
import { buildCosmetic, type CosmeticOutput } from '../../src/converter/cosmetic-build.ts';
import type { DnrRule } from '../../src/converter/dnr-types.ts';
import { checkStaticLimits } from '../../src/converter/limits.ts';
import { formatReport, type ListReport } from '../../src/converter/report.ts';
import type { RegexVerifier } from '../../src/converter/network.ts';
import { skip } from '../../src/converter/reasons.ts';
import { buildRuleset } from '../../src/converter/ruleset.ts';
import { FILTER_LISTS } from '../../src/shared/filter-lists.ts';
import {
  FILTERS_META_PATH,
  type FilterListMeta,
  type FiltersMeta,
} from '../../src/shared/filters-meta.ts';
import { COSMETIC_DIR, COSMETIC_META_PATH, shardPath } from '../../src/shared/cosmetic-format.ts';
import type { RulesetResource } from './manifest.ts';
import { ROOT } from './paths.ts';
import { readRawList } from './raw-lists.ts';
import { readRegexSupport, regexKey, type RegexCheck } from './regex-support.ts';

export type BuildProfile = 'prod' | 'e2e';

export interface ConversionOptions {
  readonly profile: BuildProfile;
  /** Куда писать rulesets/ и filters-meta.json (обычно каталог сборки). */
  readonly outDir: string;
}

export interface ConversionResult {
  readonly rulesets: RulesetResource[];
}

/** Исходники списков: реальные (filters/raw) или фикстуры для e2e-тестов. */
export function rawListsDir(profile: BuildProfile): string {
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

export function runConversion(options: ConversionOptions): ConversionResult {
  const rawDir = rawListsDir(options.profile);
  const verifyRegex = regexVerifierFromFile(rawDir);
  const reports: ListReport[] = [];
  const built = FILTER_LISTS.map((list) => {
    const raw = readRawList(rawDir, list.id);
    const compiled = compileList(raw.text, { verifyRegex });
    const ruleset = buildRuleset(compiled.network);
    return { list, raw, compiled, ruleset };
  });

  const cosmetic = buildCosmetic(
    built.map((b) => ({
      id: b.list.id,
      filters: b.compiled.cosmetic,
      hostExceptions: b.compiled.hostExceptions,
    })),
  );
  for (const { list, raw, compiled, ruleset } of built) {
    const cosmeticStats = cosmetic.stats.get(list.id);
    reports.push({
      id: list.id,
      title: list.title,
      version: raw.meta.version,
      stats: compiled.stats,
      ruleset: ruleset.stats,
      ...(cosmeticStats ? { cosmetic: cosmeticStats } : {}),
    });
  }

  const limits = checkStaticLimits(built.map((b) => ({ id: b.list.id, rules: b.ruleset.rules })));
  console.log(formatReport(reports, limits));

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
    rulesets.push({ id: list.id, path, enabled: list.enabledByDefault });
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
  const meta: FiltersMeta = { lists: metaLists };
  writeFileSync(join(options.outDir, FILTERS_META_PATH), JSON.stringify(meta, null, 2) + '\n');
  writeCosmetic(options.outDir, cosmetic);
  return { rulesets };
}

function writeCosmetic(outDir: string, cosmetic: CosmeticOutput): void {
  for (const [id, css] of cosmetic.genericCss) {
    mkdirSync(join(outDir, COSMETIC_DIR, id), { recursive: true });
    const file = cosmetic.meta.lists[id].genericFile;
    if (file) writeFileSync(join(outDir, file), css);
    cosmetic.shards.get(id)?.forEach((shard, index) => {
      writeFileSync(join(outDir, shardPath(id, index)), JSON.stringify(shard));
    });
  }
  writeFileSync(join(outDir, COSMETIC_META_PATH), JSON.stringify(cosmetic.meta));
}
