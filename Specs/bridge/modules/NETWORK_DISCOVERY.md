---
title: "Модуль сети и обнаружения (LAN-адрес, mDNS, UDP-маяк, брандмауэр, интернет-доступ)"
level: L3
type: module
stack: bridge
parent: ../BRIDGE_CORE.md
related: [../../shared/SECURITY_MODEL.md, ./AUTH_PAIRING.md, ./INSTALLER_RELEASE.md, ../../tunnel/TUNNEL.md]
sources:
  - bridge/lib/lan.js
  - bridge/lib/mdns.js
  - bridge/server.js
  - bridge/tools/firewall.ps1
  - bridge/tools/install-lib.ps1
  - ARCHITECTURE.md
  - docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md
status: draft
updated: 2026-12-15
last-reviewed: 2026-12-15
---

# Модуль сети и обнаружения

> **Когда читать:** когда трогаешь выбор адреса для прослушивания, `host` в конфиге, mDNS, UDP-маяк,
> правила брандмауэра или включение/выключение интернет-доступа (сайдкар `claude-tunnel`).
> Родитель: [`../BRIDGE_CORE.md`](../BRIDGE_CORE.md) · стек: `bridge`.

Мост живёт в офисной сети с коллегами (P-7): он слушает **только** `127.0.0.1` и один частный LAN-адрес,
объявляет себя без имени ПК (mDNS, маяк), а вне LAN доступен лишь через p2p-туннель iroh с allowlist
сопряжённых устройств. Порты: `port` (8790) — HTTPS/WSS, `port+1` — UDP-маяк, `port+2` — loopback-вход туннеля.

## 2. Правила

> **Правило.** В режиме `host:"auto"` (по умолчанию) мост слушает `127.0.0.1` всегда и LAN-адрес из
> `pickLanAddress`: только частный IPv4 (RFC 1918), физический адаптер раньше виртуального/VPN (по имени);
> публичные и CGNAT-адреса не берутся никогда; частного нет → `127.0.0.1`, то есть «LAN нет». Не `0.0.0.0`.
> **Почему.** P-7 (L-11: не виден из прочих сетей ПК), D-17 (Radmin `26.x` выбирался вместо Wi-Fi), финальное
> ревью m-5 (публичный/CGNAT-адрес нельзя слушать и показывать в QR).
> ✅ новый тип виртуального адаптера — в `VIRTUAL_NAME` + кейс в `lan.test.js` — ❌ «запасной» публичный адрес.
> **Эталон:** `bridge/lib/lan.js:21-33`, `bridge/lib/lan.js:8`, `bridge/server.js:1056-1064`.

| # | Правило | Почему | ❌ / ✅ | Эталон |
|---|---------|--------|--------|--------|
| 1 | LAN-адрес перепроверяется каждые 15 с (`repickLan`): появился — начать слушать и переобъявить mDNS; сменился/пропал — закрыть старый сервер; без LAN — громкое предупреждение | D-18.3: автозапуск при входе раньше, чем поднимаются Wi-Fi/DHCP | ❌ выбирать адрес один раз при старте — ✅ `setInterval(repickLan, LAN_REPICK_MS)` | `bridge/server.js:1147-1162`, `bridge/server.js:1629-1632` |
| 2 | QR и mDNS используют только `advertisedHost()` — адрес, который реально слушается; нет LAN → `pairinfo` получает ошибку «нет LAN-адреса» **до** запроса подтверждения на телефоне | D-18.3: QR с `127.0.0.1` бесполезен; телефон не беспокоить зря | ❌ QR с `127.0.0.1`/`0.0.0.0` — ✅ `noLanError(ws)` | `bridge/server.js:1107-1113`, `bridge/server.js:1504`, `bridge/server.js:1294` |
| 3 | Явный `host` в конфиге: слушается он и loopback владельца (кроме `0.0.0.0`/`127.0.0.1` — только они) | P-7 сохраняет ручную настройку; владелец всегда подключается к `127.0.0.1` | ❌ убирать loopback — ✅ `FIXED_HOSTS` | `bridge/server.js:1067-1068` |
| 4 | Побочные эффекты (маяк, туннель с `taskkill`, mDNS, keeper'ы) — только после того, как заняты **все** основные порты | Повторный запуск из Планировщика выходит по `EADDRINUSE`, не тронув работающий экземпляр (ARCHITECTURE §3.2) | ❌ `beacon.bind` до `listen` — ✅ `onListening()` | `bridge/server.js:1614-1626` |

> **Правило.** mDNS — только через `lib/mdns.js` `publish`: имя хоста `claude-bridge-<fp8>.local`, A-запись —
> только слушаемый адрес (`restrictRecords` подменяет `service.records()`), без AAAA (`disableIPv6`), TXT `fp`;
> без LAN-адреса не публиковать (`shouldPublish`); ошибки сокета mDNS не роняют мост; в тестовом режиме mDNS нет.
> **Почему.** D-18.1: `bonjour-service` по умолчанию публикует `os.hostname()` и адреса всех адаптеров (VPN, vEthernet);
> P-7 — не раскрывать имя ПК коллегам.
> ✅ `MDNS.publish({ listenHost, name, port, fingerprint, onError })` — ❌ `new Bonjour().publish(...)` напрямую.
> **Эталон:** `bridge/lib/mdns.js:24-33`, `bridge/lib/mdns.js:36-54`, `bridge/lib/mdns.js:57-66`, `bridge/server.js:1164-1183`.

> **Правило.** UDP-маяк (`port+1`): на `CLAUDE_BRIDGE?` отвечать unicast `{claudeBridge:true, port, fp}` —
> **без имени ПК**; отвечать только частным источникам (`isPrivateAddr`); сокет без `reuseAddr`.
> **Почему.** P-7: имя ПК видел бы любой, кто шлёт broadcast; маяк не должен быть рефлектором наружу;
> без `reuseAddr` второй процесс не перехватит запросы обнаружения.
> ✅ `fp` — публичный отпечаток (телефон узнаёт свой ПК) — ❌ добавлять `hostname`/`os.userInfo()` в ответ.
> **Эталон:** `bridge/server.js:1582-1612`.

> **Правило.** Правила брандмауэра — только `Get-CbFirewallCommands` → `firewall.ps1`: `ClaudeBridge-TCP`
> (`port`) и `ClaudeBridge-UDP` (`port+1`), `dir=in action=allow remoteip=localsubnet profile=private`; повторная
> установка — сначала `delete` по имени; удаление — по имени (порт не нужен); права администратора — только
> на этот шаг (UAC), ошибка — предупреждение, не отказ установки.
> **Почему.** P-4 (вход только в профиле «Частная сеть»), D-26.2 (`remoteip=localsubnet` в духе P-7), ревью M-11.
> ✅ `install.ps1 -Firewall` / `uninstall.ps1 -Firewall` — ❌ правило на `node.exe`, профиль `any`, `remoteip=any`.
> **Эталон:** `bridge/tools/install-lib.ps1:98-109`, `bridge/tools/firewall.ps1:17-22`, `bridge/tools/install-lib.ps1:247-267`.

> **Правило.** Интернет-доступ: флаг `internet.json`; **включение** — только владельцем (`setInternet` от
> `'local'`) через `ownerConfirmed` (подтверждение на сопряжённом телефоне / консоль для первого),
> **выключение** — без подтверждения. Порт `port+2` слушается только при включённом доступе и только на
> `127.0.0.1`; сайдкар — `bridge\bin\claude-tunnel.exe listen` с `--target 127.0.0.1:<port+2>`,
> `--secret-file certs\iroh.key`, `--allow-file certs\tunnel-allow.txt`.
> **Почему.** D-13/P-9 (M-6: агент не должен открыть мост в интернет), I-2 (занятый `port+2` не роняет мост),
> ARCHITECTURE §3.3 «Интернет-доступ»; fail-closed туннеля без allowlist — [`../../tunnel/TUNNEL.md`](../../tunnel/TUNNEL.md).
> ✅ `ownerConfirmed(ws, m, 'setInternet', …)` — ❌ включать доступ устройству или без подтверждения; `--allow-any`.
> **Эталон:** `bridge/server.js:1492-1498`, `bridge/server.js:810-815`, `bridge/server.js:742-750`, `bridge/server.js:796-808`.

| # | Правило (туннель в мосте) | Почему | ❌ / ✅ | Эталон |
|---|---------|--------|--------|--------|
| 5 | Перед стартом сайдкара — асинхронно `taskkill /IM claude-tunnel.exe /F` (без шелла, сторож 10 с); при падении — рестарт через 3 с; при выходе моста — `kill`; в `CLAUDE_BRIDGE_TEST` сайдкар не запускается | P-4 (бесхозные туннели с тем же NodeId); тесты не должны уходить в интернет и гасить туннель пользователя | ❌ `execSync('taskkill …')` — ✅ `spawn('taskkill', [...], { windowsHide:true })` | `bridge/server.js:712-740`, `bridge/server.js:784`, `bridge/server.js:1655` |
| 6 | Трафик туннеля (`localPort ≠ port`) не бывает владельцем и не попадает в `/pair` (404) | Туннель поднимается после сопряжения; интернет-пиры не должны забивать блокировку перебора | ❌ доверять loopback-адресу туннельного сокета — ✅ `ownerSocket` сверяет порт | `bridge/server.js:227-232`, `bridge/server.js:832` |
| 7 | Allowlist туннеля = `nodeId` сопряжённых устройств (64 hex), переписывается при `registerNode` (только устройство, только свой NodeId) и при отзыве | ARCHITECTURE §3.3; отозванный узел не должен открывать новые потоки | ❌ NodeId от владельца/чужого устройства — ✅ `writeAllowFile()` | `bridge/server.js:682-688`, `bridge/server.js:1472-1491` |
| 8 | Нет бинаря туннеля → `internet.available:false`, мост работает без интернет-доступа | ARCHITECTURE §3.3 | ❌ падение моста — ✅ предупреждение в лог | `bridge/server.js:698-707`, `bridge/server.js:717-720` |
| 9 | ПК-клиент использует UDP-маяк, чтобы найти мост после смены адреса (DHCP): запрос `CLAUDE_BRIDGE?` на `port+1`, ответ принимается только при совпадении `fp` с отпечатком из профиля, не чаще раза в 60 с | Профиль хранит адрес, но он устаревает; сверка `fp` не даёт подключиться к чужому мосту | ❌ доверять первому ответившему — ✅ `discoverBridge({fingerprint})` + `BEACON_COOLDOWN_MS` | `bridge/lib/client-session.js:32`, `bridge/lib/client-session.js:147` |

## 3. Переиспользуемое (обязан использовать)

| Компонент | Где | Когда |
|---|---|---|
| `pickLanAddress` | `bridge/lib/lan.js:21` | любой выбор адреса для прослушивания/QR |
| `shouldPublish`, `serviceConfig`, `restrictRecords`, `publish` | `bridge/lib/mdns.js:16-66` | объявление моста в mDNS |
| `networkInterfaces()` (тестовая подмена `CLAUDE_BRIDGE_TEST_IFACES`) | `bridge/server.js:1565-1571` | интерфейсы ПК в `server.js` |
| `Get-CbFirewallCommands`, `Invoke-CbFirewall` | `bridge/tools/install-lib.ps1:98`, `bridge/tools/install-lib.ps1:247` | любые правила брандмауэра |
| `ownerConfirmed` | `bridge/server.js:1268` | включение интернет-доступа |

## 4. Эталонные реализации

| Паттерн | Эталон (`file:line`) |
|---|---|
| Ранжирование адаптеров: стабильная сортировка, физические раньше виртуальных | `bridge/lib/lan.js:21-33` |
| Подмена записей mDNS до объявления (до асинхронного зондирования) | `bridge/lib/mdns.js:62-64` |
| LAN-сервер с повтором без засорения лога одной ошибкой | `bridge/server.js:1120-1145` |
| Тесты | `bridge/test/lan.test.js`, `bridge/test/mdns.test.js`, `bridge/test/server-net.test.js`, `bridge/test/install-lib.test.js` |

## 5. Текущее состояние / долг

- `isPrivateAddr` маяка шире RFC 1918: отвечает также loopback, link-local `169.254/16` и IPv6 `fe80:`/`fc`/`fd`
  (`bridge/server.js:1582-1598`); ARCHITECTURE §3.3 формулирует «только частным адресам».
- Имя mDNS-**сервиса** — `config.mdnsName` (по умолчанию `claude-bridge`, `bridge/lib/mdns.js:26`); имя хоста от
  него не зависит, но значение, вписанное пользователем, уходит в сеть как есть.
- Явный `host:"0.0.0.0"` в конфиге допускается (слушать все интерфейсы, A-записи всех адаптеров —
  `bridge/lib/mdns.js:43-48`); по умолчанию не используется.
- Порт туннеля занят → интернет-доступ выключается только в памяти до перезапуска моста (`bridge/server.js:1092-1099`).
- **Брандмауэр (ARCHITECTURE §12):** корпоративные политики могут запрещать правила — остаётся только туннель
  (P-4); профиль Wi-Fi на ПК должен быть «Частная»; ранее созданное правило блокировки `node.exe` перекрывает
  разрешающие (README «Установка»).
- P-4 «проверить совместимость `bonjour-service` с mDNS-ответчиком Windows (5353)» — результат проверки в
  источниках не зафиксирован.
- Через туннель метаданные (IP, NodeId, время, объём) видит оператор relay/discovery n0 (финальное ревью I-2, README).
- Интернет-доступ с реального телефона не проверялся (`id`/`connect` на устройстве не запускались, ARCHITECTURE §12).

## 6. Open Questions

- D-17, альтернатива 📋: выбор интерфейса по маршруту по умолчанию (`Get-NetRoute`/UDP-connect) — вернуться,
  если ранжирование по имени ошибётся у кого-то из команды.

## 7. Навигация

> ⬆ Родитель: [`../BRIDGE_CORE.md`](../BRIDGE_CORE.md)
> ↔ Related: [`../../shared/SECURITY_MODEL.md`](../../shared/SECURITY_MODEL.md), [`./AUTH_PAIRING.md`](./AUTH_PAIRING.md), [`./INSTALLER_RELEASE.md`](./INSTALLER_RELEASE.md), [`../../tunnel/TUNNEL.md`](../../tunnel/TUNNEL.md), [`../../shared/PROTOCOL.md`](../../shared/PROTOCOL.md)
> 📎 Pointers: `ARCHITECTURE.md §3.3` («Обнаружение в сети», «Интернет-доступ»), `§7.3`, `§7.5`, `§8`, `§10`, `§12`;
> inventory P-4, P-7, D-13, D-17, D-18, D-26.2; финальное ревью m-5, I-2
