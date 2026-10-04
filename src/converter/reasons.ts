// Причины пропуска фильтров (для отчёта конвертера).

export const SKIP_REASONS = {
  // Сетевые фильтры
  popunder: '$popunder: закрывать вкладку, из которой открыто окно, расширение не умеет',
  'popup-scheme': '$popup для адресов не http(s) (javascript:, data:, about:) — их не видно',
  'unsupported-option': 'модификатор не поддерживается DNR или вне рамок проекта',
  'unknown-option': 'неизвестный модификатор',
  badfilter: '$badfilter: отменяет другой фильтр (применяется при сборке)',
  'badfilter-cancelled': 'отменён фильтром $badfilter',
  'redirect-unknown': 'заглушки для $redirect с таким именем нет',
  'redirect-rule-generic':
    '$redirect-rule без хоста в шаблоне: DNR не умеет «перенаправить, только если заблокировано»',
  'redirect-type-mismatch': 'тип запроса не подходит к заглушке $redirect',
  'invalid-option-value': 'некорректное значение модификатора',
  'entity-domain':
    'домен вида site.* (entity) DNR не выражает: исключаемый ~site.*, entity в $to= / $denyallow=, исключение модификатора только для entity',
  'invalid-domain': 'некорректный домен',
  'invalid-pattern': 'некорректный шаблон URL',
  'too-broad': 'шаблон без ограничений заблокировал бы всё',
  'regex-unsupported':
    'regex несовместим с RE2 или не проходит isRegexSupported (lookaround, лимит памяти 2 КБ…)',
  'regex-too-long': 'regex слишком длинный (риск превысить 2 КБ после компиляции)',
  'regex-invalid': 'некорректное регулярное выражение',
  'regex-unverified': 'regex не проверен в Chromium (выполните npm run filters:update)',
  'cosmetic-option-in-block': '$elemhide/$generichide допустимы только в исключениях @@',
  'unsupported-elemhide-pattern': 'для $elemhide/$generichide не удалось выделить домен',
  // Скриптлеты
  scriptlet: 'скриптлет: сборка без таблицы скриптлетов uBO (vendor/ubo)',
  'js-injection': 'произвольный JavaScript из списка (#%# без //scriptlet) не выполняется',
  'scriptlet-unknown': 'такого скриптлета нет в uBlock Origin',
  'scriptlet-untrusted': 'trusted-скриптлет разрешён только в списках uBO и AdGuard',
  'scriptlet-own-script': 'на этом сайте работает собственный скрипт расширения (YouTube)',
  'scriptlet-domain-syntax': 'скриптлет с regex или путём вместо домена',
  'invalid-scriptlet': 'некорректная запись скриптлета',
  // Косметические фильтры
  snippet: 'сниппеты #$# (вне рамок проекта)',
  procedural: 'процедурный косметический фильтр',
  'procedural-invalid': 'некорректный процедурный фильтр',
  'procedural-unsupported':
    'процедурный оператор не поддерживается (нужен мир страницы или Shadow DOM)',
  'style-invalid': 'стиль с недопустимыми или некорректными объявлениями (url(), @, скобки…)',
  'generic-procedural': 'стиль или процедурный фильтр без доменов (как и uBO, не применяется)',
  'html-filter': 'HTML-фильтрация ($$, ##^) не поддерживается',
  'adguard-modifier':
    'модификатор AdGuard [$…] не поддерживается (кроме $path и $domain со списком доменов)',
  'cosmetic-domain-syntax': 'косметика с regex- или путём вместо домена (синтаксис uBO)',
  'invalid-selector': 'некорректный CSS-селектор',
  'unsupported-pseudo': 'нестандартный псевдокласс или псевдоэлемент',
  'css-injection': 'внедрение стилей «selector { … }», а не скрытие (вне рамок проекта)',
  'unsafe-selector': 'селектор с символами, опасными для CSS ({, }, комментарии)',
} as const;

export type SkipReason = keyof typeof SKIP_REASONS;

export interface Skip {
  readonly skip: SkipReason;
  /** Уточнение, например имя модификатора — попадает в отчёт как «причина:деталь». */
  readonly detail?: string;
}

export function skip(reason: SkipReason, detail?: string): Skip {
  return detail === undefined ? { skip: reason } : { skip: reason, detail };
}

export function isSkip(value: unknown): value is Skip {
  return typeof value === 'object' && value !== null && 'skip' in value;
}

/** Ключ для статистики: «unsupported-option:csp» или просто «popunder». */
export function skipKey(s: Skip): string {
  return s.detail ? `${s.skip}:${s.detail}` : s.skip;
}
