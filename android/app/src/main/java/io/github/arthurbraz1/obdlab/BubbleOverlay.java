package io.github.arthurbraz1.obdlab;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;

/**
 * Small floating coach over Waze / Google Maps: current gear, shift arrow (green ↑ / amber ↓) and live km/L.
 * Drag to move; tap to open the app.
 */
public class BubbleOverlay {
    private final Context ctx;
    private final WindowManager wm;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private LinearLayout root;
    private TextView big, small;
    private GradientDrawable bg;
    private WindowManager.LayoutParams lp;

    BubbleOverlay(Context c) { ctx = c; wm = (WindowManager) c.getSystemService(Context.WINDOW_SERVICE); }

    static boolean allowed(Context c) { return Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(c); }

    private int dp(float v) { return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, ctx.getResources().getDisplayMetrics()); }

    @SuppressLint("ClickableViewAccessibility")
    void show() {
        ui.post(() -> {
            if (root != null) return;
            root = new LinearLayout(ctx);
            root.setOrientation(LinearLayout.VERTICAL);
            root.setGravity(Gravity.CENTER);
            bg = new GradientDrawable();
            bg.setShape(GradientDrawable.OVAL);
            bg.setColor(Color.argb(225, 20, 24, 32));
            bg.setStroke(dp(3), Color.argb(255, 60, 66, 80));
            root.setBackground(bg);
            big = new TextView(ctx);
            big.setTextColor(Color.WHITE);
            big.setTypeface(Typeface.DEFAULT_BOLD);
            big.setTextSize(TypedValue.COMPLEX_UNIT_SP, 30);
            big.setGravity(Gravity.CENTER);
            big.setText("–");
            small = new TextView(ctx);
            small.setTextColor(Color.argb(220, 220, 225, 235));
            small.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
            small.setGravity(Gravity.CENTER);
            root.addView(big);
            root.addView(small);
            int type = Build.VERSION.SDK_INT >= 26 ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE;
            lp = new WindowManager.LayoutParams(dp(84), dp(84), type,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS, PixelFormat.TRANSLUCENT);
            lp.gravity = Gravity.TOP | Gravity.START;
            lp.x = ObdService.prefs(ctx).getInt("bubbleX", dp(12));
            lp.y = ObdService.prefs(ctx).getInt("bubbleY", dp(160));
            root.setOnTouchListener(new View.OnTouchListener() {
                float sx, sy; int ox, oy; boolean moved;
                @Override public boolean onTouch(View v, MotionEvent e) {
                    switch (e.getAction()) {
                        case MotionEvent.ACTION_DOWN: sx = e.getRawX(); sy = e.getRawY(); ox = lp.x; oy = lp.y; moved = false; return true;
                        case MotionEvent.ACTION_MOVE:
                            int dx = (int) (e.getRawX() - sx), dy = (int) (e.getRawY() - sy);
                            if (Math.abs(dx) + Math.abs(dy) > dp(6)) moved = true;
                            lp.x = ox + dx; lp.y = oy + dy; try { wm.updateViewLayout(root, lp); } catch (Exception ignored) { }
                            return true;
                        case MotionEvent.ACTION_UP:
                            if (moved) ObdService.prefs(ctx).edit().putInt("bubbleX", lp.x).putInt("bubbleY", lp.y).apply();
                            else ctx.startActivity(new Intent(ctx, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP));
                            return true;
                    }
                    return false;
                }
            });
            try { wm.addView(root, lp); } catch (Exception e) { root = null; }
        });
    }

    void hide() { ui.post(() -> { if (root != null) { try { wm.removeView(root); } catch (Exception ignored) { } root = null; } }); }

    void pulse() { ui.post(() -> { if (root != null) root.animate().scaleX(1.18f).scaleY(1.18f).setDuration(120).withEndAction(() -> root.animate().scaleX(1f).scaleY(1f).setDuration(160)); }); }

    void update(String json) {
        ui.post(() -> {
            if (root == null) return;
            try {
                JSONObject o = new JSONObject(json);
                JSONObject P = o.optJSONObject("P");
                JSONObject V = o.optJSONObject("V");
                int g = o.optInt("g", 0);
                double spd = V != null ? V.optDouble("spd", 0) : 0;
                String gear = g > 0 ? String.valueOf(g) : (spd > 3 ? "N" : "–");
                int color = Color.argb(255, 60, 66, 80);
                if (P != null) {
                    boolean up = "up".equals(P.optString("dir"));
                    big.setText((up ? "↑" : "↓") + P.optString("to"));
                    color = up ? Color.rgb(34, 197, 94) : Color.rgb(245, 158, 11);
                } else {
                    big.setText(gear);
                    if (o.optBoolean("lug")) color = Color.rgb(239, 68, 68);
                    else if (o.optBoolean("cut")) color = Color.rgb(56, 189, 248);
                }
                bg.setStroke(dp(P != null ? 6 : 3), color);
                double kml = o.optDouble("kml", Double.NaN);
                JSONObject f = o.optJSONObject("f");
                String line = Double.isNaN(kml) ? "" : (kml >= 60 ? "∞ km/L" : String.format(java.util.Locale.US, "%.1f km/L", kml));
                if (f != null && f.has("stopAhead") && !f.isNull("stopAhead")) line = "lift: stop";
                else if (f != null && f.optDouble("idleSecs", 0) > 60) line = "idle " + (int) f.optDouble("idleSecs") + "s";
                small.setText(line);
            } catch (Exception ignored) { }
        });
    }
}
