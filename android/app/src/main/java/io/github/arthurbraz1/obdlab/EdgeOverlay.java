package io.github.arthurbraz1.obdlab;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.View;
import android.view.WindowManager;

import java.util.Calendar;

/**
 * Shift cue over other apps (Waze / Google Maps): a short full-screen colour flood that settles into a
 * light around the screen edge until the shift is done (max 4 s). Touches pass straight through.
 */
public class EdgeOverlay {
    private final Context ctx;
    private final WindowManager wm;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private Cue view;
    private ValueAnimator anim;
    private final Runnable timeout = this::clear;

    EdgeOverlay(Context c) { ctx = c; wm = (WindowManager) c.getSystemService(Context.WINDOW_SERVICE); }

    private int dp(float v) { return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, ctx.getResources().getDisplayMetrics()); }
    private static boolean night() { int h = Calendar.getInstance().get(Calendar.HOUR_OF_DAY); return h >= 19 || h < 6; }

    static class Cue extends View {
        int color = Color.GREEN; float flood = 0f, edge = 0f; int stroke;
        final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        Cue(Context c) { super(c); }
        @Override protected void onDraw(Canvas cv) {
            int w = getWidth(), h = getHeight();
            if (flood > 0) { p.setStyle(Paint.Style.FILL); p.setColor(color); p.setAlpha((int) (255 * flood)); cv.drawRect(0, 0, w, h, p); }
            if (edge > 0) { p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(stroke); p.setColor(color); p.setAlpha((int) (255 * edge)); cv.drawRect(stroke / 2f, stroke / 2f, w - stroke / 2f, h - stroke / 2f, p); }
        }
    }

    private void ensure() {
        if (view != null) return;
        view = new Cue(ctx);
        view.stroke = dp(14);
        int type = Build.VERSION.SDK_INT >= 26 ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE;
        WindowManager.LayoutParams lp = new WindowManager.LayoutParams(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT, type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                PixelFormat.TRANSLUCENT);
        if (Build.VERSION.SDK_INT >= 28) lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        if (Build.VERSION.SDK_INT >= 31) lp.alpha = 0.8f;   // Android only lets touches pass through overlays at ≤ 0.8 opacity
        try { wm.addView(view, lp); } catch (Exception e) { view = null; }
    }

    /** New shift prompt: flood for a moment, then keep the edge lit. */
    void cue(boolean up) {
        ui.post(() -> {
            ensure(); if (view == null) return;
            boolean n = night();
            view.color = up ? (n ? Color.rgb(30, 150, 70) : Color.rgb(34, 197, 94)) : (n ? Color.rgb(190, 120, 10) : Color.rgb(245, 158, 11));
            final float floodMax = n ? 0.35f : 0.55f, edgeMax = n ? 0.75f : 1f;
            if (anim != null) anim.cancel();
            anim = ValueAnimator.ofFloat(0f, 1f);
            anim.setDuration(900);   // 0–0.45 s full flood, then it fades into the edge light
            anim.addUpdateListener(a -> {
                float f = (float) a.getAnimatedValue();
                view.flood = f < 0.5f ? floodMax : floodMax * (1f - (f - 0.5f) / 0.5f);
                view.edge = edgeMax;
                view.invalidate();
            });
            anim.start();
            ui.removeCallbacks(timeout);
            ui.postDelayed(timeout, 4000);
        });
    }

    /** Prompt gone (shift done or no longer needed): fade out quickly. */
    void clear() {
        ui.post(() -> {
            ui.removeCallbacks(timeout);
            if (view == null) return;
            if (anim != null) anim.cancel();
            final float e0 = view.edge, f0 = view.flood;
            anim = ValueAnimator.ofFloat(1f, 0f);
            anim.setDuration(250);
            anim.addUpdateListener(a -> { float f = (float) a.getAnimatedValue(); view.edge = e0 * f; view.flood = f0 * f; view.invalidate(); });
            anim.start();
        });
    }

    void remove() { ui.post(() -> { ui.removeCallbacks(timeout); if (anim != null) anim.cancel(); if (view != null) { try { wm.removeView(view); } catch (Exception ignored) { } view = null; } }); }
}
