# Источники RvvAdBlock

Расширение включает производные правила из перечисленных ниже списков.
Скрипт `npm run filters:update` загружает исходники и раскрывает директивы
`!#include`. При сборке остаются ветви `!#if` для Chromium MV3.
Конвертер создаёт сетевые правила `chrome.declarativeNetRequest`, CSS, таблицы
процедурных фильтров, вызовов скриптлетов и всплывающих окон `$popup`.
Неподдерживаемые конструкции, включая `$replace` и HTML-фильтры, пропускаются.
Производные правила распространяются на условиях лицензий исходных списков.

В репозитории текст GNU GPL v3 находится в [LICENSE](../LICENSE).
В пакете расширения он доступен под именем `licenses/GPL-3.0.txt`.
Полный перечень лицензий можно открыть в настройках в разделе «О расширении».

## EasyList

- Авторы: The EasyList authors — <https://easylist.to/>
- Источник: <https://easylist.to/easylist/easylist.txt>
- Лицензия: GNU GPL v3 или более поздняя **либо** Creative Commons Attribution-ShareAlike 3.0
  Unported или более поздняя (по выбору) — <https://easylist.to/pages/licence.html>.
  Тексты: [GNU GPL v3](../LICENSE), [CC-BY-SA-3.0.txt](CC-BY-SA-3.0.txt).

## EasyPrivacy

- Авторы: The EasyList authors — <https://easylist.to/>
- Источник: <https://easylist.to/easylist/easyprivacy.txt>
- Лицензия: как у EasyList (GPLv3+ или CC BY-SA 3.0+).
  Тексты: [GNU GPL v3](../LICENSE), [CC-BY-SA-3.0.txt](CC-BY-SA-3.0.txt).

## RU AdList

- Источник: <https://easylist-downloads.adblockplus.org/ruadlist.txt>
  (прежний адрес `advblock.txt` перенаправляет сюда), репозиторий <https://github.com/easylist/ruadlist>,
  форум <https://forums.lanik.us/viewforum.php?f=102>
- Лицензия: Creative Commons Attribution 3.0 Unported — <https://creativecommons.org/licenses/by/3.0/>.
  Текст: [CC-BY-3.0.txt](CC-BY-3.0.txt).
- Из заголовка списка:
  > Дополнительный региональный фильтр RU AdList к фильтру EasyList.
  > Проект создал Akuma (DemonSat) на основе списка фильтров denis-ovs.narod.ru.
  > Список содержит фрагменты списков MORPEH'а и Fanboy'я, результаты изучения
  > содержимого подписки UA-IX Banlist и некоторые правила из
  > Reek's Anti-Adblock Killer (https://github.com/reek/anti-adblock-killer).
  > В разное время над списком фильтров работали: denis-ovs, Akuma, Radik245.
  > На данный момент над списком работают Lain_13 и dimisa.

## AdGuard Russian filter

- Авторы: AdGuard Team и участники проекта AdguardFilters — <https://github.com/AdguardTeam/AdguardFilters>
- Источник: <https://filters.adtidy.org/extension/chromium-mv3/filters/1.txt> (сборка списка для
  Chromium MV3)
- Лицензия: GNU GPL v3 — <https://github.com/AdguardTeam/AdguardFilters/blob/master/LICENSE>.
  Текст: [GNU GPL v3](../LICENSE).

## uBlock filters

- Авторы: Raymond Hill (gorhill) и участники проекта uAssets — <https://github.com/uBlockOrigin/uAssets>
- Источник: <https://ublockorigin.github.io/uAssets/filters/filters.txt> вместе с включаемыми через
  `!#include` файлами из того же каталога (`filters-general.txt`, `filters-2020.txt` …
  `filters-2026.txt`, `ubo-link-shorteners.txt`); их полный перечень — в
  `filters/raw/ublock.meta.json`.
- Лицензия: GNU GPL v3 — <https://github.com/uBlockOrigin/uAssets/blob/master/LICENSE>.
  Текст: [GNU GPL v3](../LICENSE).

## uBlock filters – Quick fixes

- Авторы и лицензия — как у uBlock filters.
- Источник: <https://ublockorigin.github.io/uAssets/filters/quick-fixes.txt>

## uBlock filters – Unbreak

- Авторы и лицензия — как у uBlock filters.
- Источник: <https://ublockorigin.github.io/uAssets/filters/unbreak.txt>

## uBlock filters – Privacy

- Авторы и лицензия — как у uBlock filters.
- Источник: <https://ublockorigin.github.io/uAssets/filters/privacy.txt> вместе с включаемым через
  `!#include` файлом (перечень — в `filters/raw/ublockprivacy.meta.json`).

## RU AdList: Counters

- Источник: <https://easylist-downloads.adblockplus.org/cntblock.txt>, форум
  <https://forums.lanik.us/viewforum.php?f=102>
- Лицензия: Creative Commons Attribution 3.0 Unported — <https://creativecommons.org/licenses/by/3.0/>.
  Текст: [CC-BY-3.0.txt](CC-BY-3.0.txt).
- Из заголовка списка:
  > Дополнительный список фильтров RU Adlist: Counters
  > Проект создан DemonSat'ом на основе списка от denis-ovs(denis-ovs.narod.ru).
  > Включает фрагменты списков от Александра Михалкина и Алексея Солохина,
  > а также использованы фрагменты списка fanboy-я и EasyPrivacy
  > На данный момент над списком работают Lain_13 и dimisa.

## AdGuard Base, Tracking Protection, URL Tracking, Mobile Ads

- Авторы: AdGuard Team и участники проекта AdguardFilters — <https://github.com/AdguardTeam/AdguardFilters>
- Источники (сборки списков для Chromium MV3):
  - AdGuard Base filter — <https://filters.adtidy.org/extension/chromium-mv3/filters/2.txt>;
  - AdGuard Tracking Protection filter — <https://filters.adtidy.org/extension/chromium-mv3/filters/3.txt>;
  - AdGuard Mobile Ads filter — <https://filters.adtidy.org/extension/chromium-mv3/filters/11.txt>;
  - AdGuard URL Tracking filter — <https://filters.adtidy.org/extension/chromium-mv3/filters/17.txt>.
- Лицензия: GNU GPL v3 — <https://github.com/AdguardTeam/AdguardFilters/blob/master/LICENSE>.
  Текст: [GNU GPL v3](../LICENSE).

## Собственный список RvvAdBlock

Несколько правил написаны в самом проекте (`filters/custom/rvvadblock.txt`) и распространяются
на условиях лицензии расширения — GNU GPL v3 или более поздней. Они закрывают то, чего ещё нет
в перечисленных списках. При появлении правила в основном списке свою копию убирают.

## Не включены

- **Peter Lowe's list** (<https://pgl.yoyo.org/adservers/>): его лицензия McRae General Public
  License (version 4.r53) запрещает распространение и использование, «которое может принести кому-либо
  деньги». Это несовместимо с GPL-3.0 пакета, поэтому список в сборку не входит.

## Код uBlock Origin: заглушки и скриптлеты

- Авторы: Raymond Hill (gorhill) и участники проекта uBlock Origin — <https://github.com/gorhill/uBlock>
- Лицензия: GNU GPL v3 или более поздняя — <https://github.com/gorhill/uBlock/blob/master/LICENSE.txt>.
  Текст: [GNU GPL v3](../LICENSE).
- Исходники в `vendor/ubo/` сохранены без изменений. Версия и SHA-256 каждого файла приведены в `vendor/ubo/meta.json`. Сборка использует следующие материалы.
  - заглушки для `$redirect` из `src/web_accessible_resources/` (в пакете — `web_accessible_resources/`):
    пустые скрипты, VAST/VMAP, картинки, аудио и видео, имитации SDK Google IMA, GPT, AdSense,
    Google Analytics и др.;
  - таблица имён заглушек и их псевдонимов `src/js/redirect-resources.js`;
  - модули скриптлетов `src/js/resources/` и их зависимости `arglist-parser.js`, `jsonpath.js`,
    `urlskip.js`.

## Код AdGuard Scriptlets: скриптлеты, которых нет в uBlock Origin

- Авторы: AdGuard Software Ltd. и участники проекта — <https://github.com/AdguardTeam/Scriptlets>
- Лицензия: GNU GPL v3 — <https://github.com/AdguardTeam/Scriptlets/blob/master/LICENSE>.
  Текст: [GNU GPL v3](../LICENSE).
- Исходники в `vendor/adguard/` сохранены без изменений. Версия и SHA-256 приведены в
  `vendor/adguard/meta.json`. В пакет включены функции скриптлетов из `src/scriptlets/` и их
  вспомогательные функции из `src/helpers/` — только те, которые нужны правилам списков и которых
  нет в uBlock Origin (`prevent-element-src-loading`, `hide-in-shadow-dom`, `trusted-json-set` и
  др.). В пакете они лежат внутри бандлов `scriptlets/<список>/…`; источник кода назван в первой
  строке каждого бандла.

## Список публичных суффиксов

- Авторы: Mozilla Foundation и участники проекта Public Suffix List — <https://publicsuffix.org/>
- Источник: <https://publicsuffix.org/list/public_suffix_list.dat>
- Лицензия: Mozilla Public License 2.0 — <https://mozilla.org/MPL/2.0/>.
  Текст: [MPL-2.0.txt](MPL-2.0.txt).
- Исходный файл лежит в репозитории **без изменений** (`vendor/psl/public_suffix_list.dat`, версия и
  sha256 — в `vendor/psl/meta.json`). В пакет входит производный от него `psl.json`: правила из
  нескольких меток, шаблоны `*.x` и исключения `!x`, переведённые в punycode; комментарии и
  правила из одной метки удалены. По списку расширение определяет, где в адресе кончается сайт и
  начинается суффикс (`co.uk`, `github.io`), — для фильтров с доменами вида `site.*` и для
  условия «чужой сайт» у всплывающих окон.

## Скрипт для YouTube

Логика встроенного скрипта для YouTube (`src/youtube/`, в пакете — `youtube.js`) перенесена в
TypeScript из правил uBlock Origin для YouTube в списках uBlock filters и uBlock filters – Quick fixes
(сентябрь и октябрь 2026): `set`, `json-prune`, `trusted-replace-fetch-response`,
`trusted-replace-xhr-response`, `json-prune-xhr-response`, `nano-stb`, `rmnt`,
`trusted-prevent-dom-bypass`, `trusted-edit-inbound-object` и `rpnt` для скрипта `serverContract`.
Авторы правил — Raymond Hill и участники проекта uAssets, лицензия — GNU GPL v3
(<https://github.com/uBlockOrigin/uAssets/blob/master/LICENSE>). Эти файлы распространяются по
GPL v3.
