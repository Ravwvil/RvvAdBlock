// JSON с отсортированными ключами: сравнение и дедупликация объектов по смыслу, а не по порядку
// полей. Нужен и сборке (правила DNR), и service worker (Chrome возвращает правила со своим
// порядком полей).

export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return (
      '{' + entries.map(([k, v]) => JSON.stringify(k) + ':' + stableStringify(v)).join(',') + '}'
    );
  }
  return JSON.stringify(value);
}
