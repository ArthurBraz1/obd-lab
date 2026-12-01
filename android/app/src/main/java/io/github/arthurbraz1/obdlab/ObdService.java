package io.github.arthurbraz1.obdlab;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;

import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileWriter;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Locale;
import java.util.concurrent.CopyOnWriteArraySet;

/**
 * Background drive recorder and coach. Keeps running with the screen off or with Waze/Maps in front:
 * moves bytes between the ELM327 and the shared JavaScript core, feeds it GPS and the accelerometer,
 * streams the Torque-compatible CSV to storage and publishes the live state to the app and the bubble.
 */
public class ObdService extends Service implements SensorEventListener, LocationListener {
    public static final String ACTION_START = "start", ACTION_STOP = "stop", ACTION_DISCOVER = "discover", ACTION_CHOOSE = "choose";
    static final String CH = "drive";
    static final int NID = 7;

    public interface Listener { void onState(String json); void onEvent(String json); }
    static final CopyOnWriteArraySet<Listener> LISTENERS = new CopyOnWriteArraySet<>();
    static volatile boolean running = false;
    static volatile String lastState = null, lastStatus = "stopped";

    private ObdEngine js;
    private ElmLink link;
    private Thread pump;
    private volatile boolean stop = false;
    private PowerManager.WakeLock wake;
    private FileWriter csv;
    private String tripFile = null;
    private long lastStorePersist = 0, lastSensorPost = 0;
    private float[] acc = new float[3];
    private int accN = 0;
    private BubbleOverlay bubble;
    private EdgeOverlay edge;
    private CueSound sound;
    private HeatAlarm heat;
    private String lastCue = "";
    static volatile boolean appVisible = false;
    private float[] gyr = new float[3];
    private int gyrN = 0;
    private long lastGyroPost = 0;
    private boolean autoStarted = false;
    private long startedAt = 0, lastData = 0;
    private boolean hadData = false;

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("obdlab", MODE_PRIVATE); }
    static File dir(Context c, String name) { File d = new File(c.getFilesDir(), name); d.mkdirs(); return d; }

    @Override public IBinder onBind(Intent i) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? ACTION_START : String.valueOf(intent.getAction());
        if (ACTION_STOP.equals(action)) { shutdown(); return START_NOT_STICKY; }
        if (ACTION_CHOOSE.equals(action)) {   // answer from the "Which car is this?" notification
            String vid = intent.getStringExtra("vid");
            if (vid != null) request("vehicle", JSONObject.quote(vid));
            getSystemService(NotificationManager.class).cancel(11);
            if (!running) { stopSelf(); return START_NOT_STICKY; }
            return START_STICKY;
        }
        autoStarted = intent != null && intent.getBooleanExtra("auto", false);
        startInForeground(autoStarted ? "Car detected · looking for the OBD adapter…" : "Connecting to the adapter…");
        if (!running && !stop) begin(ACTION_DISCOVER.equals(action) ? "discover" : "drive");
        return START_STICKY;
    }

    @SuppressLint("WakelockTimeout")
    private void begin(String mode) {
        running = true; stop = false;
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "obdlab:drive");
        wake.acquire();
        startSensors();
        if (prefs(this).getBoolean("bubble", false) && BubbleOverlay.allowed(this)) { bubble = new BubbleOverlay(this); bubble.show(); edge = new EdgeOverlay(this); }
        sound = new CueSound(this);
        heat = new HeatAlarm(this);
        pump = new Thread(() -> run(mode), "obd-pump");
        pump.start();
    }

    private void run(String mode) {
        SharedPreferences p = prefs(this);
        String address = p.getString("adapter", null);
        if (address == null) { status("Choose your OBD adapter in the app first", true); stopSelf(); return; }
        try {
            js = new ObdEngine(this);
            JSONObject cfg = new JSONObject(p.getString("config", "{}"));
            cfg.put("mode", mode);
            cfg.put("linkKind", "Bluetooth");
            String store = readFile(new File(getFilesDir(), "coach-store.json"));
            js.eval("OBD.create(" + ObdEngine.q(cfg.toString()) + "," + ObdEngine.q(store) + ")");
        } catch (Exception e) { status("Engine failed to start: " + e.getMessage(), true); stopSelf(); return; }

        int fails = 0;
        startedAt = now();
        while (!stop) {
            link = new ElmLink();
            try {
                status("Connecting to the adapter…", false);
                link.open(address);
                fails = 0;
                String op = js.eval("OBD.step(" + now() + ",'next',undefined)");
                while (!stop) {
                    JSONObject o = new JSONObject(op);
                    String kind = o.optString("op");
                    if (o.has("cue")) { cue(o.optString("cue")); lastState_ = 0; }   // prompt changed: sound, flash and screen update right now
                    String next;
                    if ("cmd".equals(kind)) {
                        String c = o.getString("c");
                        try {
                            link.write(c + "\r");
                            String r = link.readUntilPrompt(o.optLong("ms", 2500)).replace("SEARCHING...", "").trim();
                            if (c.startsWith("01") && r.contains("41")) { lastData = now(); hadData = true; }
                            next = js.eval("OBD.step(" + now() + ",'next'," + ObdEngine.q(r) + ")");
                        } catch (java.io.IOException e) {
                            if (!"timeout".equals(e.getMessage())) throw e;
                            next = js.eval("OBD.step(" + now() + ",'throw'," + ObdEngine.q("timeout " + c) + ")");
                        }
                    } else if ("monitor".equals(kind)) {
                        link.write("ATMA\r");
                        String t = link.collect(o.optLong("ms", 250));
                        link.write("\r");
                        try { t += link.readUntilPrompt(900); } catch (java.io.IOException ignored) { link.drop(); }
                        next = js.eval("OBD.step(" + now() + ",'next'," + ObdEngine.q(t) + ")");
                    } else if ("sleep".equals(kind)) {
                        Thread.sleep(o.optLong("ms", 100));
                        next = js.eval("OBD.step(" + now() + ",'next',undefined)");
                    } else if ("done".equals(kind)) {
                        flushOut(); if ("discover".equals(mode)) { stop = true; break; }
                        js.eval("OBD.restart(" + now() + ")");
                        next = js.eval("OBD.step(" + now() + ",'next',undefined)");
                    } else if ("error".equals(kind)) {
                        throw new Exception(o.optString("msg"));
                    } else throw new Exception("bad op " + op);
                    if (next == null) throw new Exception("engine error");
                    op = next;
                    housekeeping();
                    // the car was switched off (adapter still powered, ECU silent): end the drive after 4 minutes
                    if (hadData && now() - lastData > 240000) { stop = true; break; }
                }
            } catch (Exception e) {
                if (stop) break;
                fails++;
                status(e.getMessage() + " · retrying…", true);
                link.close();
                flushOut();
                if ("discover".equals(mode)) break;
                // auto-started and the adapter never answered: the car isn't here → stop quietly
                if (autoStarted && !hadData && now() - startedAt > 180000) break;
                // the car was switched off: no data for 4 minutes after driving → end the drive
                if (hadData && now() - lastData > 240000) break;
                try { Thread.sleep(Math.min(8000, 1000L * fails)); } catch (InterruptedException ie) { break; }
                js.eval("OBD.restart(" + now() + ")");
            }
        }
        link.close();
        finishTrip();
        // tell the app right away: the summary must not wait for the upload (weak signal after parking can take a minute)
        for (Listener l : LISTENERS) l.onEvent("{\"type\":\"finished\"}");
        try { getSystemService(NotificationManager.class).notify(NID, notification("Saving the drive to Google Drive…")); } catch (Exception ignored) { }
        // upload finished drives to Google Drive now (if there's signal); otherwise the app does it on its next sync
        try { int n = new DriveUploader(this).uploadPending(); if (n > 0) for (Listener l : LISTENERS) l.onEvent("{\"type\":\"uploaded\",\"n\":" + n + "}"); } catch (Exception ignored) { }
        stopSelf();
    }

    /** "Which car is this?" when the car wasn't recognised and the app isn't on screen: one button per car (up to two) + open the app. */
    private void askNotice(JSONObject e) {
        try {
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (!e.optBoolean("open")) { nm.cancel(11); return; }
            if (appVisible) return;                        // the app shows its own card
            if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel("ask") == null)
                nm.createNotificationChannel(new NotificationChannel("ask", "Questions during a drive", NotificationManager.IMPORTANCE_HIGH));
            PendingIntent open = PendingIntent.getActivity(this, 3, new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            NotificationCompat.Builder b = new NotificationCompat.Builder(this, "ask")
                    .setSmallIcon(android.R.drawable.stat_notify_more)
                    .setContentTitle("Which car is this?")
                    .setContentText("Not recognised. Tap your car, or keep driving and it's guessed from the gears.")
                    .setPriority(NotificationCompat.PRIORITY_HIGH).setContentIntent(open).setAutoCancel(true).setTimeoutAfter(120000);
            JSONArray cars = e.optJSONArray("cars");
            for (int i = 0; cars != null && i < cars.length() && i < 2; i++) {
                JSONObject c = cars.getJSONObject(i);
                PendingIntent pi = PendingIntent.getService(this, 20 + i, new Intent(this, ObdService.class).setAction(ACTION_CHOOSE).putExtra("vid", c.optString("id")), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
                b.addAction(0, c.optString("name"), pi);
            }
            b.addAction(0, cars != null && cars.length() > 2 ? "Other / new" : "New car", open);
            nm.notify(11, b.build());
        } catch (Exception ignored) { }
    }

    /** "Drive saved" notification: distance, km/L, cost, score and the one thing to work on. */
    private void doneNotice(JSONObject info) {
        try {
            JSONObject s = info.optJSONObject("sum");
            if (s == null) return;
            StringBuilder t = new StringBuilder();
            t.append(String.format(Locale.US, "%.1f km", s.optDouble("km", 0)));
            if (!Double.isNaN(s.optDouble("kml", Double.NaN))) t.append(String.format(Locale.US, " · %.1f km/L", s.optDouble("kml")));
            if (!Double.isNaN(s.optDouble("cost", Double.NaN))) t.append(String.format(Locale.US, " · R$ %.2f", s.optDouble("cost")));
            if (s.has("score") && !s.isNull("score")) t.append(" · score ").append(s.optInt("score"));
            JSONArray tips = s.optJSONArray("tips");
            String tip = tips != null && tips.length() > 0 ? tips.optString(0) : "";
            boolean cold = s.optInt("coldStreak", 0) >= 3;
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel("summary") == null)
                nm.createNotificationChannel(new NotificationChannel("summary", "Drive summaries and car alerts", NotificationManager.IMPORTANCE_DEFAULT));
            PendingIntent pi = PendingIntent.getActivity(this, 2, new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            nm.notify(cold ? 9 : 8, new NotificationCompat.Builder(this, "summary")
                    .setSmallIcon(android.R.drawable.stat_notify_more)
                    .setContentTitle(cold ? "Engine running cold: check the thermostat" : "Drive saved" + (info.optString("car", "").isEmpty() ? "" : " · " + info.optString("car")))
                    .setContentText(t.toString())
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(t + (tip.isEmpty() ? "" : "\n" + tip)))
                    .setContentIntent(pi).setAutoCancel(true).build());
        } catch (Exception ignored) { }
    }

    private static long now() { return SystemClock.elapsedRealtime(); }

    private long lastHouse = 0, lastState_ = 0;
    private void housekeeping() {
        long t = now();
        if (t - lastState_ >= 250) {
            lastState_ = t;
            String st = js.eval("OBD.state()");
            if (st != null && !"null".equals(st)) {
                lastState = st;
                for (Listener l : LISTENERS) l.onState(st);
                if (bubble != null) bubble.update(st);
            }
        }
        if (t - lastHouse >= 2000) { lastHouse = t; flushOut(); if (heat != null) heat.tick(); }
    }

    /** A new shift prompt → sound (always) and the flood/edge light over other apps (when the app isn't on screen). */
    private void cue(String key) {
        try {
            if ("clear".equals(key)) key = "";
            if (key.equals(lastCue)) return;
            lastCue = key;
            if (key.isEmpty()) { if (edge != null) edge.clear(); return; }
            boolean up = key.startsWith("up");
            int to = Integer.parseInt(key.replaceAll("\\D", ""));
            if (sound != null) sound.play(prefs(this).getString("sound", "tone"), up, to);
            if (edge != null && !appVisible) edge.cue(up);
            if (bubble != null) bubble.pulse();
        } catch (Exception ignored) { }
    }

    /** CSV + events out of the engine; persisted so nothing is lost if the app is closed. */
    private synchronized void flushOut() {
        try {
            String ev = js.eval("OBD.events()");
            if (ev != null) {
                JSONArray a = new JSONArray(ev);
                for (int i = 0; i < a.length(); i++) {
                    JSONObject e = a.getJSONObject(i);
                    String type = e.optString("type");
                    if ("status".equals(type)) { status(e.optString("text"), "bad".equals(e.optString("level"))); continue; }
                    if ("trip".equals(type)) { openTrip(e.optString("file")); }
                    if ("prompt".equals(type) && bubble != null) bubble.pulse();
                    if ("askVehicle".equals(type)) askNotice(e);
                    if ("heat".equals(type) && heat != null) heat.onLevel(e.optString("level", "ok"), e.optDouble("ect", Double.NaN), e.optString("text", ""), e.isNull("voice") ? null : e.optString("voice", null));
                    if (!"prompt".equals(type) && !"discover".equals(type)) appendLine(new File(getFilesDir(), "events.jsonl"), e.toString());
                    for (Listener l : LISTENERS) l.onEvent(e.toString());
                }
            }
            String rows = js.eval("OBD.csv()");
            if (rows != null && !rows.isEmpty() && csv != null) { csv.write(rows); csv.flush(); }
            if (now() - lastStorePersist > 20000) {
                lastStorePersist = now();
                writeFile(new File(getFilesDir(), "coach-store.json"), js.eval("OBD.exportStore()"));
            }
        } catch (Exception ignored) { }
    }

    private void openTrip(String name) {
        try {
            if (csv != null) csv.close();
            tripFile = name;
            csv = new FileWriter(new File(dir(this, "trips"), name), true);
        } catch (Exception e) { csv = null; }
    }

    private void finishTrip() {
        try {
            if (js != null) {
                flushOut();
                String info = js.eval("OBD.endTrip()");
                writeFile(new File(getFilesDir(), "coach-store.json"), js.eval("OBD.exportStore()"));
                if (csv != null) { csv.close(); csv = null; }
                if (tripFile != null && info != null) {
                    JSONObject o = new JSONObject(info);
                    File f = new File(dir(this, "trips"), tripFile);
                    if (o.optInt("rows") < 25) { f.delete(); }
                    else { writeFile(new File(dir(this, "trips"), tripFile + ".json"), info); doneNotice(o); }
                }
                js.close(); js = null;
            }
        } catch (Exception ignored) { }
        tripFile = null;
    }

    private void shutdown() {
        stop = true;
        if (pump != null) pump.interrupt();
        if (link != null) link.close();
        if (pump == null || !pump.isAlive()) { finishTrip(); stopSelf(); }
    }

    @Override
    public void onDestroy() {
        stop = true;
        running = false;
        instance = null;
        stopSensors();
        if (bubble != null) { bubble.hide(); bubble = null; }
        if (edge != null) { edge.remove(); edge = null; }
        if (sound != null) { sound.close(); sound = null; }
        if (heat != null) { heat.close(); heat = null; }
        if (wake != null && wake.isHeld()) wake.release();
        lastStatus = "stopped";
        for (Listener l : LISTENERS) l.onEvent("{\"type\":\"stopped\"}");
        super.onDestroy();
    }

    // ---------- notification ----------
    private void startInForeground(String text) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CH) == null)
            nm.createNotificationChannel(new NotificationChannel(CH, "Drive recording", NotificationManager.IMPORTANCE_LOW));
        Notification n = notification(text);
        int type = 0;
        if (Build.VERSION.SDK_INT >= 29) {
            type = ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE;
            if (has(Manifest.permission.ACCESS_FINE_LOCATION)) type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION;
            try { startForeground(NID, n, type); }
            catch (Exception e) {
                // location refused from the background, or Bluetooth permission missing: retry without location, else give up quietly
                try { startForeground(NID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE); }
                catch (Exception e2) { lastStatus = "Bluetooth permission missing: open OBD Lab"; stop = true; stopSelf(); }
            }
        } else startForeground(NID, n);
    }

    private Notification notification(String text) {
        Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        PendingIntent stopPi = PendingIntent.getService(this, 1, new Intent(this, ObdService.class).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new NotificationCompat.Builder(this, CH)
                .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
                .setContentTitle("OBD Lab · drive")
                .setContentText(text)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(pi)
                .addAction(0, "Stop", stopPi)
                .build();
    }

    private void status(String text, boolean bad) {
        lastStatus = text;
        try { getSystemService(NotificationManager.class).notify(NID, notification(text)); } catch (Exception ignored) { }
        String j = "{\"type\":\"status\",\"text\":" + ObdEngine.q(text) + ",\"level\":\"" + (bad ? "bad" : "ok") + "\"}";
        for (Listener l : LISTENERS) l.onEvent(j);
    }

    // ---------- sensors ----------
    private boolean has(String perm) { return ContextCompat.checkSelfPermission(this, perm) == PackageManager.PERMISSION_GRANTED; }

    @SuppressLint("MissingPermission")
    private void startSensors() {
        SensorManager sm = (SensorManager) getSystemService(SENSOR_SERVICE);
        Sensor a = sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
        if (a != null) sm.registerListener(this, a, SensorManager.SENSOR_DELAY_GAME);
        Sensor gy = sm.getDefaultSensor(Sensor.TYPE_GYROSCOPE);
        if (gy != null) sm.registerListener(this, gy, SensorManager.SENSOR_DELAY_GAME);
        if (has(Manifest.permission.ACCESS_FINE_LOCATION)) {
            LocationManager lm = (LocationManager) getSystemService(LOCATION_SERVICE);
            try { lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000, 0, this, Looper.getMainLooper()); } catch (Exception ignored) { }
        }
    }

    private void stopSensors() {
        try { ((SensorManager) getSystemService(SENSOR_SERVICE)).unregisterListener(this); } catch (Exception ignored) { }
        try { ((LocationManager) getSystemService(LOCATION_SERVICE)).removeUpdates(this); } catch (Exception ignored) { }
    }

    @Override
    public void onSensorChanged(SensorEvent e) {
        if (e.sensor.getType() == Sensor.TYPE_GYROSCOPE) {
            gyr[0] += e.values[0]; gyr[1] += e.values[1]; gyr[2] += e.values[2]; gyrN++;
            long tg = now();
            if (tg - lastGyroPost >= 50 && js != null) {
                lastGyroPost = tg;
                js.post(String.format(Locale.US, "OBD.gyro(%.4f,%.4f,%.4f,%d)", gyr[0] / gyrN, gyr[1] / gyrN, gyr[2] / gyrN, tg));
                gyr = new float[3]; gyrN = 0;
            }
            return;
        }
        // average to ~20 Hz before handing to the engine (same rate the web app's devicemotion gave)
        acc[0] += e.values[0]; acc[1] += e.values[1]; acc[2] += e.values[2]; accN++;
        long t = now();
        if (t - lastSensorPost >= 50 && js != null) {
            lastSensorPost = t;
            js.post(String.format(Locale.US, "OBD.motion(%.4f,%.4f,%.4f,%d)", acc[0] / accN, acc[1] / accN, acc[2] / accN, t));
            acc = new float[3]; accN = 0;
        }
    }
    @Override public void onAccuracyChanged(Sensor s, int a) { }

    @Override
    public void onLocationChanged(Location l) {
        if (js == null) return;
        try {
            JSONObject g = new JSONObject();
            g.put("latitude", l.getLatitude()); g.put("longitude", l.getLongitude());
            if (l.hasAltitude()) g.put("altitude", l.getAltitude());
            if (l.hasSpeed()) g.put("speed", l.getSpeed());
            if (l.hasBearing()) g.put("heading", l.getBearing());
            if (l.hasAccuracy()) g.put("accuracy", l.getAccuracy());
            if (Build.VERSION.SDK_INT >= 26 && l.hasVerticalAccuracy()) g.put("altitudeAccuracy", l.getVerticalAccuracyMeters());
            js.post("OBD.gps(" + ObdEngine.q(g.toString()) + ")");
        } catch (Exception ignored) { }
    }
    @Override public void onStatusChanged(String p, int s, Bundle b) { }
    @Override public void onProviderEnabled(String p) { }
    @Override public void onProviderDisabled(String p) { }

    // ---------- small file helpers ----------
    static String readFile(File f) {
        try { return f.exists() ? new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8) : null; } catch (Exception e) { return null; }
    }
    static void writeFile(File f, String s) {
        if (s == null) return;
        try (FileWriter w = new FileWriter(f, false)) { w.write(s); } catch (Exception ignored) { }
    }
    static synchronized void appendLine(File f, String s) {
        try (FileWriter w = new FileWriter(f, true)) { w.write(s); w.write('\n'); } catch (Exception ignored) { }
    }

    // live requests from the app (read codes, clear codes, freeze frame, choose car)
    static ObdService instance;
    @Override public void onCreate() { super.onCreate(); instance = this; }
    void request(String kind, String argJson) { if (js != null) js.post("OBD.request(" + ObdEngine.q(kind) + "," + ObdEngine.q(argJson) + ")"); }
    void pushConfig(String cfgJson) {
        if (js == null) return;
        try {
            JSONObject c = new JSONObject(cfgJson);
            if (c.has("vehicles")) js.post("OBD.setVehicles(" + ObdEngine.q(c.getJSONArray("vehicles").toString()) + ")");
            if (c.has("settings")) js.post("OBD.setSettings(" + ObdEngine.q(c.getJSONObject("settings").toString()) + ")");
        } catch (Exception ignored) { }
    }
}
