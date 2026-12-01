package io.github.arthurbraz1.obdlab;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;

import org.json.JSONObject;

import java.io.File;
import java.util.Arrays;

/** Bridge between the app's screens and the background drive service. */
@CapacitorPlugin(name = "Obd", permissions = {
        @Permission(alias = "bluetooth", strings = { Manifest.permission.BLUETOOTH_CONNECT }),
        @Permission(alias = "location", strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }),
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }),
        @Permission(alias = "backgroundLocation", strings = { Manifest.permission.ACCESS_BACKGROUND_LOCATION }),
})
public class ObdPlugin extends Plugin {
    private final ObdService.Listener listener = new ObdService.Listener() {
        long last = 0;
        @Override public void onState(String json) {
            long t = System.currentTimeMillis();
            if (t - last < 150 || !hasListeners("state")) return;
            last = t;
            try { notifyListeners("state", new JSObject(json)); } catch (Exception ignored) { }
        }
        @Override public void onEvent(String json) {
            try { notifyListeners("event", new JSObject(json)); } catch (Exception ignored) { }
        }
    };

    @Override public void load() { ObdService.LISTENERS.add(listener); }
    @Override protected void handleOnDestroy() { ObdService.LISTENERS.remove(listener); }

    private Context ctx() { return getContext(); }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject r = new JSObject();
        r.put("running", ObdService.running);
        r.put("status", ObdService.lastStatus);
        try { if (ObdService.lastState != null) r.put("state", new JSObject(ObdService.lastState)); } catch (Exception ignored) { }
        r.put("adapter", ObdService.prefs(ctx()).getString("adapter", null));
        r.put("adapterName", ObdService.prefs(ctx()).getString("adapterName", null));
        PowerManager pm = (PowerManager) ctx().getSystemService(Context.POWER_SERVICE);
        r.put("batteryUnrestricted", pm.isIgnoringBatteryOptimizations(ctx().getPackageName()));
        r.put("overlay", BubbleOverlay.allowed(ctx()));
        r.put("bubble", ObdService.prefs(ctx()).getBoolean("bubble", false));
        r.put("samsung", "samsung".equalsIgnoreCase(Build.MANUFACTURER));
        r.put("sound", ObdService.prefs(ctx()).getString("sound", "tone"));
        r.put("triggerDevice", ObdService.prefs(ctx()).getString("triggerDevice", null));
        r.put("triggerCharging", ObdService.prefs(ctx()).getBoolean("triggerCharging", false));
        r.put("sdk", Build.VERSION.SDK_INT);
        call.resolve(r);
    }

    @SuppressLint("MissingPermission")
    @PluginMethod
    public void devices(PluginCall call) {
        JSArray a = new JSArray();
        try {
            BluetoothAdapter ad = BluetoothAdapter.getDefaultAdapter();
            if (ad == null) { call.reject("This phone has no Bluetooth"); return; }
            for (BluetoothDevice d : ad.getBondedDevices()) {
                JSObject o = new JSObject();
                o.put("name", d.getName());
                o.put("address", d.getAddress());
                String n = String.valueOf(d.getName()).toUpperCase();
                o.put("likelyObd", n.contains("OBD") || n.contains("ELM") || n.contains("V-LINK") || n.contains("VLINK") || n.contains("KONNWEI") || n.contains("VGATE") || n.contains("ICAR"));
                a.put(o);
            }
            JSObject r = new JSObject(); r.put("devices", a); r.put("enabled", ad.isEnabled());
            call.resolve(r);
        } catch (SecurityException e) { call.reject("Bluetooth permission needed"); }
    }

    @PluginMethod
    public void setAdapter(PluginCall call) {
        ObdService.prefs(ctx()).edit().putString("adapter", call.getString("address")).putString("adapterName", call.getString("name")).apply();
        call.resolve();
    }

    @PluginMethod
    public void setConfig(PluginCall call) {
        JSObject c = call.getObject("config", new JSObject());
        ObdService.prefs(ctx()).edit().putString("config", c.toString()).apply();
        if (ObdService.instance != null) ObdService.instance.pushConfig(c.toString());
        call.resolve();
    }

    @PluginMethod
    public void start(PluginCall call) {
        Intent i = new Intent(ctx(), ObdService.class).setAction("discover".equals(call.getString("mode")) ? ObdService.ACTION_DISCOVER : ObdService.ACTION_START);
        try { ContextCompat.startForegroundService(ctx(), i); call.resolve(); }
        catch (Exception e) { call.reject("Could not start: " + e.getMessage()); }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        ctx().startService(new Intent(ctx(), ObdService.class).setAction(ObdService.ACTION_STOP));
        call.resolve();
    }

    @PluginMethod
    public void request(PluginCall call) {
        if (ObdService.instance == null) { call.reject("Not connected to the car"); return; }
        Object arg = call.getData().opt("arg");
        // the engine JSON-parses the argument: strings must arrive quoted
        ObdService.instance.request(call.getString("kind"), arg == null || arg == JSONObject.NULL ? null : arg instanceof String ? JSONObject.quote((String) arg) : JSONObject.wrap(arg).toString());
        call.resolve();
    }

    // ---------- finished drives ----------
    @PluginMethod
    public void trips(PluginCall call) {
        JSArray a = new JSArray();
        File d = ObdService.dir(ctx(), "trips");
        File[] fs = d.listFiles((dir, n) -> n.endsWith(".csv"));
        if (fs != null) {
            Arrays.sort(fs, (x, y) -> y.getName().compareTo(x.getName()));
            for (File f : fs) {
                JSObject o = new JSObject();
                o.put("file", f.getName());
                o.put("bytes", f.length());
                String meta = ObdService.readFile(new File(d, f.getName() + ".json"));
                o.put("finished", meta != null);
                try { if (meta != null) o.put("meta", new JSObject(meta)); } catch (Exception ignored) { }
                a.put(o);
            }
        }
        JSObject r = new JSObject(); r.put("trips", a); call.resolve(r);
    }

    @PluginMethod
    public void readTrip(PluginCall call) {
        File f = new File(ObdService.dir(ctx(), "trips"), new File(call.getString("file", "")).getName());
        String t = ObdService.readFile(f);
        if (t == null) { call.reject("not found"); return; }
        JSObject r = new JSObject(); r.put("text", t); call.resolve(r);
    }

    @PluginMethod
    public void deleteTrip(PluginCall call) {
        File d = ObdService.dir(ctx(), "trips");
        String n = new File(call.getString("file", "")).getName();
        new File(d, n).delete(); new File(d, n + ".json").delete();
        call.resolve();
    }

    /** Events recorded by the service (identity, codes, cleared, freeze frame, learned identity, listen calibration). */
    @PluginMethod
    public void takeEvents(PluginCall call) {
        File f = new File(ctx().getFilesDir(), "events.jsonl");
        JSArray a = new JSArray();
        synchronized (ObdService.class) {
            String t = ObdService.readFile(f);
            if (t != null) for (String line : t.split("\n")) { try { if (!line.trim().isEmpty()) a.put(new JSObject(line)); } catch (Exception ignored) { } }
            f.delete();
        }
        JSObject r = new JSObject(); r.put("events", a); call.resolve(r);
    }

    // ---------- keep-alive & overlay settings ----------
    @SuppressLint("BatteryLife")
    @PluginMethod
    public void requestBatteryUnrestricted(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + ctx().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx().startActivity(i);
        } catch (Exception e) {
            ctx().startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        }
        call.resolve();
    }

    /** Samsung: Battery → Background usage limits → Never sleeping apps (falls back to this app's settings page). */
    @PluginMethod
    public void openSamsungBattery(PluginCall call) {
        String[][] targets = {
                { "com.samsung.android.lool", "com.samsung.android.sm.battery.ui.usage.CheckableAppListActivity" },
                { "com.samsung.android.lool", "com.samsung.android.sm.battery.ui.BatteryActivity" },
                { "com.samsung.android.sm", "com.samsung.android.sm.battery.ui.BatteryActivity" },
        };
        for (String[] t : targets) {
            try {
                Intent i = new Intent().setComponent(new ComponentName(t[0], t[1])).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                if ("com.samsung.android.sm.battery.ui.usage.CheckableAppListActivity".equals(t[1])) i.putExtra("activity_type", 2);
                ctx().startActivity(i);
                call.resolve(); return;
            } catch (Exception ignored) { }
        }
        ctx().startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + ctx().getPackageName())).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        call.resolve();
    }

    @PluginMethod
    public void requestOverlay(PluginCall call) {
        ctx().startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + ctx().getPackageName())).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        call.resolve();
    }

    @PluginMethod
    public void setAutoStart(PluginCall call) {
        ObdService.prefs(ctx()).edit().putString("triggerDevice", call.getString("device")).putBoolean("triggerCharging", call.getBoolean("charging", false)).apply();
        call.resolve();
    }

    @PluginMethod
    public void setSound(PluginCall call) {
        ObdService.prefs(ctx()).edit().putString("sound", call.getString("mode", "tone")).apply();
        call.resolve();
    }

    /** Plays a sample cue so the driver can hear (and set the volume of) the chosen sound. */
    @PluginMethod
    public void testSound(PluginCall call) {
        new CueSound(ctx()).play(call.getString("mode", "tone"), call.getBoolean("up", true), call.getInt("to", 3));
        call.resolve();
    }

    /** Plays the overheat alarm (tone, voice, vibration) so the driver knows what it sounds like. */
    @PluginMethod
    public void testHeat(PluginCall call) {
        android.os.Handler h = new android.os.Handler(android.os.Looper.getMainLooper());
        h.post(() -> {
            HeatAlarm a = new HeatAlarm(ctx());
            h.postDelayed(() -> { a.test(); h.postDelayed(a::closeVoice, 9000); }, 900);   // give the voice engine a moment to start
        });
        call.resolve();
    }

    @PluginMethod
    public void setBubble(PluginCall call) {
        ObdService.prefs(ctx()).edit().putBoolean("bubble", call.getBoolean("on", false)).apply();
        call.resolve();
    }
}
