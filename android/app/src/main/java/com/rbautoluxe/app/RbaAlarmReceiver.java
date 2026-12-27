package com.rbautoluxe.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Calendar;
import java.util.TimeZone;

public class RbaAlarmReceiver extends BroadcastReceiver {
    private static final String PREFS_NAME = "rba_alarm_prefs";
    private static final String KEY_CONFIG_JSON = "alarms_json";
    private static final int BASE_REQ_CODE = 5100;

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();

        if (Intent.ACTION_BOOT_COMPLETED.equals(action)) {
            rescheduleSavedAlarms(context);
            return;
        }

        if ("com.rbautoluxe.app.TRIGGER_ALARM".equals(action)) {
            // Jalankan service foreground untuk membunyikan MP3/sirine alarm
            Intent svc = new Intent(context, RbaAlarmService.class);
            svc.setAction(RbaAlarmService.ACTION_START);
            svc.putExtra("title", intent.getStringExtra("title"));
            svc.putExtra("body", intent.getStringExtra("body"));
            svc.putExtra("route", intent.getStringExtra("route"));
            svc.putExtra("soundUrl", intent.getStringExtra("soundUrl"));
            svc.putExtra("durationSec", intent.getIntExtra("durationSec", 60));

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(svc);
            } else {
                context.startService(svc);
            }

            // Jadwalkan ulang untuk besok di jam WIB yang sama
            rescheduleSavedAlarms(context);
        }
    }

    public static void saveAndScheduleAll(Context context, String configJson) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putString(KEY_CONFIG_JSON, configJson).apply();
        scheduleFromJson(context, configJson);
    }

    public static void rescheduleSavedAlarms(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String json = prefs.getString(KEY_CONFIG_JSON, null);
        if (json != null && !json.isEmpty()) {
            scheduleFromJson(context, json);
        }
    }

    private static void scheduleFromJson(Context context, String configJson) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;

        // Batalkan semua slot lama (0..4) terlebih dahulu
        for (int i = 0; i < 5; i++) {
            Intent cancelIntent = new Intent(context, RbaAlarmReceiver.class);
            cancelIntent.setAction("com.rbautoluxe.app.TRIGGER_ALARM");
            PendingIntent cancelPi = PendingIntent.getBroadcast(
                context,
                BASE_REQ_CODE + i,
                cancelIntent,
                PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE
            );
            if (cancelPi != null) {
                am.cancel(cancelPi);
                cancelPi.cancel();
            }
        }

        try {
            JSONArray arr = new JSONArray(configJson);
            TimeZone wibTz = TimeZone.getTimeZone("Asia/Jakarta");
            long nowMs = System.currentTimeMillis();

            for (int i = 0; i < Math.min(arr.length(), 5); i++) {
                JSONObject item = arr.optJSONObject(i);
                if (item == null || !item.optBoolean("enabled", false)) continue;

                int hour = item.optInt("hour", 7);
                int minute = item.optInt("minute", 0);

                Calendar cal = Calendar.getInstance(wibTz);
                cal.setTimeInMillis(nowMs);
                cal.set(Calendar.HOUR_OF_DAY, hour);
                cal.set(Calendar.MINUTE, minute);
                cal.set(Calendar.SECOND, 0);
                cal.set(Calendar.MILLISECOND, 0);
                if (cal.getTimeInMillis() <= nowMs + 5000L) {
                    cal.add(Calendar.DAY_OF_YEAR, 1);
                }

                Intent trig = new Intent(context, RbaAlarmReceiver.class);
                trig.setAction("com.rbautoluxe.app.TRIGGER_ALARM");
                trig.putExtra("title", item.optString("title", "ALARM OPERASIONAL"));
                trig.putExtra("body", item.optString("body", "Waktunya operasional RB AUTOLUXE."));
                trig.putExtra("route", item.optString("route", "/dashboard"));
                trig.putExtra("soundUrl", item.optString("soundUrl", ""));
                trig.putExtra("durationSec", item.optInt("durationSec", 60));

                PendingIntent pi = PendingIntent.getBroadcast(
                    context,
                    BASE_REQ_CODE + i,
                    trig,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                );

                // setAlarmClock menjamin alarm tepat waktu meski layar mati / Doze / app ditutup
                Intent showIntent = new Intent(context, MainActivity.class);
                PendingIntent showPi = PendingIntent.getActivity(
                    context,
                    BASE_REQ_CODE + 100 + i,
                    showIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                );
                AlarmManager.AlarmClockInfo info = new AlarmManager.AlarmClockInfo(cal.getTimeInMillis(), showPi);
                am.setAlarmClock(info, pi);
            }
        } catch (Exception ignored) {}
    }
}
