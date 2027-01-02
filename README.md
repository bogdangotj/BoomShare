# KostylShare

Быстрая передача файлов рядом между Android и Windows. Wi‑Fi, точка доступа или Bluetooth. Без аккаунтов, рекламы и облака.

## Возможности

- **Один Wi‑Fi** — оба устройства в одной сети, самая высокая скорость.
- **Точка доступа** — одно устройство включает хот‑спот, второе подключается к нему.
- **Bluetooth** — Android, RFCOMM. Работает без сети.
- **Подключение по IP** — если широковещательный поиск недоступен.
- **Material You** — цвета обоев на Android, акцент Windows на ПК, светлая и тёмная темы.
- **Обновления с GitHub** — приложение проверяет последний релиз и предлагает скачать новую версию.
- **Подтверждение приёма** — входящий файл не скачивается и не сохраняется на Android и Windows, пока вы не нажмёте «Принять» (через `Expect: 100-continue`). Есть опциональный автоприём в настройках и действия «Принять / Отклонить» прямо в уведомлении на Android.
- **Перетаскивание файлов (Windows)** — drag-and-drop в окно приложения, быстрый выбор нескольких файлов и защита перед запуском исполняемых файлов.
- **Пакетное подтверждение** — при приёме нескольких файлов можно принять или отклонить все сразу.
- **История с поиском** — фильтр по направлению, поиск по имени файла или устройства и удаление отдельных записей.
- **Открытие файлов** — полученный файл открывается из истории или карточки передачи.
- **Фоновая работа на Android** — foreground‑сервис с уведомлением.

## Скачать

Готовые сборки лежат в разделе [Releases](../../releases):

- `KostylShare-<версия>-release.apk` — Android 8.0+ (API 26+), target SDK 37 (Android 17).
- `KostylShare-<версия>-portable.exe` — Windows 10/11 x64, портативная версия.

## Разработка

Нужны Node.js 20+ и npm.

```bash
npm install
npm run dev            # веб‑предпросмотр интерфейса
npm test               # автотесты протокола и утилит
npm run typecheck      # проверка типов TypeScript
npm run electron:start # запуск ПК‑версии
npm run desktop:dist   # сборка portable EXE в release/
```

### Android

Нужны JDK 17+ и Android SDK с платформой `android-37.0` и build‑tools `37.0.0`.

```bash
npm run android:sync
cd android && ./gradlew assembleDebug     # debug APK
cd android && ./gradlew assembleRelease   # release APK
```

Путь к Android SDK задаётся в `android/local.properties` (`sdk.dir=...`) или переменной `ANDROID_HOME`.

## Релизы и CI

Workflow `.github/workflows/release.yml` запускается при пуше тега `v*` (например, `v1.1.0`) или вручную через Actions → Release → Run workflow. Он:

1. собирает `KostylShare-<версия>-release.apk`;
2. собирает `KostylShare-<версия>-portable.exe`;
3. создаёт GitHub Release и прикрепляет оба файла.

### Подпись APK

По умолчанию release APK в CI подписывается debug‑ключом, чтобы его можно было установить. Для своего ключа добавьте секреты репозитория (Settings → Secrets and variables → Actions):

| Секрет | Что это |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | `.keystore` в base64 (`base64 -w0 boomshare-release.keystore`) |
| `ANDROID_KEYSTORE_PASSWORD` | Пароль хранилища |
| `ANDROID_KEY_ALIAS` | Имя ключа |
| `ANDROID_KEY_PASSWORD` | Пароль ключа |

Локально ключ можно положить в `android/app/boomshare-release.keystore` и задать `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. Файл ключа в `.gitignore`.

## Обновления

- **Android**: «Справка» → «Проверить обновления». APK скачивается через DownloadManager, установка — из уведомления.
- **Windows**: «Справка» → «Проверить обновления» → «Скачать» открывает релиз на GitHub. Замените exe новым файлом.

Версия берётся из `package.json` и `android/app/build.gradle` (`versionName`). При выпуске новой версии обновите оба файла и `versionCode`, затем создайте тег.

## Протокол

- HTTP‑приём: `POST /api/upload`, проверка: `GET /api/ping`, порт `47821` (+10 попыток). Получатель спрашивает подтверждение и отвечает `403`, если файл отклонён.
- UDP‑поиск: порт `47820`, запрос `BOOMSHARE_DISCOVER_V1`, ответ `BOOMSHARE_HERE_V1 {json}`.
- Bluetooth: RFCOMM, UUID `8f4d8c4e-6a1b-4c2d-9e3f-5a7b8c9d0e1f`, приветствие `BOOMSHARE_BT_V1`, затем JSON‑заголовок и байты файла.
- Принятые файлы на Android: `Загрузки/KostylShare`. На ПК: папка из настроек (по умолчанию `Загрузки/KostylShare`).

## Структура

```
src/        интерфейс (React + TypeScript, Material You)
electron/   ПК‑версия: окно, IPC, LAN‑сервер
android/    Android‑проект: Capacitor‑плагин, сервис приёма, ресурсы
.github/    CI и workflow релизной сборки
tests/      автотесты backend‑протокола и утилит
```

## Лицензия

MIT

© 2026 Kostyl Studios
