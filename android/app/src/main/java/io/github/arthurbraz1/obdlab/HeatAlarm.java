package io.github.arthurbraz1.obdlab;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.os.Build;
import android.os.Bundle;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;

import androidx.core.app.NotificationCompat;

import java.util.Locale;

/**
 * Overheat alarm. Unlike shift cues it is never skipped: it plays even when the shift sound is off and
 * even if another app holds the audio (Waze talking), it vibrates, and it posts a heads-up notification
 * so it reaches the driver with the screen off. "hot" sounds once; "danger" repeats every 20 s until the
 * coolant comes down. Voice in Portuguese after the tone: "Atenção, motor superaquecendo…".
 */
public class HeatAlarm {
    static final String CH = "heat";
    static final int NID = 12;
    private final Context ctx;
    private final AudioManager am;
    private final AudioAttributes attrs = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build();
    private TextToSpeech tts;
    private volatile boolean ttsReady = false;
    private String level = "ok", voice = null, text = null;
    private long lastSoundAt = 0;

    HeatAlarm(Context c) {
        ctx = c; am = (AudioManager) c.getSystemService(Context.AUDIO_SERVICE);
        tts = new TextToSpeech(c, st -> {
            ttsReady = st == TextToSpeech.SUCCESS;
            if (ttsReady) {
                int r = tts.setLanguage(new Locale("pt", "BR"));
                if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) tts.setLanguage(Locale.getDefault());
                tts.setAudioAttributes(attrs);
            }
        });
    }

    /** A level change from the engine: {"level":"ok|hot|danger","ect":..,"text":..,"voice":..}. */
    synchronized void onLevel(String lvl, double ect, String screenText, String voiceText) {
        String from = level;
        level = lvl; voice = voiceText; text = screenText;
        if ("ok".equals(lvl)) { calm(from, ect); return; }
        notifyHot(lvl, screenText);
        sound(lvl);
        lastSoundAt = System.currentTimeMillis();
    }

    /** Called often by the service: repeats the danger alarm while it lasts. */
    synchronized void tick() {
        if ("danger".equals(level) && System.currentTimeMillis() - lastSoundAt > 20000) { lastSoundAt = System.currentTimeMillis(); sound(level); }
    }

    /** Test button in Settings: what the danger alarm sounds like (no notification). */
    void test() { voice = "Teste do alarme de temperatura."; sound("danger"); }

    private void sound(String lvl) {
        final boolean danger = "danger".equals(lvl);
        final String say = voice;
        vibrate(danger);
        new Thread(() -> {
            Object f = focus();                          // asked for, but the alarm plays even if refused
            try { tone(danger); } catch (Exception ignored) { }
            if (say != null && ttsReady) {
                final Object ff = f;
                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override public void onStart(String id) { }
                    @Override public void onDone(String id) { release(ff); }
                    @Override public void onError(String id) { release(ff); }
                });
                Bundle b = new Bundle(); b.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1f);
                tts.speak(say, TextToSpeech.QUEUE_FLUSH, b, "heat" + System.currentTimeMillis());
            } else release(f);
        }, "heat-alarm").start();
    }

    // danger: three urgent high-low pairs; hot: two plain beeps. Distinct from the soft shift cues.
    private void tone(boolean danger) throws InterruptedException {
        int sr = 22050, n = (int) (sr * (danger ? 0.16 : 0.2)), gap = (int) (sr * 0.06), notes = danger ? 6 : 2;
        short[] pcm = new short[notes * (n + gap)];
        for (int k = 0; k < notes; k++) {
            double fr = danger ? (k % 2 == 0 ? 1320 : 880) : 1046;
            int off = k * (n + gap);
            for (int i = 0; i < n; i++) {
                double env = Math.min(1, Math.min(i, n - i) / (sr * 0.008));
                pcm[off + i] = (short) (Math.sin(2 * Math.PI * fr * i / sr) * env * 0.8 * Short.MAX_VALUE);
            }
        }
        AudioTrack t = new AudioTrack.Builder().setAudioAttributes(attrs)
                .setAudioFormat(new AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(sr).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                .setBufferSizeInBytes(pcm.length * 2).setTransferMode(AudioTrack.MODE_STATIC).build();
        t.write(pcm, 0, pcm.length);
        t.play();
        Thread.sleep(pcm.length * 1000L / sr + 150);
        t.release();
    }

    private void vibrate(boolean danger) {
        try {
            Vibrator v = (Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE);
            if (v == null || !v.hasVibrator()) return;
            long[] p = danger ? new long[] { 0, 500, 200, 500, 200, 500 } : new long[] { 0, 300, 200, 300 };
            if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createWaveform(p, -1)); else v.vibrate(p, -1);
        } catch (Exception ignored) { }
    }

    private Object focus() {
        try {
            if (Build.VERSION.SDK_INT >= 26) {
                AudioFocusRequest r = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(attrs).build();
                return am.requestAudioFocus(r) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED ? r : null;
            }
            return am.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED ? Boolean.TRUE : null;
        } catch (Exception e) { return null; }
    }
    private void release(Object f) {
        if (f == null) return;
        try {
            if (Build.VERSION.SDK_INT >= 26 && f instanceof AudioFocusRequest) am.abandonAudioFocusRequest((AudioFocusRequest) f);
            else am.abandonAudioFocus(null);
        } catch (Exception ignored) { }
    }

    private NotificationManager channel() {
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CH) == null) {
            NotificationChannel ch = new NotificationChannel(CH, "Engine overheating", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("Coolant temperature alarm during a drive");
            ch.setSound(null, null);                     // the alarm plays its own sound and vibration
            ch.enableVibration(false);
            nm.createNotificationChannel(ch);
        }
        return nm;
    }

    private void notifyHot(String lvl, String screenText) {
        try {
            boolean danger = "danger".equals(lvl);
            PendingIntent open = PendingIntent.getActivity(ctx, 4, new Intent(ctx, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            channel().notify(NID, new NotificationCompat.Builder(ctx, CH)
                    .setSmallIcon(android.R.drawable.stat_sys_warning)
                    .setContentTitle(danger ? "Engine overheating: pull over" : "Coolant temperature high")
                    .setContentText(screenText)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(screenText + (danger
                            ? "\nStop somewhere safe, switch off the A/C and let it idle with the fan running. If it keeps climbing, switch off. Don't open the radiator cap hot."
                            : "\nWatch the gauge. If you blocked the grille, uncover part of it.")))
                    .setCategory(NotificationCompat.CATEGORY_ALARM)
                    .setPriority(NotificationCompat.PRIORITY_MAX)
                    .setOngoing(danger)
                    .setOnlyAlertOnce(false)
                    .setContentIntent(open).build());
        } catch (Exception ignored) { }
    }

    private void calm(String from, double ect) {
        try {
            NotificationManager nm = channel();
            if ("ok".equals(from)) { nm.cancel(NID); return; }
            nm.notify(NID, new NotificationCompat.Builder(ctx, CH)
                    .setSmallIcon(android.R.drawable.stat_sys_warning)
                    .setContentTitle("Coolant back to normal")
                    .setContentText(String.format(Locale.US, "%.0f °C now", ect))
                    .setPriority(NotificationCompat.PRIORITY_LOW).setSilent(true)
                    .setAutoCancel(true).setTimeoutAfter(120000).build());
        } catch (Exception ignored) { }
    }

    void close() {
        try { ctx.getSystemService(NotificationManager.class).cancel(NID); } catch (Exception ignored) { }
        closeVoice();
    }
    void closeVoice() { try { if (tts != null) tts.shutdown(); } catch (Exception ignored) { } tts = null; ttsReady = false; }
}
