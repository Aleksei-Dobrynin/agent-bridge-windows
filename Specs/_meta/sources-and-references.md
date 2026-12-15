---
title: "Источники, reference-документы и глоссарий"
level: L0
type: meta
stack: shared
parent: ../README.md
related: [./spec-authoring-guide.md]
sources:
  - ARCHITECTURE.md
  - docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md
status: stable
updated: 2026-12-15
last-reviewed: 2026-12-15
---

# Источники, reference-документы и глоссарий

> **Когда читать:** когда нужно найти первоисточник нормы, полное техописание компонента или историю
> решения. Родитель: [`../README.md`](../README.md) · стек: shared.

## 1. Reference-документы (в git, общие для команды)

Спеки — сжатые нормы для агентов; первоисточники ниже. Спеки ссылаются на них в `sources:`/📎 Pointers.

| Документ | О чём | Кому опорен |
|---|---|---|
| `ARCHITECTURE.md` | Полное техописание: топология, мост, keeper, хук, туннель, Android, web, установщик, «Известные ограничения», ручные сценарии (§12) | все спеки |
| `docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md` | **Реестр решений** D-1…D-33, P-1…P-10, live-probe, статус реализации с коммитами | все нормы (поле «Почему») |
| `docs/superpowers/plans/2026-10-31-windows-bridge-core.md` | Подплан 1: ядро моста на Windows (datadir, токены, cert, keeper-channel, paths) | `bridge/*` |
| `docs/superpowers/plans/2026-10-31-agent-adapters.md` | Подплан 2: адаптеры агентов, семантические ответы | `bridge/modules/AGENT_ADAPTERS.md` |
| `docs/superpowers/plans/2026-10-31-clients.md` | Подплан 3: Android и web-клиент, 16 ручных сценариев | `android/*`, `web/*` |
| `docs/superpowers/plans/2026-10-31-distribution.md` | Подплан 4: установщик, туннель, release | `bridge/modules/INSTALLER_RELEASE.md`, `tunnel/*` |
| `docs/superpowers/plans/2026-11-04-home-pc-remote-client.md` | D-29: домашний ПК — клиент моста через туннель (`--pair`, `--remote`, QR-PNG) | `bridge/modules/AUTH_PAIRING.md`, `tunnel/*` |
| `docs/superpowers/plans/2026-11-05-remote-client-policy-parity.md` | D-30: паритет политики подключения ПК-клиента с телефоном | `bridge/modules/AUTH_PAIRING.md`, `bridge/modules/NETWORK_DISCOVERY.md` |
| `docs/superpowers/plans/2026-12-09-mobile-scroll-voice.md` (+ `…-report.md`) | D-31/D-32: прокрутка пальцем с калибровкой, голос через STT-сервер; отчёт прогона | `web/*`, `bridge/modules/AGENT_ADAPTERS.md`, `android/*` |
| `README.md` / `README.en.md` | Пользовательская инструкция: установка, сопряжение, модель безопасности | `PROCESS.md`, установщик |

В планах подпланов 1–3 есть блок «Поправки…» (в начале — подпланы 2–3, в конце — подплан 1); он приоритетнее основного текста плана. В плане подплана 4 такого блока нет.

## 2. Первоисточник системы спеков

Построена по образцу системы спеков проекта bga-backend (которая, в свою очередь, — по `new_bga_cabinet`):
иерархия L0–L3. Формат и проверка — стандарт навыка knowledge-system (`guide/SPEC_FORMAT.md`, `ks lint`); вход в
спеки при старте сессии подаёт его SessionStart-хук. Спеки хранятся в git проекта.

## 3. Глоссарий

| Термин | Значение |
|---|---|
| **Мост (bridge)** | Node.js-сервер `bridge/server.js` на ПК: HTTPS/WSS, сессии, сопряжение, статика web-UI |
| **Keeper** | Отдельный процесс `bridge/keeper.js` на сессию: владеет ConPTY агента, переживает рестарт моста; связь с мостом — named pipe с HMAC-рукопожатием (D-11) |
| **Адаптер агента** | `bridge/agents/*.js`: как запустить агента и как получать/отвечать на запросы разрешений (claude / opencode / generic) |
| **Запрос (request)** | Диалог разрешения агента, отданный телефону как `notify{event:request, requestId, choices}` (D-4) |
| **Подтверждение (confirm)** | Подтверждение на телефоне чувствительных действий (новое сопряжение, интернет) с `checkCode` (D-13/D-22) |
| **Owner token** | Токен владельца в `%LOCALAPPDATA%\ClaudeBridge\owner.token` — локальная аутентификация вместо UID (D-1) |
| **Device token** | Токен спаренного телефона; на ПК хранится только SHA-256 |
| **Пиннинг** | Телефон/хук/CLI доверяют только отпечатку самоподписанного сертификата моста (без TOFU) |
| **Туннель** | `claude-tunnel` (Rust, iroh p2p): интернет-доступ без проброса портов |
| **inventory** | Живой реестр решений `docs/specs/…-inventory.md` |
| **D-8** | Модель угроз: один пользователь — один личный ПК; физдоступ только у владельца |

## Навигация
> ⬆ Родитель: [`../README.md`](../README.md)
> ↔ Related: [`./spec-authoring-guide.md`](./spec-authoring-guide.md)
> 📎 Pointers: `ARCHITECTURE.md`, `docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md`
