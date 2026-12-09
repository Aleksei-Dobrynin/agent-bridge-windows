'use strict';
/** D-31: шаг прокрутки из конфига агента — целое >= 1, иначе умолчание адаптера. */
function scrollStepFrom(cfg, fallback) {
  const v = cfg && cfg.scrollStep;
  return Number.isInteger(v) && v >= 1 ? v : fallback;
}

module.exports = { scrollStepFrom };
