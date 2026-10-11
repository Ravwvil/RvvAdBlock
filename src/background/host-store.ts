// Запомненные хосты в chrome.storage.local (формат — src/shared/host-pairs.ts).
import { addHostPairs, normalizeHostPairs, type HostPairs } from '../shared/host-pairs.ts';

export async function loadHostPairs(key: string): Promise<HostPairs> {
  const stored = await chrome.storage.local.get(key);
  return normalizeHostPairs(stored[key]);
}

/**
 * Дописывает пары под ключом key; true — среди них были новые, и список записан. Вызывать в общей
 * очереди: между чтением и записью список не должен измениться.
 */
export async function rememberHostPairs(key: string, pairs: HostPairs): Promise<boolean> {
  const known = await loadHostPairs(key);
  const next = addHostPairs(known, pairs);
  if (next === known) return false;
  await chrome.storage.local.set({ [key]: next });
  return true;
}
