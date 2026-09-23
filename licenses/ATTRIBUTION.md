# Атрибуция списков фильтров

RvvAdBlock включает правила, полученные из перечисленных ниже списков фильтров.
Списки скачиваются на этапе сборки (`npm run filters:update`) и **изменяются**: их фильтры
конвертируются в формат правил `chrome.declarativeNetRequest` и в CSS для скрытия элементов,
а фильтры, которые не поддерживаются (scriptlets, процедурные фильтры, `$popup`, `$csp`,
`$redirect` и т. п.), удаляются. Производные правила распространяются на условиях лицензий
исходных списков.

## EasyList

- Авторы: The EasyList authors — <https://easylist.to/>
- Источник: <https://easylist.to/easylist/easylist.txt>
- Лицензия: GNU GPL v3 или более поздняя **либо** Creative Commons Attribution-ShareAlike 3.0
  Unported или более поздняя (по выбору) — <https://easylist.to/pages/licence.html>.
  Тексты: [GPL-3.0.txt](GPL-3.0.txt), [CC-BY-SA-3.0.txt](CC-BY-SA-3.0.txt).

## EasyPrivacy

- Авторы: The EasyList authors — <https://easylist.to/>
- Источник: <https://easylist.to/easylist/easyprivacy.txt>
- Лицензия: как у EasyList (GPLv3+ или CC BY-SA 3.0+).
  Тексты: [GPL-3.0.txt](GPL-3.0.txt), [CC-BY-SA-3.0.txt](CC-BY-SA-3.0.txt).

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
