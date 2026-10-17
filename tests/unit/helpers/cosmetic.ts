import { compileList } from '../../../src/converter/compile.ts';
import { buildCosmetic } from '../../../src/converter/cosmetic-build.ts';
import {
  COSMETIC_META_PATH,
  COSMETIC_SIMPLE_PATH,
  shardPath,
} from '../../../src/shared/cosmetic-format.ts';
import { FILTER_LIST_IDS, type FilterListId } from '../../../src/shared/filter-lists.ts';

/**
 * Файлы пакета с данными скрытия (cosmetic/…), собранные из текстов списков, — для
 * servePackageFiles. Списков, которых нет в lists, как будто пусты.
 */
export function cosmeticFiles(lists: Partial<Record<FilterListId, string>>): Map<string, unknown> {
  const out = buildCosmetic(
    FILTER_LIST_IDS.map((id) => {
      const compiled = compileList(lists[id] ?? '');
      return { id, filters: compiled.cosmetic, hostExceptions: compiled.hostExceptions };
    }),
  );
  const files = new Map<string, unknown>([
    [COSMETIC_META_PATH, out.meta],
    [COSMETIC_SIMPLE_PATH, out.simple],
  ]);
  for (const [id, shards] of out.shards) {
    shards.forEach((shard, index) => files.set(shardPath(id, index), shard));
  }
  return files;
}
