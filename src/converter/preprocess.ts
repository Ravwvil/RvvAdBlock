// Директивы препроцессора в списках фильтров: !#if / !#else / !#endif (синтаксис uBO и AdGuard).
// Условие — выражение из токенов (env_chromium, ext_ubol…), «!», «&&», «||» и скобок.
// Без обработки конвертер принимал бы эти строки за комментарии и брал правила из обеих ветвей.

/**
 * Какие токены истинны для RvvAdBlock: Chromium, Manifest V3, декларативная фильтрация
 * как у uBO Lite (ext_ubol), пользовательские таблицы стилей. Остальные токены — ложь.
 */
export const RVV_ENV: ReadonlySet<string> = new Set([
  'env_chromium',
  'env_mv3',
  'ext_ubol',
  'cap_user_stylesheet',
]);

type Token = '!' | '&&' | '||' | '(' | ')' | { readonly name: string };

function tokenize(expr: string): Token[] | null {
  const tokens: Token[] = [];
  const re = /\s*(?:(&&|\|\||!|\(|\))|([A-Za-z0-9_]+))/y;
  let index = 0;
  while (index < expr.length) {
    if (/^\s*$/.test(expr.slice(index))) break;
    re.lastIndex = index;
    const m = re.exec(expr);
    if (!m) return null;
    if (m[1]) tokens.push(m[1] as Token);
    else if (m[2]) tokens.push({ name: m[2] });
    index = re.lastIndex;
  }
  return tokens;
}

/** Вычисляет условие директивы !#if. Некорректное выражение — ложь (блок пропускается). */
export function evaluateCondition(expr: string, env: ReadonlySet<string> = RVV_ENV): boolean {
  const tokens = tokenize(expr);
  if (!tokens || tokens.length === 0) return false;
  let pos = 0;
  let failed = false;

  // or := and ('||' and)* ; and := unary ('&&' unary)* ; unary := '!' unary | '(' or ')' | name
  const parseOr = (): boolean => {
    let value = parseAnd();
    while (tokens[pos] === '||') {
      pos++;
      value = parseAnd() || value;
    }
    return value;
  };
  const parseAnd = (): boolean => {
    let value = parseUnary();
    while (tokens[pos] === '&&') {
      pos++;
      value = parseUnary() && value;
    }
    return value;
  };
  const parseUnary = (): boolean => {
    const token = tokens[pos++];
    if (token === '!') return !parseUnary();
    if (token === '(') {
      const value = parseOr();
      if (tokens[pos++] !== ')') failed = true;
      return value;
    }
    if (token && typeof token === 'object') return env.has(token.name);
    failed = true;
    return false;
  };

  const result = parseOr();
  return !failed && pos === tokens.length && result;
}

export interface PreprocessResult {
  /** Строки активных ветвей (директивы удалены). */
  readonly lines: string[];
  /** Сколько строк отброшено из-за ложных условий. */
  readonly excluded: number;
}

/** Строка — директива !#if/!#else/!#endif, строка активной ветви или строка ложной ветви. */
export type LineKind = 'directive' | 'active' | 'excluded';

/** Размечает каждую строку списка по условиям !#if для env. */
export function classifyLines(
  lines: readonly string[],
  env: ReadonlySet<string> = RVV_ENV,
): LineKind[] {
  // Стек уровней вложенности: активна ли текущая ветвь на каждом уровне.
  const stack: boolean[] = [];
  return lines.map((raw): LineKind => {
    const line = raw.trim();
    if (line.startsWith('!#if')) {
      stack.push(evaluateCondition(line.slice(4), env));
      return 'directive';
    }
    if (line.startsWith('!#else')) {
      if (stack.length > 0) stack[stack.length - 1] = !stack[stack.length - 1];
      return 'directive';
    }
    if (line.startsWith('!#endif')) {
      stack.pop();
      return 'directive';
    }
    return stack.every(Boolean) ? 'active' : 'excluded';
  });
}

/** Оставляет только строки из ветвей, условия которых истинны для env. */
export function preprocessLines(
  lines: readonly string[],
  env: ReadonlySet<string> = RVV_ENV,
): PreprocessResult {
  const kinds = classifyLines(lines, env);
  return {
    lines: lines.filter((_, index) => kinds[index] === 'active'),
    excluded: kinds.filter((kind) => kind === 'excluded').length,
  };
}
