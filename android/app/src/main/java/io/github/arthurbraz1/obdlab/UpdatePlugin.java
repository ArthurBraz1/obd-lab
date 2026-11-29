package io.github.arthurbraz1.obdlab;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/**
 * In-app updates from the project's GitHub "latest" release: compare build numbers, download the APK,
 * check its SHA-256 and package name, then open Android's installer (which asks the user to confirm).
 */
@CapacitorPlugin(name = "Updater")
public class UpdatePlugin extends Plugin {
    static final String BASE = "https://github.com/ArthurBraz1/obd-lab/releases/download/latest/";

    private long installedCode() {
        try {
            PackageInfo pi = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
        } catch (Exception e) { return 0; }
    }

    private static HttpURLConnection open(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setInstanceFollowRedirects(true);
        c.setConnectTimeout(15000); c.setReadTimeout(30000);
        c.setRequestProperty("User-Agent", "OBD-Lab-app");
        return c;
    }

    @PluginMethod
    public void check(PluginCall call) {
        new Thread(() -> {
            try {
                HttpURLConnection c = open(BASE + "version.json?t=" + System.currentTimeMillis());
                if (c.getResponseCode() != 200) { call.reject("no update info (" + c.getResponseCode() + ")"); return; }
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                try (InputStream in = c.getInputStream()) { byte[] b = new byte[8192]; int n; while ((n = in.read(b)) > 0) out.write(b, 0, n); }
                JSONObject v = new JSONObject(out.toString("UTF-8"));
                JSObject r = new JSObject();
                r.put("installed", installedCode());
                r.put("latest", v.optLong("versionCode"));
                r.put("versionName", v.optString("versionName"));
                r.put("notes", v.optString("notes"));
                r.put("size", v.optLong("size"));
                r.put("sha256", v.optString("sha256"));
                r.put("available", v.optLong("versionCode") > installedCode());
                call.resolve(r);
            } catch (Exception e) { call.reject("could not check for updates: " + e.getMessage()); }
        }, "update-check").start();
    }

    @PluginMethod
    public void install(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 26 && !getContext().getPackageManager().canRequestPackageInstalls()) {
            // one-time: allow OBD Lab to install its own updates
            getContext().startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName())).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            call.reject("Allow “Install unknown apps” for OBD Lab, then tap Update again.", "needPermission");
            return;
        }
        final String sha = call.getString("sha256", "");
        new Thread(() -> {
            try {
                File dir = new File(getContext().getCacheDir(), "updates"); dir.mkdirs();
                File apk = new File(dir, "obd-lab.apk");
                HttpURLConnection c = open(BASE + "obd-lab.apk");
                if (c.getResponseCode() != 200) { call.reject("download failed (" + c.getResponseCode() + ")"); return; }
                long total = c.getContentLengthLong(), got = 0, lastNote = 0;
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                try (InputStream in = c.getInputStream(); FileOutputStream out = new FileOutputStream(apk)) {
                    byte[] b = new byte[65536]; int n;
                    while ((n = in.read(b)) > 0) {
                        out.write(b, 0, n); md.update(b, 0, n); got += n;
                        if (total > 0 && System.currentTimeMillis() - lastNote > 300) {
                            lastNote = System.currentTimeMillis();
                            JSObject p = new JSObject(); p.put("pct", (int) (got * 100 / total)); notifyListeners("progress", p);
                        }
                    }
                }
                StringBuilder hex = new StringBuilder(); for (byte x : md.digest()) hex.append(String.format("%02x", x));
                if (!sha.isEmpty() && !sha.equalsIgnoreCase(hex.toString())) { apk.delete(); call.reject("the download was corrupted, try again"); return; }
                PackageInfo pi = getContext().getPackageManager().getPackageArchiveInfo(apk.getAbsolutePath(), 0);
                if (pi == null || !getContext().getPackageName().equals(pi.packageName)) { apk.delete(); call.reject("the downloaded file is not OBD Lab"); return; }
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
                Intent i = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
                call.resolve();
            } catch (Exception e) { call.reject("update failed: " + e.getMessage()); }
        }, "update-download").start();
    }
}
