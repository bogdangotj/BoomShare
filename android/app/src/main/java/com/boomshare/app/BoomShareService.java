package com.boomshare.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;

/**
 * Keeps the receive server alive while the app is in the background.
 * The persistent notification has a "Stop" action and opens BoomShare on tap.
 */
public class BoomShareService extends Service {

    public static final String ACTION_START = "com.boomshare.app.action.START_RECEIVE";
    public static final String ACTION_STOP = "com.boomshare.app.action.STOP_RECEIVE";
    public static final String EXTRA_NAME = "name";
    private static final String CHANNEL_ID = "boomshare_receive";
    private static final int NOTIFICATION_ID = 47821;

    private static volatile boolean receiveRunning = false;
    private static volatile TransferServer activeServer = null;
    private static volatile String lastError = null;

    private TransferServer server;
    private WifiManager.MulticastLock multicastLock;

    public static boolean isReceiveRunning() {
        return receiveRunning && activeServer != null;
    }

    public static TransferServer getActiveServer() {
        return activeServer;
    }

    public static String getLastError() {
        return lastError;
    }

    public static boolean cancelIncoming(String transferId) {
        TransferServer current = activeServer;
        if (current == null) return false;
        current.cancelIncoming(transferId);
        return true;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null && intent.getAction() != null ? intent.getAction() : ACTION_START;
        if (ACTION_STOP.equals(action)) {
            stopSelf();
            return START_NOT_STICKY;
        }

        if (intent != null) {
            String name = intent.getStringExtra(EXTRA_NAME);
            if (name != null && !name.trim().isEmpty()) {
                String clean = name.trim();
                if (clean.length() > 40) clean = clean.substring(0, 40);
                SharedPreferences prefs = getSharedPreferences(BoomSharePlugin.PREFS, MODE_PRIVATE);
                prefs.edit().putString(BoomSharePlugin.KEY_NAME, clean).apply();
            }
        }

        try {
            if (!startAsForeground()) {
                lastError = "Система не разрешила фоновый приём файлов.";
                receiveRunning = false;
                BoomSharePlugin.emitReceiveState(false, null, lastError);
                stopSelf();
                return START_NOT_STICKY;
            }
            startServerIfNeeded();
        } catch (Throwable error) {
            lastError = "Не удалось включить приём: " + (error.getMessage() != null ? error.getMessage() : "ошибка");
            receiveRunning = false;
            activeServer = null;
            BoomSharePlugin.emitReceiveState(false, null, lastError);
            stopSelf();
        }
        return START_STICKY;
    }

    private boolean startAsForeground() {
        Notification notification = buildNotification();
        if (Build.VERSION.SDK_INT < 29) {
            startForeground(NOTIFICATION_ID, notification);
            return true;
        }
        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
            return true;
        } catch (Exception connectedDeviceError) {
            // Some Android builds reject the connectedDevice type when Bluetooth permission is not granted.
            try {
                ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
                return true;
            } catch (Exception specialUseError) {
                lastError = "Не удалось включить приём: " + (specialUseError.getMessage() != null ? specialUseError.getMessage() : "ошибка");
                return false;
            }
        }
    }

    private synchronized void startServerIfNeeded() {
        if (server != null) return;
        acquireMulticastLock();
        TransferServer created = new TransferServer(getApplicationContext(), BoomSharePlugin.getDeviceId(this), this::currentDeviceName);
        try {
            created.start();
            server = created;
            activeServer = created;
            receiveRunning = true;
            lastError = null;
            BoomSharePlugin.emitReceiveState(true, created.networkJson(), null);
        } catch (Exception error) {
            lastError = "Не удалось запустить приём: " + (error.getMessage() != null ? error.getMessage() : "неизвестная ошибка");
            receiveRunning = false;
            activeServer = null;
            releaseMulticastLock();
            BoomSharePlugin.emitReceiveState(false, null, lastError);
            stopSelf();
        }
    }

    private String currentDeviceName() {
        SharedPreferences prefs = getSharedPreferences(BoomSharePlugin.PREFS, MODE_PRIVATE);
        String name = prefs.getString(BoomSharePlugin.KEY_NAME, "");
        if (name != null && !name.trim().isEmpty()) return name.trim();
        return BoomSharePlugin.getDefaultDeviceName();
    }

    private void acquireMulticastLock() {
        try {
            WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wifi == null) return;
            multicastLock = wifi.createMulticastLock("BoomShare");
            multicastLock.setReferenceCounted(false);
            multicastLock.acquire();
        } catch (Exception ignored) {
            // Discovery is best-effort; receiving still works without the lock.
        }
    }

    private void releaseMulticastLock() {
        try {
            if (multicastLock != null && multicastLock.isHeld()) multicastLock.release();
        } catch (Exception ignored) {
            // Ignore.
        }
        multicastLock = null;
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "Приём файлов", NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("Показывает, что BoomShare готов принимать файлы");
        channel.setShowBadge(false);
        manager.createNotificationChannel(channel);
    }

    private Notification buildNotification() {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent openPending = PendingIntent.getActivity(this, 0, openIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent stopIntent = new Intent(this, BoomShareService.class);
        stopIntent.setAction(ACTION_STOP);
        PendingIntent stopPending = PendingIntent.getService(this, 1, stopIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_boomshare)
            .setContentTitle("BoomShare: приём включён")
            .setContentText("Wi-Fi и Bluetooth · нажмите, чтобы открыть")
            .setContentIntent(openPending)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .addAction(R.drawable.ic_stat_boomshare, "Остановить", stopPending)
            .build();
    }

    @Override
    public void onDestroy() {
        TransferServer current = server;
        server = null;
        activeServer = null;
        boolean wasRunning = receiveRunning;
        receiveRunning = false;
        if (current != null) {
            try {
                current.stop();
            } catch (Exception ignored) {
                // Ignore shutdown errors.
            }
        }
        releaseMulticastLock();
        if (wasRunning) {
            BoomSharePlugin.emitReceiveState(false, null, null);
        }
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
