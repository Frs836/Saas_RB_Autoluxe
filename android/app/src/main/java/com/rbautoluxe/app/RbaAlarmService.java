package com.rbautoluxe.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import androidx.core.app.NotificationCompat;

public class RbaAlarmService extends Service {
    public static final String CHANNEL_ID = "rba_alarm_siren_channel";
    public static final int NOTIF_ID = 9091;
    public static final String ACTION_START = "com.rbautoluxe.app.ALARM_START";
    public static final String ACTION_STOP = "com.rbautoluxe.app.ALARM_STOP";

    private MediaPlayer mediaPlayer;
    private Vibrator vibrator;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable autoStopRunnable = this::stopSelfCleanly;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopSelfCleanly();
            return START_NOT_STICKY;
        }

        String title = intent != null ? intent.getStringExtra("title") : "ALARM OPERASIONAL";
        String body = intent != null ? intent.getStringExtra("body") : "Waktunya operasional RB AUTOLUXE.";
        String route = intent != null ? intent.getStringExtra("route") : "/dashboard";
        String soundUrl = intent != null ? intent.getStringExtra("soundUrl") : null;
        int durationSec = intent != null ? intent.getIntExtra("durationSec", 60) : 60;

        ensureChannel();
        Notification notification = buildNotification(title, body, route);
        startForeground(NOTIF_ID, notification);

        startAlarmSound(soundUrl);
        startVibration();

        handler.removeCallbacks(autoStopRunnable);
        if (durationSec > 0) {
            handler.postDelayed(autoStopRunnable, durationSec * 1000L);
        }

        return START_NOT_STICKY;
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID,
                    "Alarm Operasional RB Autoluxe",
                    NotificationManager.IMPORTANCE_HIGH
                );
                ch.setDescription("Alarm jam buka, jam tutup & disiplin absensi");
                ch.enableVibration(true);
                ch.setSound(null, null); // Audio diputar langsung oleh MediaPlayer USAGE_ALARM
                nm.createNotificationChannel(ch);
            }
        }
    }

    private Notification buildNotification(String title, String body, String route) {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setAction("com.rbautoluxe.app.OPEN_ALARM_ROUTE");
        openIntent.putExtra("extra_route", route != null ? route : "/dashboard");
        openIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent openPi = PendingIntent.getActivity(
            this, 9101, openIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Intent stopIntent = new Intent(this, RbaAlarmService.class);
        stopIntent.setAction(ACTION_STOP);
        PendingIntent stopPi = PendingIntent.getService(
            this, 9102, stopIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title != null ? title : "ALARM OPERASIONAL")
            .setContentText(body != null ? body : "Waktunya operasional RB AUTOLUXE.")
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setOngoing(true)
            .setAutoCancel(false)
            .setContentIntent(openPi)
            .addAction(0, "Matikan Alarm", stopPi)
            .build();
    }

    private void startAlarmSound(String soundUrl) {
        stopAudio();
        try {
            mediaPlayer = new MediaPlayer();
            mediaPlayer.setAudioAttributes(
                new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build()
            );
            mediaPlayer.setLooping(true);
            mediaPlayer.setOnErrorListener((mp, what, extra) -> {
                playFallbackRingtone();
                return true;
            });
            mediaPlayer.setOnPreparedListener(MediaPlayer::start);

            if (soundUrl != null && !soundUrl.trim().isEmpty()) {
                mediaPlayer.setDataSource(soundUrl.trim());
                mediaPlayer.prepareAsync();
            } else {
                playFallbackRingtone();
            }
        } catch (Exception e) {
            playFallbackRingtone();
        }
    }

    private void playFallbackRingtone() {
        stopAudio();
        try {
            Uri alarmUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
            if (alarmUri == null) {
                alarmUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            }
            if (alarmUri == null) return;
            mediaPlayer = new MediaPlayer();
            mediaPlayer.setAudioAttributes(
                new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
            );
            mediaPlayer.setDataSource(this, alarmUri);
            mediaPlayer.setLooping(true);
            mediaPlayer.prepare();
            mediaPlayer.start();
        } catch (Exception ignored) {}
    }

    private void startVibration() {
        try {
            vibrator = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            if (vibrator != null && vibrator.hasVibrator()) {
                long[] pattern = {0, 600, 400, 600, 400};
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0));
                } else {
                    vibrator.vibrate(pattern, 0);
                }
            }
        } catch (Exception ignored) {}
    }

    private void stopAudio() {
        if (mediaPlayer != null) {
            try {
                if (mediaPlayer.isPlaying()) mediaPlayer.stop();
                mediaPlayer.release();
            } catch (Exception ignored) {}
            mediaPlayer = null;
        }
    }

    private void stopSelfCleanly() {
        handler.removeCallbacks(autoStopRunnable);
        stopAudio();
        if (vibrator != null) {
            try {
                vibrator.cancel();
            } catch (Exception ignored) {}
            vibrator = null;
        }
        stopForeground(true);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        handler.removeCallbacks(autoStopRunnable);
        stopAudio();
        if (vibrator != null) {
            try {
                vibrator.cancel();
            } catch (Exception ignored) {}
        }
        super.onDestroy();
    }
}
