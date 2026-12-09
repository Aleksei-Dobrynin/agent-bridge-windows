package com.q.claudebridge;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;

import org.junit.Test;

import java.io.File;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;

/** D-32: WAV для STT-сервера — PCM signed 16 бит, mono, 16 кГц, размеры дописываются при закрытии. */
public class WavWriterTest {

    private static String ascii(byte[] b, int from, int to) {
        return new String(Arrays.copyOfRange(b, from, to), StandardCharsets.US_ASCII);
    }

    @Test
    public void headerAndSizesForMono16kPcm() throws Exception {
        File f = File.createTempFile("wav", ".wav");
        f.deleteOnExit();
        byte[] pcm = new byte[3200];
        for (int i = 0; i < pcm.length; i++) pcm[i] = (byte) i;
        WavWriter w = new WavWriter(f, WavWriter.SAMPLE_RATE, 1);
        w.write(pcm, 1200);
        w.write(Arrays.copyOfRange(pcm, 1200, 3200), 2000);
        w.close();

        byte[] b = Files.readAllBytes(f.toPath());
        assertEquals(44 + 3200, b.length);
        ByteBuffer h = ByteBuffer.wrap(b).order(ByteOrder.LITTLE_ENDIAN);
        assertEquals("RIFF", ascii(b, 0, 4));
        assertEquals(36 + 3200, h.getInt(4));
        assertEquals("WAVEfmt ", ascii(b, 8, 16));
        assertEquals(16, h.getInt(16));
        assertEquals(1, h.getShort(20));      // PCM
        assertEquals(1, h.getShort(22));      // mono
        assertEquals(16000, h.getInt(24));
        assertEquals(32000, h.getInt(28));    // byteRate
        assertEquals(2, h.getShort(32));      // blockAlign
        assertEquals(16, h.getShort(34));     // bits
        assertEquals("data", ascii(b, 36, 40));
        assertEquals(3200, h.getInt(40));
        assertArrayEquals(pcm, Arrays.copyOfRange(b, 44, b.length));
        assertEquals(3200, w.dataBytes());
    }

    @Test
    public void emptyRecordingIsAValidHeader() throws Exception {
        File f = File.createTempFile("wav", ".wav");
        f.deleteOnExit();
        WavWriter w = new WavWriter(f, WavWriter.SAMPLE_RATE, 1);
        w.close();
        byte[] b = Files.readAllBytes(f.toPath());
        assertEquals(44, b.length);
        assertEquals(36, ByteBuffer.wrap(b).order(ByteOrder.LITTLE_ENDIAN).getInt(4));
    }
}
