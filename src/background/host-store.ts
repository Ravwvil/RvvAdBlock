// Запомненные хосты в chrome.storage.local (формат — src/shared/host-pairs.ts).
import { addHostPairs, normalizeHostPairs, type HostPairs } from '../shared/host-pairs.ts';
import { localValue } from './local-value.ts';

export function hostStore(key: string) {
  const hosts = localValue(key, normalizeHostPairs);
  /** Вызывается внутри общей очереди. Повторный визит ничего не записывает. */
  async function remember(pairs: HostPairs): Promise<boolean> {
    const known = await hosts.load();
    const next = addHostPairs(known, pairs);
    if (next === known) return false;
    await hosts.save(next);
    return true;
  }
  return { load: hosts.load, remember };
}
