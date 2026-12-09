package com.q.claudebridge;

/**
 * D-31: чувствительность прокрутки пальцем — во сколько раз меньше пути пальца нужно на строку текста.
 * Хранится в SharedPreferences телефона (одна на все ПК), web-интерфейс читает её через
 * AppBridge.scrollSensitivity() в начале каждого жеста.
 */
final class ScrollPrefs {
    static final String KEY = "scrollSensitivity";
    static final float[] VALUES = {0.5f, 0.75f, 1f, 1.5f, 2f};
    static final String[] LABELS = {"Очень низкая", "Низкая", "Обычная", "Высокая", "Очень высокая"};

    private ScrollPrefs() { }

    /** Только положения регулятора; всё прочее (старое/повреждённое значение) — «Обычная», 1×. */
    static float sanitize(float v) {
        for (float k : VALUES) if (k == v) return v;
        return 1f;
    }
}
