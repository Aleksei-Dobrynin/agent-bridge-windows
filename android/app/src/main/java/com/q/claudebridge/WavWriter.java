package com.q.claudebridge;

import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;

/**
 * D-32: запись PCM signed 16 бит в WAV-файл для STT-сервера (localSTTapplication принимает
 * PCM WAV 16 кГц mono). Заголовок пишется сразу, размеры RIFF/data — при закрытии.
 */
final class WavWriter implements AutoCloseable {
    static final int SAMPLE_RATE = 16000;
    private static final int HEADER = 44;
    private static final int BITS = 16;

    private final RandomAccessFile out;
    private final int sampleRate;
    private final int channels;
    private long data;

    WavWriter(File f, int sampleRate, int channels) throws IOException {
        this.sampleRate = sampleRate;
        this.channels = channels;
        out = new RandomAccessFile(f, "rw");
        out.setLength(0);
        writeHeader();
    }

    void write(byte[] buf, int len) throws IOException {
        out.write(buf, 0, len);
        data += len;
    }

    /** Сколько байт PCM уже записано (для предела длительности). */
    long dataBytes() { return data; }

    @Override
    public void close() throws IOException {
        try {
            writeHeader();
        } finally {
            out.close();
        }
    }

    private void writeHeader() throws IOException {
        int blockAlign = channels * BITS / 8;
        out.seek(0);
        out.writeBytes("RIFF");
        le32((int) (36 + data));
        out.writeBytes("WAVEfmt ");
        le32(16);
        le16(1); // PCM
        le16(channels);
        le32(sampleRate);
        le32(sampleRate * blockAlign);
        le16(blockAlign);
        le16(BITS);
        out.writeBytes("data");
        le32((int) data);
        out.seek(HEADER + data);
    }

    private void le16(int v) throws IOException {
        out.write(v & 0xff);
        out.write((v >> 8) & 0xff);
    }

    private void le32(int v) throws IOException {
        le16(v & 0xffff);
        le16((v >>> 16) & 0xffff);
    }
}
