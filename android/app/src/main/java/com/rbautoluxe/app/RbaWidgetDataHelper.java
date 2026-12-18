package com.rbautoluxe.app;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Shader;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.text.NumberFormat;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class RbaWidgetDataHelper {
    private static final String SUMMARY_URL = "https://rb-autoluxe.vercel.app/api/widget-summary";
    private static final ExecutorService EXECUTOR = Executors.newCachedThreadPool();
    private static final Handler MAIN_HANDLER = new Handler(Looper.getMainLooper());

    public interface Callback {
        void onResult(JSONObject data);
    }

    private RbaWidgetDataHelper() {}

    public static PendingIntent createRouteIntent(Context context, String route, int requestCode) {
        Intent intent = new Intent(context, MainActivity.class);
        intent.setAction("com.rbautoluxe.app.OPEN_ROUTE_" + requestCode);
        intent.putExtra("extra_route", route);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    public static void fetchSummary(Callback callback) {
        EXECUTOR.execute(() -> {
            JSONObject result = null;
            HttpURLConnection conn = null;
            try {
                URL url = new URL(SUMMARY_URL);
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(6000);
                conn.setReadTimeout(6000);
                if (conn.getResponseCode() == 200) {
                    BufferedReader reader = new BufferedReader(new InputStreamReader(conn.getInputStream()));
                    StringBuilder sb = new StringBuilder();
                    String line;
                    while ((line = reader.readLine()) != null) {
                        sb.append(line);
                    }
                    reader.close();
                    result = new JSONObject(sb.toString());
                }
            } catch (Exception ignored) {
                // Keep null so widgets fall back gracefully
            } finally {
                if (conn != null) conn.disconnect();
            }
            final JSONObject finalResult = result;
            MAIN_HANDLER.post(() -> callback.onResult(finalResult));
        });
    }

    public static String formatRupiah(double amount) {
        NumberFormat nf = NumberFormat.getInstance(new Locale("id", "ID"));
        nf.setMaximumFractionDigits(0);
        return "Rp " + nf.format(Math.round(amount));
    }

    public static Bitmap renderLineChartBitmap(JSONArray valuesArr) {
        int width = 560;
        int height = 140;
        Bitmap bmp = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bmp);

        double[] vals = new double[7];
        double max = 1.0;
        for (int i = 0; i < 7; i++) {
            double v = (valuesArr != null && i < valuesArr.length()) ? valuesArr.optDouble(i, 0) : 0;
            vals[i] = Math.max(0, v);
            if (vals[i] > max) max = vals[i];
        }

        float padX = 18f;
        float padTop = 18f;
        float padBottom = 16f;
        float usableW = width - padX * 2f;
        float usableH = height - padTop - padBottom;

        Paint gridPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        gridPaint.setColor(Color.parseColor("#E2E8F0"));
        gridPaint.setStrokeWidth(2f);
        canvas.drawLine(padX, height - padBottom, width - padX, height - padBottom, gridPaint);

        Path linePath = new Path();
        Path areaPath = new Path();
        float[] xs = new float[7];
        float[] ys = new float[7];

        for (int i = 0; i < 7; i++) {
            xs[i] = padX + (usableW * i / 6f);
            float ratio = (float) (vals[i] / max);
            ys[i] = padTop + usableH * (1f - ratio);
            if (i == 0) {
                linePath.moveTo(xs[i], ys[i]);
                areaPath.moveTo(xs[i], height - padBottom);
                areaPath.lineTo(xs[i], ys[i]);
            } else {
                linePath.lineTo(xs[i], ys[i]);
                areaPath.lineTo(xs[i], ys[i]);
            }
        }
        areaPath.lineTo(xs[6], height - padBottom);
        areaPath.close();

        Paint areaPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        areaPaint.setShader(new LinearGradient(
            0, padTop, 0, height - padBottom,
            Color.parseColor("#3B82F644"),
            Color.parseColor("#3B82F605"),
            Shader.TileMode.CLAMP
        ));
        canvas.drawPath(areaPath, areaPaint);

        Paint linePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        linePaint.setStyle(Paint.Style.STROKE);
        linePaint.setStrokeWidth(5f);
        linePaint.setStrokeCap(Paint.Cap.ROUND);
        linePaint.setStrokeJoin(Paint.Join.ROUND);
        linePaint.setColor(Color.parseColor("#1D4ED8"));
        canvas.drawPath(linePath, linePaint);

        Paint dotPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        dotPaint.setColor(Color.parseColor("#1D4ED8"));
        for (int i = 0; i < 7; i++) {
            canvas.drawCircle(xs[i], ys[i], i == 6 ? 8f : 5f, dotPaint);
        }

        return bmp;
    }
}
