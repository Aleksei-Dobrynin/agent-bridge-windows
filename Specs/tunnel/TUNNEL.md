---
title: "Интернет-туннель claude-tunnel (Rust, iroh p2p)"
level: L2
type: architecture
stack: tunnel
parent: ../bridge/BRIDGE_CORE.md
related: [../bridge/modules/NETWORK_DISCOVERY.md, ../bridge/modules/INSTALLER_RELEASE.md, ../android/ANDROID_CORE.md, ../shared/SECURITY_MODEL.md]
sources:
  - tunnel/src/main.rs
  - tunnel/Cargo.toml
  - tools/release.ps1
  - bridge/server.js
  - android/app/src/main/java/com/q/claudebridge/BridgeService.java
  - android/app/build.gradle
  - ARCHITECTURE.md
  - docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md
status: draft
updated: 2026-12-10
last-reviewed: 2026-11-05
---

# Интернет-туннель `claude-tunnel`

> **Когда читать:** когда трогаешь `tunnel/src/main.rs`, `tunnel/Cargo.toml`, сборку туннеля или то, как мост
> (`listen`) и телефон (`id`, `connect`) его запускают. Родитель: [`../bridge/BRIDGE_CORE.md`](../bridge/BRIDGE_CORE.md) · стек: `tunnel`.

Сайдкар на Rust (`iroh 1.0.2`, QUIC, ALPN `claude-bridge/1`): один бинарь, три подкоманды. На ПК —
`bridge\bin\claude-tunnel.exe listen` (запускает мост при включённом интернет-доступе), на телефоне —
`libclaudetunnel.so` (`id` и `connect`, запускает `BridgeService` как обычный процесс). Туннель лишь
перекачивает байты: внутри идёт тот же TLS моста с пиннингом отпечатка. Вне LAN путь идёт напрямую или через
relay/discovery n0.

## 2. Правила

> **Правило.** Машиночитаемый вывод — только однострочный JSON в stdout через `emit` (`ready`, `conn`, `path`,
> `close`, `id`, `error`); всё человекочитаемое и отладка — в stderr.
> **Почему.** Мост и `BridgeService` разбирают stdout построчно как JSON (ARCHITECTURE §7.3); мусор в stdout
> ломает протокол, а stderr мост игнорирует.
> ✅ `emit(json!({"event":"conn", …}))` / `eprintln!(…)` — ❌ `println!("listening…")`.
> **Эталон:** `tunnel/src/main.rs:83-87`, `bridge/server.js:753-776`.

> **Правило.** Порт локального слушателя `connect` брать только из события `ready` (не задавать фиксированный,
> не угадывать): на одном ПК может быть несколько клиентов, а `--listen 127.0.0.1:0` выбирает свободный порт.
> **Почему.** Фиксированный порт конфликтует и раскрывает клиента другим процессам; `ready` — единственный
> машиночитаемый источник (`tunnel/src/main.rs:593`).
> ✅ `startTunnel()` ждёт `ready{port}` — ❌ `--listen 127.0.0.1:8780`.
> **Эталон:** `bridge/lib/remote-tunnel.js:19`, `tunnel/src/main.rs:593`.

> **Правило.** `listen` — fail-closed: без `--allow-file` и без явного `--allow-any` отказ стартовать;
> авторизация `node_allowed` — при установке соединения **и** на каждый новый bi-stream; отсутствующий или
> нечитаемый allow-file = никого. Мост всегда передаёт `--allow-file`.
> **Почему.** Иначе любой узел интернета попадал бы на порт моста, дающий сетевое доверие (ARCHITECTURE §4.3);
> отозванный мостом узел (переписанный файл) не должен открывать новые потоки.
> ✅ `--allow-file certs\tunnel-allow.txt` — ❌ `--allow-any` из моста; кэшировать allowlist в памяти.
> **Эталон:** `tunnel/src/main.rs:387-391`, `tunnel/src/main.rs:130-141`, `tunnel/src/main.rs:445-465`, `bridge/server.js:744-749`.

> **Правило.** Постоянный ключ — только `load_or_create_secret`: существующий файл открывается **один раз**
> (Windows — `FILE_FLAG_OPEN_REPARSE_POINT` и отказ, если это reparse point/симлинк или не обычный файл, без
> `chmod` — защита ACL профиля; unix/Android — `O_NOFOLLOW`, все операции по fd, права шире `0600` ужесточаются
> `fchmod`, не удалось — отказ); новый — `create_new` (на unix `0600`); формат — 32 сырых байта или 64 hex.
> **Почему.** Кража ключа = кража p2p-личности (NodeId в allowlist); P-4 (ветка `cfg(windows)`, D-8 — ACL вместо POSIX-прав).
> ✅ платформенный код — функция под `#[cfg(windows)]`/`#[cfg(unix)]` с одинаковой сигнатурой — ❌ открывать путь повторно по имени.
> **Эталон:** `tunnel/src/main.rs:181-208`, `tunnel/src/main.rs:152-175`, `tunnel/src/main.rs:212-223`, `tunnel/src/main.rs:225-268`.

| # | Правило | Почему | ❌ / ✅ | Эталон |
|---|---------|--------|--------|--------|
| 1 | Лимиты `listen`: `MAX_CONNS = 32` и `MAX_STREAMS_PER_CONN = 64` через `try_acquire_owned` (избыток отбрасывается), таймаут рукопожатия 5 с | Анти-амплификация; slow-loris держал бы слот соединения | ❌ `acquire().await` (очередь) — ✅ `try_acquire_owned` | `tunnel/src/main.rs:33-34`, `tunnel/src/main.rs:418-442`, `tunnel/src/main.rs:467-474` |
| 2 | `listen` печатает `ready{ticket, node_id}` только после `endpoint.online()` | Ticket должен быть полным (relays/discovery) — его отдаёт телефону мост | ❌ `ready` сразу после `bind` | `tunnel/src/main.rs:400-408` |
| 3 | `id` печатает `endpoint.id()` того же ключа, что использует `connect` | Короткий путь из публичного ключа расходился с `endpoint.id()` на Android (ARCHITECTURE §4.1) | ❌ id из `secret.public()` — ✅ `bind()` + `endpoint.id()` | `tunnel/src/main.rs:115-124` |
| 4 | `connect`: одно общее iroh-соединение (`ensure_conn`), переподключение 1 с ×2 до 15 с, dial — таймаут 20 с, никогда не сдаётся; на TCP-клиента — `open_bi` до 5 попыток с инвалидацией мёртвого соединения | ARCHITECTURE §4.4: телефон вне LAN должен сам восстанавливать путь | ❌ новое iroh-соединение на каждый TCP — ✅ `ensure_conn` + `invalidate_conn` | `tunnel/src/main.rs:516-564`, `tunnel/src/main.rs:613-633` |
| 5 | `pump`: `tokio::io::copy` в обе стороны; TCP EOF → `finish()` + `stopped().await`; EOF потока → `shutdown` записи TCP | Без `stopped()` хвост данных теряется при закрытии | ❌ `drop(send)` после копирования | `tunnel/src/main.rs:355-372` |
| 6 | ALPN `claude-bridge/1` один для обеих сторон; ПК- и Android-бинарь собираются из одного исходника | Несовпадение ALPN = нет соединения | ❌ менять ALPN в одной сборке | `tunnel/src/main.rs:29` |
| 7 | Сборка — только `cargo build --release --locked` (`Cargo.lock` не менять без решения); профиль release `opt-level="z"`, `lto`, `strip`, `codegen-units=1`; `libc` — только для `cfg(unix)` | P-8 (воспроизводимые бинари с SHA-256), задача 9 (сборка без правок исходников и `Cargo.lock`) | ❌ `cargo build` без `--locked`, новая зависимость без решения — ✅ `tools/release.ps1` | `tunnel/Cargo.toml:21-28`, `tools/release.ps1:57`, `tools/release.ps1:83` |
| 8 | Android-цель — `aarch64-linux-android` через `clang.exe` NDK `28.2.13676358` с `--target=aarch64-linux-android26` (компилятор C и компоновщик), без `.cmd`-обёрток NDK | Задача 9: проверенная схема; `.cmd`-обёртки упираются в предел длины командной строки | ❌ `aarch64-linux-android26-clang.cmd` — ✅ переменные `CC_*`/`CARGO_TARGET_*` из `release.ps1` | `tools/release.ps1:71-83` |

## 3. Переиспользуемое (обязан использовать)

| Компонент | Где | Когда |
|---|---|---|
| `emit` | `tunnel/src/main.rs:83` | любой статус для родительского процесса |
| `node_allowed` | `tunnel/src/main.rs:130` | любая проверка удалённого узла |
| `load_or_create_secret` | `tunnel/src/main.rs:225` | любой доступ к ключу p2p-личности |
| `pump` | `tunnel/src/main.rs:355` | перекачка TCP ↔ bi-stream |
| `monitor_paths` / `classify_paths` (`direct`/`relay`/`mixed`, RTT) | `tunnel/src/main.rs:284`, `tunnel/src/main.rs:329` | события `path` (телефон показывает тип связи) |
| `tools/release.ps1` | `tools/release.ps1:54-93` | сборка обоих бинарей |

## 4. Эталонные реализации (связь с мостом и телефоном)

| Сторона | Как запускается | Эталон |
|---|---|---|
| Мост (ПК) | `claude-tunnel.exe listen --target 127.0.0.1:<port+2> --secret-file <данные>\certs\iroh.key --allow-file <данные>\certs\tunnel-allow.txt`; перед стартом `taskkill /IM`, рестарт через 3 с, `kill` при выходе моста; события → `internet{ticket,nodeId,peers}` клиентам | `bridge/server.js:741-785` |
| Отзыв устройства | мост переписывает allow-file и **перезапускает** туннель — живое iroh-соединение само не рвётся | `bridge/server.js:252`, `bridge/server.js:262` |
| Телефон: NodeId | `libclaudetunnel.so id --secret-file files/iroh_phone.key` → `registerNode` по LAN в allowlist | `android/app/src/main/java/com/q/claudebridge/BridgeService.java:720-721` |
| Телефон: туннель | `connect --ticket=<ticket> --listen 127.0.0.1:0 --secret-file …` (ticket — из `/pair` или сообщения `internet`) | `android/app/src/main/java/com/q/claudebridge/BridgeService.java:776-778` |
| ПК-клиент (домашний ноутбук) | Сначала LAN (`wss://<host>:<port>/ws` с токеном устройства, оттуда же свежий ticket через `{type:'internet'}`); вне LAN — `claude-tunnel.exe connect --ticket=<ticket> --listen 127.0.0.1:0 --secret-file <данные>\remote\iroh.key`, порт — **только** из `{"event":"ready","port"}`; NodeId уходит в `/pair` (`nodeId`) и сразу попадает в allowlist | `bridge/lib/client-session.js:118`, `bridge/lib/remote-tunnel.js:19` |
| Упаковка `.so` | `jniLibs/arm64-v8a`, `useLegacyPackaging = true` (для exec библиотека распаковывается) | `android/app/build.gradle:48-53` |

Где лежат бинари (не в git): `bridge\bin\claude-tunnel.exe` (`.gitignore`: `bridge/bin/`),
`android/app/src/main/jniLibs/arm64-v8a/libclaudetunnel.so` (`.gitignore`: `android/app/src/main/jniLibs/`),
`dist\` (релиз). Нет бинаря на ПК — интернет-доступ недоступен (`internet.available:false`); нет `.so` в APK —
телефон работает только по LAN. Подробнее о мостовой стороне — [`../bridge/modules/NETWORK_DISCOVERY.md`](../bridge/modules/NETWORK_DISCOVERY.md).

## 5. Текущее состояние / долг

- **На реальном телефоне не запускался:** `.so` собрана 2026-10-31 (NDK `28.2.13676358`, ELF64 AArch64, SHA-256
  `9361f220…e96`), входит в debug-APK, но `id`/`connect` на устройстве не проверены (ARCHITECTURE §12, inventory P-8/задача 9).
- `run_id` на Android может залогировать в фоновой задаче discovery панику «android context» — не фатально,
  id выводится до выхода (комментарий `tunnel/src/main.rs:110-114`).
- Тестов на Rust нет (`#[test]` в `main.rs` отсутствует); мост в тестах сайдкар не запускает
  (`bridge/test/server-net.test.js:93`); в источниках зафиксирована только сборка обоих бинарей.
- Doc-комментарии clap «created 0600 if missing» (`tunnel/src/main.rs:50`, `tunnel/src/main.rs:76`) верны только
  для unix: на Windows права не ставятся (ACL профиля).
- `--allow-any` (обслуживать любой узел) существует в CLI; мост его не использует.
- L-3 / L-4 (DoS туннеля) — сознательно не исправляются (P-10, низкий риск при D-8).
- Метаданные трафика вне LAN видит оператор relay/discovery n0 (финальное ревью I-2, README).

## 6. Open Questions

- Необсуждённых вопросов по туннелю в источниках не зафиксировано.

## 7. Навигация

> ⬆ Родитель: [`../bridge/BRIDGE_CORE.md`](../bridge/BRIDGE_CORE.md)
> ↔ Related: [`../bridge/modules/NETWORK_DISCOVERY.md`](../bridge/modules/NETWORK_DISCOVERY.md), [`../bridge/modules/INSTALLER_RELEASE.md`](../bridge/modules/INSTALLER_RELEASE.md), [`../android/ANDROID_CORE.md`](../android/ANDROID_CORE.md), [`../shared/SECURITY_MODEL.md`](../shared/SECURITY_MODEL.md)
> 📎 Pointers: `ARCHITECTURE.md §4` (подкоманды, ключ, listen, connect), `§7.3`, `§9.2`, `§10`, `§12`;
> inventory P-4 (туннель под Windows), P-8 + «Статус реализации» (задача 9), P-10; `docs/superpowers/plans/2026-10-31-distribution.md` (задача 9)
