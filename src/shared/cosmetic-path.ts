import type { FilterListId } from './filter-lists.ts';

export interface PathException {
  readonly list: FilterListId;
  readonly path: string;
  readonly kind: 'elemhide' | 'generichide';
}

export type HideMode = 'all' | 'specific' | 'none';

/** Учитываем только путь. Строка запроса и фрагмент не участвуют. */
export function hideMode(
  rules: readonly PathException[],
  pathname: string,
  top: HideMode = 'all',
): HideMode {
  if (top === 'none') return top;
  const path = pathname.toLowerCase();
  let mode = top;
  for (const rule of rules) {
    if (!path.startsWith(rule.path)) continue;
    if (rule.kind === 'elemhide') return 'none';
    mode = 'specific';
  }
  return mode;
}

/** При смене пути во фреймы передаётся только режим скрытия. */
export interface PathMessage {
  readonly type: 'cosmetic:path';
  readonly mode: HideMode;
}

export function isPathMessage(value: unknown): value is PathMessage {
  if (!value || typeof value !== 'object' || !('type' in value) || !('mode' in value)) return false;
  return (
    value.type === 'cosmetic:path' &&
    (value.mode === 'all' || value.mode === 'specific' || value.mode === 'none')
  );
}
