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

import com.getcapacitor.JSObject;

import java.util.ArrayList;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Keeps the receive server alive while the app is in the background.
 * The persistent notification has a "Stop" action and opens BoomShare on tap.
 */
public class BoomShareService extends Service {

    public static final String ACTION_START = "com.boomshare.app.action.START_RECEIVE";
    public static final String ACTION_STOP = "com.boomshare.app.action.STOP_RECEIVE";
    public static final String ACTION_ACCEPT_OFFER = "com.boomshare.app.action.ACCEPT_OFFER";
    public static final String ACTION_DECLINE_OFFER = "com.boomshare.app.action.DECLINE_OFFER";
    public static final String EXTRA_NAME = "name";
    public static final String EXTRA_TRANSFER_ID = "transfer_id";
    private static final String CHANNEL_ID = "boomshare_receive";
    private static final String CHANNEL_OFFERS_ID = "boomshare_offers";
    private static final int NOTIFICATION_ID = 47821;

    private static volatile boolean receiveRunning = false;
    private static volatile TransferServer activeServer = null;
    private static volatile String lastError = null;

    private TransferServer server;
    private WifiManager.MulticastLock multicastLock;
    private final Map<String, Integer> offerNotificationIds = new ConcurrentHashMap<>();

    private final TransferBus.Listener offerBusListener = event -> {
        if (!"receive".equals(event.optString("direction", ""))) return;
        String id = event.optString("id", "");
        if (id.isEmpty()) return;
        String status = event.optString("status", "");
        if ("offered".equals(status)) {
            showOfferNotification(
                id,
                event.optString("fileName", "Файл"),
                event.optLong("fileSize", 0L),
                event.optString("peerName", "Устройство")
            );
        } else if ("started".equals(status) || "done".equals(status) || "error".equals(status) || "cancelled".equals(status)) {
            cancelOfferNotification(id);
        }
    };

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
        TransferBus.addListener(offerBusListener);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null && intent.getAction() != null ? intent.getAction() : ACTION_START;
        if (ACTION_STOP.equals(action)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_ACCEPT_OFFER.equals(action) || ACTION_DECLINE_OFFER.equals(action)) {
            String transferId = intent != null ? intent.getStringExtra(EXTRA_TRANSFER_ID) : null;
            if (transferId != null && !transferId.isEmpty()) {
                cancelOfferNotification(transferId);
                TransferServer current = activeServer;
                if (current != null) {
                    current.respondToOffer(transferId, ACTION_ACCEPT_OFFER.equals(action));
                }
            }
            return receiveRunning ? START_STICKY : START_NOT_STICKY;
        }

        if (intent != null) {
            String name = intent.getStringExtra(EXTRA_NAME);
            if (name != null) {
                String clean = name.replaceAll("[\\x00-\\x1F\\x7F]+", " ").trim();
                if (!clean.isEmpty()) {
                    if (clean.length() > 40) clean = clean.substring(0, 40);
                    SharedPreferences prefs = getSharedPreferences(BoomSharePlugin.PREFS, MODE_PRIVATE);
                    prefs.edit().putString(BoomSharePlugin.KEY_NAME, clean).apply();
                }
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
        TransferServer created = new TransferServer(
            getApplicationContext(),
            BoomSharePlugin.getDeviceId(this),
            this::currentDeviceName,
            this::isAutoAcceptEnabled
        );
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

    private boolean isAutoAcceptEnabled() {
        SharedPreferences prefs = getSharedPreferences(BoomSharePlugin.PREFS, MODE_PRIVATE);
        return prefs.getBoolean(BoomSharePlugin.KEY_AUTO_ACCEPT, false);
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "Приём файлов", NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("Показывает, что BoomShare готов принимать файлы");
        channel.setShowBadge(false);
        manager.createNotificationChannel(channel);

        NotificationChannel offersChannel = new NotificationChannel(CHANNEL_OFFERS_ID, "Входящие файлы", NotificationManager.IMPORTANCE_HIGH);
        offersChannel.setDescription("Запросы на подтверждение входящих файлов");
        manager.createNotificationChannel(offersChannel);
    }

    private void showOfferNotification(String transferId, String fileName, long fileSize, String peerName) {
        try {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager == null) return;
            int notifId = 48000 + ((transferId.hashCode() & 0x7fffffff) % 10000);
            offerNotificationIds.put(transferId, notifId);

            Intent openIntent = new Intent(this, MainActivity.class);
            openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent openPending = PendingIntent.getActivity(this, notifId, openIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

            Intent acceptIntent = new Intent(this, BoomShareService.class);
            acceptIntent.setAction(ACTION_ACCEPT_OFFER);
            acceptIntent.putExtra(EXTRA_TRANSFER_ID, transferId);
            PendingIntent acceptPending = PendingIntent.getService(
                this,
                (transferId.hashCode() * 2) & 0x7fffffff,
                acceptIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );

            Intent declineIntent = new Intent(this, BoomShareService.class);
            declineIntent.setAction(ACTION_DECLINE_OFFER);
            declineIntent.putExtra(EXTRA_TRANSFER_ID, transferId);
            PendingIntent declinePending = PendingIntent.getService(
                this,
                ((transferId.hashCode() * 2) + 1) & 0x7fffffff,
                declineIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );

            Notification notification = new NotificationCompat.Builder(this, CHANNEL_OFFERS_ID)
                .setSmallIcon(R.drawable.ic_stat_boomshare)
                .setContentTitle("Входящий файл от " + peerName)
                .setContentText(fileName + " · " + formatBytes(fileSize))
                .setContentIntent(openPending)
                .setAutoCancel(false)
                .setOngoing(false)
                .setTimeoutAfter(120000L)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .addAction(0, "Принять", acceptPending)
                .addAction(0, "Отклонить", declinePending)
                .build();
            manager.notify(notifId, notification);
        } catch (Exception ignored) {
            // In-app dialog remains available even if notifications are blocked.
        }
    }

    private void cancelOfferNotification(String transferId) {
        Integer notifId = offerNotificationIds.remove(transferId);
        if (notifId == null) return;
        try {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) manager.cancel(notifId);
        } catch (Exception ignored) {
            // Ignore.
        }
    }

    private void cancelAllOfferNotifications() {
        for (String id : new ArrayList<>(offerNotificationIds.keySet())) {
            cancelOfferNotification(id);
        }
    }

    private static String formatBytes(long bytes) {
        if (bytes <= 0) return "0 Б";
        String[] units = new String[] {"Б", "КБ", "МБ", "ГБ", "ТБ"};
        double value = bytes;
        int unit = 0;
        while (value >= 1024 && unit < units.length - 1) {
            value /= 1024.0;
            unit++;
        }
        if (unit == 0) return bytes + " Б";
        return String.format(Locale.ROOT, value < 100 ? "%.1f %s" : "%.0f %s", value, units[unit]);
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
        TransferBus.removeListener(offerBusListener);
        cancelAllOfferNotifications();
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
