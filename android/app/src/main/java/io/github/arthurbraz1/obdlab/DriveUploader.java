package io.github.arthurbraz1.obdlab;

import android.content.Context;

import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.Scope;
import com.google.android.gms.tasks.Tasks;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Collections;
import java.util.concurrent.TimeUnit;

/**
 * Uploads finished drives to Google Drive (OBD Lab/vehicles/<car>/logs/) from the background service, so they reach
 * the computer without opening the app. Uses the access already granted in the app (no prompt); if Google wants the
 * user to confirm again, it quietly leaves the drive for the app to upload on its next sync. Same folders and file
 * names as the app, and it skips files that are already there, so nothing is uploaded twice.
 */
public class DriveUploader {
    static final String API = "https://www.googleapis.com/drive/v3", UP = "https://www.googleapis.com/upload/drive/v3";
    static final String FOLDER = "application/vnd.google-apps.folder";
    private final Context ctx;
    private String token;

    DriveUploader(Context c) { ctx = c; }

    private boolean auth() {
        try {
            AuthorizationRequest req = AuthorizationRequest.builder()
                    .setRequestedScopes(Collections.singletonList(new Scope("https://www.googleapis.com/auth/drive.file"))).build();
            AuthorizationResult r = Tasks.await(Identity.getAuthorizationClient(ctx).authorize(req), 20, TimeUnit.SECONDS);
            if (r.hasResolution() || r.getAccessToken() == null) return false;
            token = r.getAccessToken();
            return true;
        } catch (Exception e) { return false; }
    }

    private String http(String method, String url, String contentType, byte[] body) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setRequestMethod(method);
        c.setConnectTimeout(15000); c.setReadTimeout(60000);
        c.setRequestProperty("Authorization", "Bearer " + token);
        if (body != null) { c.setDoOutput(true); c.setRequestProperty("Content-Type", contentType); try (OutputStream o = c.getOutputStream()) { o.write(body); } }
        int code = c.getResponseCode();
        InputStream in = code < 400 ? c.getInputStream() : c.getErrorStream();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        if (in != null) try (InputStream i = in) { byte[] b = new byte[8192]; int n; while ((n = i.read(b)) > 0) out.write(b, 0, n); }
        if (code >= 400) throw new Exception("Drive " + code);
        return out.toString("UTF-8");
    }

    private static String qs(String s) { return s.replace("\\", "\\\\").replace("'", "\\'"); }

    private String find(String name, String parent, String mime) throws Exception {
        String q = "name='" + qs(name) + "' and trashed=false" + (parent != null ? " and '" + parent + "' in parents" : "") + (mime != null ? " and mimeType='" + mime + "'" : "");
        JSONArray f = new JSONObject(http("GET", API + "/files?fields=files(id)&spaces=drive&q=" + URLEncoder.encode(q, "UTF-8"), null, null)).optJSONArray("files");
        return f != null && f.length() > 0 ? f.getJSONObject(0).getString("id") : null;
    }

    private String folder(String name, String parent) throws Exception {
        String id = find(name, parent, FOLDER);
        if (id != null) return id;
        JSONObject m = new JSONObject().put("name", name).put("mimeType", FOLDER);
        if (parent != null) m.put("parents", new JSONArray().put(parent));
        return new JSONObject(http("POST", API + "/files?fields=id", "application/json", m.toString().getBytes(StandardCharsets.UTF_8))).getString("id");
    }

    /** Uploads every finished, not-yet-uploaded drive in trips/. Returns how many were uploaded. */
    int uploadPending() {
        File dir = ObdService.dir(ctx, "trips");
        File[] metas = dir.listFiles((d, n) -> n.endsWith(".csv.json"));
        if (metas == null || metas.length == 0) return 0;
        int done = 0;
        boolean authed = false;
        for (File mf : metas) {
            try {
                JSONObject meta = new JSONObject(new String(Files.readAllBytes(mf.toPath()), StandardCharsets.UTF_8));
                String vid = meta.optString("vid", null);
                if (vid == null || "null".equals(vid) || meta.optString("remoteId", "").length() > 0) continue;
                if (!authed) { if (!auth()) return done; authed = true; }
                String name = mf.getName().replaceAll("\\.json$", "");
                File csv = new File(dir, name);
                if (!csv.exists()) continue;
                String logs = folder("logs", folder(vid, folder("vehicles", folder("OBD Lab", null))));
                String id = find(name, logs, null);
                if (id == null) {
                    String b = "obdlab" + System.nanoTime();
                    ByteArrayOutputStream body = new ByteArrayOutputStream();
                    JSONObject m = new JSONObject().put("name", name).put("parents", new JSONArray().put(logs)).put("mimeType", "text/csv");
                    body.write(("--" + b + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" + m + "\r\n--" + b + "\r\nContent-Type: text/csv\r\n\r\n").getBytes(StandardCharsets.UTF_8));
                    body.write(Files.readAllBytes(csv.toPath()));
                    body.write(("\r\n--" + b + "--").getBytes(StandardCharsets.UTF_8));
                    id = new JSONObject(http("POST", UP + "/files?uploadType=multipart&fields=id", "multipart/related; boundary=" + b, body.toByteArray())).getString("id");
                }
                meta.put("remoteId", id);
                ObdService.writeFile(mf, meta.toString());
                done++;
            } catch (Exception ignored) { /* no signal in the car: the app uploads it on its next sync */ }
        }
        return done;
    }
}
