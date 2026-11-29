package io.github.arthurbraz1.obdlab;

import android.content.Context;
import android.os.Handler;
import android.os.HandlerThread;

import com.whl.quickjs.android.QuickJSLoader;
import com.whl.quickjs.wrapper.QuickJSContext;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Callable;
import java.util.concurrent.FutureTask;

/**
 * The shared JavaScript core (session.js + coach.js + features.js + obd.js, bundled as assets/obdcore.js)
 * running in QuickJS on its own thread. Every call is marshalled to that thread; arguments travel as
 * JSON string literals, results come back as strings.
 */
public class ObdEngine {
    private static boolean loaded = false;
    private final HandlerThread thread = new HandlerThread("obd-js");
    private final Handler handler;
    private QuickJSContext ctx;

    public ObdEngine(Context c) throws Exception {
        thread.start();
        handler = new Handler(thread.getLooper());
        final String code = readAsset(c, "obdcore.js");
        call(() -> {
            if (!loaded) { QuickJSLoader.init(); loaded = true; }
            ctx = QuickJSContext.create();
            ctx.evaluate(code);
            return null;
        });
    }

    static String q(String s) { return s == null ? "null" : JSONObject.quote(s); }

    private <T> T call(Callable<T> fn) throws Exception {
        if (Thread.currentThread() == thread) return fn.call();
        FutureTask<T> t = new FutureTask<>(fn);
        handler.post(t);
        return t.get();
    }

    /** Evaluate an expression on the JS thread and return its value as a string (null-safe). */
    public String eval(final String expr) {
        try {
            return call(() -> {
                Object o = ctx.evaluate(expr);
                return o == null ? null : String.valueOf(o);
            });
        } catch (Exception e) {
            return null;
        }
    }

    /** Fire-and-forget (used for high-rate sensor samples). */
    public void post(final String expr) {
        handler.post(() -> { try { ctx.evaluate(expr); } catch (Exception ignored) { } });
    }

    public void close() {
        handler.post(() -> { try { if (ctx != null) ctx.destroy(); } catch (Exception ignored) { } ctx = null; thread.quitSafely(); });
    }

    static String readAsset(Context c, String name) throws Exception {
        try (InputStream in = c.getAssets().open(name)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] b = new byte[16384];
            int n;
            while ((n = in.read(b)) > 0) out.write(b, 0, n);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }
}
