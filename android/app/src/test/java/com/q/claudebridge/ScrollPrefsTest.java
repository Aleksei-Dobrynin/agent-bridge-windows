package com.q.claudebridge;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

/** D-31: чувствительность прокрутки — только из пяти положений регулятора, иначе «Обычная» (1×). */
public class ScrollPrefsTest {

    @Test
    public void knownValuesPassThrough() {
        for (float v : ScrollPrefs.VALUES) assertEquals(v, ScrollPrefs.sanitize(v), 0f);
        assertEquals(1.5f, ScrollPrefs.sanitize(1.5f), 0f);
    }

    @Test
    public void unknownValuesFallBackToNormal() {
        assertEquals(1f, ScrollPrefs.sanitize(0f), 0f);
        assertEquals(1f, ScrollPrefs.sanitize(3f), 0f);
        assertEquals(1f, ScrollPrefs.sanitize(-1f), 0f);
        assertEquals(1f, ScrollPrefs.sanitize(Float.NaN), 0f);
    }

    @Test
    public void fivePositionsWithLabels() {
        assertEquals(5, ScrollPrefs.VALUES.length);
        assertEquals(ScrollPrefs.VALUES.length, ScrollPrefs.LABELS.length);
        assertEquals("scrollSensitivity", ScrollPrefs.KEY);
    }
}
