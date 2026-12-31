// Локальный отчёт JSON Lines. Не открывает браузер и не записывает файлы сборки.
import { once } from 'node:events';
import { parseArgs } from 'node:util';
import { traceDynamicFilters, traceFilters } from './lib/trace-filters.ts';

const { values } = parseArgs({
  options: {
    profile: { type: 'string', default: 'prod' },
    list: { type: 'string' },
    rule: { type: 'string' },
    resource: { type: 'string' },
    page: { type: 'string' },
    dynamic: { type: 'string', multiple: true },
    reason: { type: 'string' },
    help: { type: 'boolean' },
  },
});

const { profile, rule, help, dynamic, ...query } = values;
if (help) {
  console.log(`npm run --silent filters:trace -- [--profile prod|e2e] [--list ID [--rule N]]
                                 [--resource ХОСТ] [--page ХОСТ] [--reason ПРИЧИНА]
По одной строке JSON на исходный фильтр. Номера строк начинаются с 1.
Поиск по явно указанным доменам (включая исключения), без проверки фактической загрузки.
Пример: npm run --silent filters:trace -- --profile e2e --list ublock --rule 1

npm run --silent filters:trace -- --dynamic ХОСТ [--dynamic ХОСТ ...] [--profile prod|e2e] [--list ID] [--rule N]
По строке на ожидаемое правило site.* после визитов в указанном порядке.
Изначально нет запомненных хостов, защита включена. Без --list проверяются все списки,
даже выключенные по умолчанию (enabledByDefault: false).
Профиль браузера не читается. Для проверки сопоставьте rule с getDynamicRules той же сборки.
Пример: npm run --silent filters:trace -- --profile e2e --dynamic www.entitysite.localhost --rule 1000`);
} else {
  if (profile !== 'prod' && profile !== 'e2e') throw new Error('Укажите --profile prod или e2e.');
  const filters = {
    ...query,
    ...(rule === undefined ? {} : { rule: Number(rule) }),
  };
  const entries = dynamic
    ? await traceDynamicFilters(profile, dynamic, filters)
    : await traceFilters(profile, filters);
  // Полный отчёт велик. При медленной записи не копим в памяти ещё и все строки JSON.
  for (const entry of entries) {
    if (!process.stdout.write(JSON.stringify(entry) + '\n')) await once(process.stdout, 'drain');
  }
}
