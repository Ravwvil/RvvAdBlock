# RvvAdBlock в Chrome Web Store

**0.1.0 · черновик от 31 декабря 2026 года.** Для установки из поиска и по ссылке
без режима разработчика выберите **Public** и **All regions**. Расширение рассчитано
на настольный Chrome 128+ на macOS, Windows и Linux. Перед отправкой разберите
[два вопроса по встроенным правилам](#проверка-правил-перед-отправкой) и подготовьте
публичную политику конфиденциальности.

## Проверка правил перед отправкой

В режиме «На всех сайтах, кроме белого списка» с исходными настройками фильтров
Chromium регистрирует оба скрипта ниже. При первом запуске с пустым списком сайтов
оба отсутствуют среди зарегистрированных скриптов. Проверка пакета и регистраций
не подтверждает выполнение запросов на реальных сайтах.

1. **Доступ к контенту.** В [uBlock filters](filters/raw/ublock.txt) правило
   `trusted-rpnt` для `solispia.com` содержит замену кода страницы, которая может
   сообщать сайту о завершении просмотра рекламы без самого просмотра. Это риск по
   [правилам о доступе к контенту](https://developer.chrome.com/docs/webstore/program-policies/malicious-and-prohibited).
   До выпуска проверьте, какие замены кода попадают в пакет, и исключите имитацию
   просмотра. То же ограничение учитывайте при проверке обработки видеоплееров.
2. **Передача данных.** Для `airtelxstream.in`, `play.aetv.com` и `play.history.com`
   список AdGuard Base подключает [скрипт Google IMA DAI](vendor/ubo/web_accessible_resources/google-ima-dai.js).
   Для запуска потока он может отправить параметры плеера, включая токен при его
   наличии, на `dai.google.com` или резервный `pubads.g.doubleclick.net`. Запрос
   допускает отправку разрешённых браузером cookie. Проверьте необходимость запросов,
   состав данных и получателей. Если функция останется, отразите её в декларации и
   политике. Подсказка в настройках на обоих языках теперь относится только к
   фоновому скачиванию списков фильтров.

Это оценка рисков до подачи заявки. Решение принимает Google. Внешние списки в
сборке датированы 17 октября 2026 года. При обновлении по
[инструкции](docs/DEVELOPMENT.md#обновление-фильтров) повторите проверку результата.
Не редактируйте снимки в `filters/raw/` и `vendor/` вручную.

## Аккаунт издателя

1. Откройте [панель разработчика](https://chrome.google.com/webstore/devconsole)
   с аккаунтом Google, который планируете сохранить. Примите условия и оплатите
   [разовый регистрационный взнос](https://developer.chrome.com/docs/webstore/register).
   Google [указывает сумму 5 долларов США](https://developer.chrome.com/blog/cws-role-expansion-developer-dashboard).
   Сверьте сумму и доступные способы оплаты в панели. Чтобы сменить почту аккаунта
   разработчика, придётся создать новый аккаунт и перенести расширение.
2. Включите [двухэтапную аутентификацию](https://developer.chrome.com/docs/webstore/program-policies/two-step-verification).
   В [Account](https://developer.chrome.com/docs/webstore/set-up-account) задайте
   отображаемое имя издателя и подтвердите контактную почту для карточки.
3. Укажите [Trader или Non-Trader](https://developer.chrome.com/docs/webstore/program-policies/trader-verification-faq).
   Издатель определяет статус по связи публикации с профессиональной или коммерческой
   деятельностью. Для Trader потребуется проверка сведений об издателе.

## Карточка магазина

Название **RvvAdBlock** и краткое описание берутся из
[русской](_locales/ru/messages.json) и [английской](_locales/en/messages.json)
локализаций по ключам `extName` и `extDescription`. Основной язык — русский.
Рекомендуемая [категория](https://developer.chrome.com/docs/webstore/best-practices) —
**Privacy & Security**. Тексты ниже предназначены для
[Store listing](https://developer.chrome.com/docs/webstore/cws-dashboard-listing).

### Описание на русском

RvvAdBlock блокирует рекламу и рекламные трекеры на сайтах, которые вы выбрали.
Сразу после установки список пуст. Откройте сайт, нажмите на значок RvvAdBlock,
включите «Защита на этом сайте» и нажмите «Перезагрузить».

Чтобы включить защиту везде, откройте настройки и выберите «На всех сайтах, кроме
белого списка». Если страница работает неправильно, отключите защиту для неё и
перезагрузите страницу.

Расширение скрывает рекламные блоки и фильтрует запросы. Если страница открывает
окно с адресом из рекламного фильтра, расширение может его закрыть. Счётчик
показывает блокировки и подмены запросов на текущей странице. Для работы фильтров
расширению нужен доступ к сайтам. Настройки, списки сайтов и часть доменов для
фильтрации хранятся в профиле браузера.
Списки фильтров обновляются вместе с расширением.

### Описание на английском

RvvAdBlock blocks ads and ad trackers on sites you choose. Your list starts empty.
Open a site, click the RvvAdBlock icon, turn on “Protection on this site” and click “Reload”.

To enable protection everywhere, open settings and select “On all sites except the
allowlist”. If a page stops working, turn off protection for that site and reload it.

RvvAdBlock hides ads and filters requests. When a page opens a popup whose address
matches an ad filter, RvvAdBlock can close it. The counter shows blocked and
redirected requests on the current page. These features require access to websites.
Your settings, site lists and some domains used for filtering stay in your browser profile.
Filter lists are updated with the extension.

### Изображения

- [Значок](src/icons/icon-128.png) — PNG 128 × 128. Для карточки проверьте отступы
  по [рекомендациям Google](https://developer.chrome.com/docs/webstore/images).
- Нужен хотя бы один снимок реального интерфейса размером 1280 × 800 или 640 × 400.
  Можно добавить до пяти снимков и локализовать их. Покажите выбор режима и включение
  защиты на сайте. Используйте чистый профиль без личных доменов.
  Если на снимке видна подсказка о загрузке фильтров, переснимите её с актуальным текстом.
- Промоизображения 440 × 280 и 1400 × 560 и видео необязательны.

## Конфиденциальность

Для [Privacy practices](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy)
укажите единственное назначение — блокировка рекламы и рекламных трекеров.
В [пакет Manifest V3](https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements)
входят код и фильтры. Расширение не загружает обновления списков или исполняемый
код при работе. Запрос данных для плеера отдельно описан выше.

### Обоснования разрешений для модератора

| Поле                    | Обоснование                                                                                                                                           |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Single purpose          | Block ads and advertising trackers on sites where the user enables protection.                                                                        |
| `declarativeNetRequest` | Apply bundled rules to block ad and tracker requests, redirect ad resources to local substitutes and respect site exclusions.                         |
| `storage`               | Keep settings, site lists and a limited set of matching hosts in the browser profile. Keep the closed ad popup log in session memory.                 |
| `scripting`             | Insert styles and bundled scripts to hide ads and filter ads in players. Check the last clicked link to avoid closing a tab the user requested.       |
| `activeTab`             | When the user opens the popup, read rule matches for the current tab to show blocked and redirected request counts.                                   |
| `http://*/*`            | Apply protection to any HTTP site the user chooses, including embedded frames. Read the site address to respect exceptions and identify ad popups.    |
| `https://*/*`           | Apply the same filtering to HTTPS pages and embedded frames. Users can enable all sites with exceptions, so the set of sites is not known in advance. |

### Данные и ссылка на политику

Опубликуйте [политику конфиденциальности](https://developer.chrome.com/docs/webstore/program-policies/privacy)
по постоянному адресу, который открывается без входа. Укажите его в панели и
дайте ссылку с главной страницы проекта. Включите заявление о соблюдении
[Limited Use](https://developer.chrome.com/docs/webstore/program-policies/limited-use).
[Google требует раскрывать и локальную обработку](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq).
Перед подтверждением деклараций сверьте поля с итоговым ZIP.

- **Web history.** Расширение сопоставляет адреса с правилами. Списки сайтов и
  настройки можно менять и экспортировать в JSON. В профиле сохраняется до 500 записей
  с именами хостов для сетевых правил и ещё до 500 для скриптлетов. В памяти до конца
  сеанса хранится до 100 записей о закрытых рекламных окнах с доменами и номером вкладки.
  В инкогнито расширение не пополняет этот журнал и не запоминает хосты автоматически.
- **User activity.** При включённой блокировке всплывающих окон в памяти защищённой
  страницы остаются время последнего нажатия и адрес выбранной ссылки. Это помогает
  сохранить вкладку, которую пользователь открыл сам.
- **Website content.** Фильтры сопоставляют элементы и текст страницы с правилами,
  обрабатывают данные плееров. Отдельные скриптлеты могут читать и менять доступные
  странице cookie и веб-хранилище. Отдельно оцените **Authentication information**
  для параметров запросов плеера.
- Опишите получателей, сроки хранения, удаление данных и канал для вопросов.
  Телеметрии и облачной синхронизации настроек в проекте нет. Проверьте соответствие
  условиям об отсутствии продажи, постороннего использования и оценки кредитоспособности.

## Отправка и обновления

1. [Соберите пакет](docs/DEVELOPMENT.md#упаковка) командой `npm run package`,
   выполните `npm run check`. Проверьте версию, `manifest.json` в корне ZIP,
   отсутствие служебных файлов и [лицензии](licenses/ATTRIBUTION.md).
   Для распространения по [GPLv3, пункт 6(d)](https://spdx.org/licenses/GPL-3.0-or-later.html)
   обеспечьте бесплатный доступ к полным исходникам именно этой сборки. Например,
   дайте в карточке ссылку на соответствующий тег открытого репозитория со списками
   и инструкцией по сборке. Проверьте, что ссылка открывается без авторизации.
2. В панели выберите **Add new item** и загрузите `artifacts/rvvadblock-<версия>.zip`.
   Заполните карточку и раздел конфиденциальности. В
   [Distribution](https://developer.chrome.com/docs/webstore/cws-dashboard-distribution)
   выберите **Public → All regions** без исключений. Вариант **Unlisted** разрешает
   установку по ссылке, но скрывает карточку из поиска.
3. Предлагаемый текст для **Test instructions** — «No sign-in required. The protected
   site list starts empty. Open a regular web page with ads, click RvvAdBlock,
   enable Protection on this site and select Reload. Reopen the popup to check
   the protection status and request count. Disable protection and reload to compare.»
4. По решению издателя нажмите [Submit for Review](https://developer.chrome.com/docs/webstore/publish).
   Для ручного выпуска отключите автоматическую публикацию. После одобрения на выпуск
   останется 30 дней. [Проверка](https://developer.chrome.com/docs/webstore/review-process)
   обычно занимает несколько дней, иногда несколько недель. Широкий доступ к сайтам
   может увеличить срок.
5. Для [обновления](https://developer.chrome.com/docs/webstore/update) повысьте
   версию, загрузите новый ZIP в **Package** той же карточки и отправьте на проверку.
   Встроенные списки поступают к пользователям вместе с обновлением расширения.

## Изменения до публикации

31 декабря 2026 года в исходниках 0.1.0 ускорен повторный подбор общих стилей,
исправлена потеря следующего адреса при быстром вводе сайтов и уточнена подсказка
о списках. Разрешения и состав фильтров прежние. Для отправки соберите ZIP заново.
