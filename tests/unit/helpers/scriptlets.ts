// Бандлы скриптлетов для метаданных в unit-тестах: id и путь — по тем же правилам, что у сборки
// (scripts/lib/scriptlet-bundles.ts).
import type { FilterListId } from '../../../src/shared/filter-lists.ts';
import type {
  ScriptletBundle,
  ScriptletDynamicBundle,
  ScriptletWorld,
} from '../../../src/shared/scriptlets.ts';

const prefix = (world: ScriptletWorld): string => world.toLowerCase();

/** Бандл с хостами; name «all» — бандл общих правил, у остальных name — имя скриптлета. */
export function bundle(
  list: FilterListId,
  world: ScriptletWorld,
  name: string,
  hosts: readonly string[],
): ScriptletBundle {
  return {
    id: `rvv-sl-${list}-${prefix(world)}-${name}`,
    list,
    world,
    file: `scriptlets/${list}/${prefix(world)}-${name}.js`,
    hosts,
    ...(name === 'all' ? {} : { scriptlet: name }),
  };
}

/** Бандл правил с entity и «host>>», который внедряет service worker. */
export function dynamicBundle(
  list: FilterListId,
  world: ScriptletWorld,
  scriptlet: string,
  keys: readonly string[],
): ScriptletDynamicBundle {
  return {
    id: `rvv-sl-${list}-${prefix(world)}-dyn-${scriptlet}`,
    list,
    world,
    file: `scriptlets/${list}/${prefix(world)}-dyn-${scriptlet}.js`,
    keys,
    scriptlet,
  };
}
