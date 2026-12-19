'use strict';
// D-34: кнопки агента на панели клавиш клиента. Объявление адаптера (keys) — умолчание;
// agents.<id>.keys в конфиге заменяет его целиком (пустой массив — без кнопок). seq — сырые байты,
// остаются в мосте: клиенту уходят только id и подпись, нажатие — WS {type:'key', id, keyId}.
const { labelText } = require('../lib/display-text');

const KEY_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
const MAX_KEYS = 16;
const LABEL_MAX = 24; // единиц UTF-16: подпись — на кнопке шириной в несколько символов
const SEQ_MAX = 256;

const copy = (keys) => keys.map((k) => ({ id: k.id, label: k.label, seq: k.seq }));

/** Кнопки агента из конфига (cfg.keys) или умолчание адаптера; причина пропуска — в log. */
function keysFrom(agentId, cfg, fallback, log = () => {}) {
  const raw = cfg ? cfg.keys : undefined;
  const def = Array.isArray(fallback) ? fallback : [];
  if (raw === undefined) return copy(def);
  if (!Array.isArray(raw)) {
    log(`  Агент «${agentId}»: keys — не массив; используются кнопки по умолчанию`);
    return copy(def);
  }
  const out = [];
  for (const k of raw) {
    const shaped = k && typeof k === 'object' && typeof k.id === 'string' && KEY_ID_RE.test(k.id) &&
      typeof k.label === 'string' && typeof k.seq === 'string' && k.seq.length >= 1 && k.seq.length <= SEQ_MAX;
    const label = shaped ? labelText('', k.label, LABEL_MAX) : '';
    const why = !shaped ? `нужны id (a-z, 0-9, -), label и seq (1…${SEQ_MAX} символов)`
      : !label ? 'пустая подпись'
        : out.some((x) => x.id === k.id) ? 'повтор id'
          : out.length >= MAX_KEYS ? `больше ${MAX_KEYS} кнопок` : null;
    if (why) {
      // seq в лог не пишется: это управляющие последовательности
      const name = k && typeof k === 'object' ? String(k.id).slice(0, 32) : typeof k;
      log(`  Агент «${agentId}»: кнопка «${name}» пропущена — ${why}`);
      continue;
    }
    out.push({ id: k.id, label, seq: k.seq });
  }
  return out;
}

/** Для клиентов (sessions/agents): только id и подпись. */
function publicKeys(keys) {
  return Array.isArray(keys) ? keys.map((k) => ({ id: k.id, label: k.label })) : [];
}

/** Последовательность кнопки keyId адаптера или null (нет такой кнопки / у адаптера нет кнопок). */
function keySeq(adapter, keyId) {
  if (typeof keyId !== 'string' || !keyId || !adapter || !Array.isArray(adapter.keys)) return null;
  const k = adapter.keys.find((x) => x.id === keyId);
  return k ? k.seq : null;
}

module.exports = { keysFrom, publicKeys, keySeq };
