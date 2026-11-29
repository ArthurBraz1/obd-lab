package io.github.arthurbraz1.obdlab;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.os.Build;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;

import java.util.Locale;

/**
 * Shift sound, played like navigation guidance (the same way Waze speaks): goes to the car's Bluetooth,
 * briefly lowers music, and is skipped if another app (e.g. Waze talking) holds the audio right now.
 * Tone: two quick notes, rising = shift up, falling = shift down. Voice: "Sobe, terceira" / "Reduz, segunda".
 */
public class CueSound {
    private final Context ctx;
    private final AudioManager am;
    private final AudioAttributes attrs = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build();
    private TextToSpeech tts;
    private boolean ttsReady = false;
    private long lastAt = 0;
    private static final String[] ORD = { "", "primeira", "segunda", "terceira", "quarta", "quinta", "sexta" };

    CueSound(Context c) { ctx = c; am = (AudioManager) c.getSystemService(Context.AUDIO_SERVICE); }

    void play(String mode, boolean up, int to) {
        if ("off".equals(mode)) return;
        long now = System.currentTimeMillis();
        if (now - lastAt < 2500) return;              // never chatter
        lastAt = now;
        if ("voice".equals(mode)) voice(up, to); else new Thread(() -> tone(up), "cue-tone").start();
    }

    private Object focus() {
        if (Build.VERSION.SDK_INT >= 26) {
            AudioFocusRequest r = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK).setAudioAttributes(attrs).build();
            return am.requestAudioFocus(r) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED ? r : null;
        }
        return am.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED ? Boolean.TRUE : null;
    }
    private void release(Object f) {
        if (f == null) return;
        if (Build.VERSION.SDK_INT >= 26 && f instanceof AudioFocusRequest) am.abandonAudioFocusRequest((AudioFocusRequest) f);
        else am.abandonAudioFocus(null);
    }

    private void tone(boolean up) {
        Object f = focus();
        if (f == null) return;                        // someone is talking (Waze): skip this cue
        try {
            int sr = 22050, n = (int) (sr * 0.13), gap = (int) (sr * 0.04);
            double f1 = up ? 660 : 990, f2 = up ? 990 : 660;
            short[] pcm = new short[n * 2 + gap];
            for (int k = 0; k < 2; k++) {
                double fr = k == 0 ? f1 : f2; int off = k == 0 ? 0 : n + gap;
                for (int i = 0; i < n; i++) {
                    double env = Math.min(1, Math.min(i, n - i) / (sr * 0.012));   // soft attack/release, no clicks
                    pcm[off + i] = (short) (Math.sin(2 * Math.PI * fr * i / sr) * env * 0.55 * Short.MAX_VALUE);
                }
            }
            AudioTrack t = new AudioTrack.Builder().setAudioAttributes(attrs)
                    .setAudioFormat(new AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(sr).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                    .setBufferSizeInBytes(pcm.length * 2).setTransferMode(AudioTrack.MODE_STATIC).build();
            t.write(pcm, 0, pcm.length);
            t.play();
            Thread.sleep(pcm.length * 1000L / sr + 120);
            t.release();
        } catch (Exception ignored) {
        } finally { release(f); }
    }

    private void voice(boolean up, int to) {
        if (tts == null) {
            tts = new TextToSpeech(ctx, st -> {
                ttsReady = st == TextToSpeech.SUCCESS;
                if (ttsReady) {
                    int r = tts.setLanguage(new Locale("pt", "BR"));
                    if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) tts.setLanguage(Locale.getDefault());
                    tts.setAudioAttributes(attrs);
                    tts.setSpeechRate(1.15f);
                }
            });
            new Thread(() -> tone(up), "cue-tone").start();   // first cue while the voice engine starts
            return;
        }
        if (!ttsReady) { new Thread(() -> tone(up), "cue-tone").start(); return; }
        final Object f = focus();
        if (f == null) return;
        tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override public void onStart(String id) { }
            @Override public void onDone(String id) { release(f); }
            @Override public void onError(String id) { release(f); }
        });
        String g = to > 0 && to < ORD.length ? ORD[to] : "";
        tts.speak((up ? "Sobe, " : "Reduz, ") + g, TextToSpeech.QUEUE_FLUSH, new Bundle(), "cue" + System.currentTimeMillis());
    }

    void close() { try { if (tts != null) tts.shutdown(); } catch (Exception ignored) { } tts = null; }
}
