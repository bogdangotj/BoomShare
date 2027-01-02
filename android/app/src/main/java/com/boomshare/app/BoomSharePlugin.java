package com.boomshare.app;

import android.Manifest;
import android.app.Activity;
import android.app.DownloadManager;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothSocket;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.webkit.WebView;
import android.provider.OpenableColumns;
import android.provider.Settings;

import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Bridge;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.DatagramPacket;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.NoRouteToHostException;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

@CapacitorPlugin(
    name = "BoomShare",
    permissions = {
        @Permission(
            alias = "bluetooth",
            strings = {Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT}
        ),
        @Permission(
            alias = "bluetoothLegacy",
            strings = {Manifest.permission.ACCESS_FINE_LOCATION}
        ),
        @Permission(alias = "notifications", strings = {Manifest.permission.POST_NOTIFICATIONS}),
        @Permission(alias = "localNetwork", strings = {Manifest.permission.ACCESS_LOCAL_NETWORK})
    }
)
public class BoomSharePlugin extends Plugin {

    public static final String PREFS = "boomshare";
    public static final String KEY_NAME = "device_name";
    public static final String KEY_AUTO_ACCEPT = "auto_accept";
    private static final String KEY_DEVICE_ID = "device_id";
    private static final String DISCOVER_REQUEST = "BOOMSHARE_DISCOVER_V1";
    private static final String DISCOVER_REPLY_PREFIX = "BOOMSHARE_HERE_V1 ";
    private static final String BT_GREETING = "BOOMSHARE_BT_V1";
    private static final UUID BT_UUID = UUID.fromString("8f4d8c4e-6a1b-4c2d-9e3f-5a7b8c9d0e1f");

    private static volatile BoomSharePlugin instance;
    private static final int MAX_SHARED_URIS = 50;
    private static final Object sharedLock = new Object();
    private static final List<String> pendingSharedUris = new ArrayList<>();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Map<String, Closeable> activeOutgoing = new ConcurrentHashMap<>();
    private final Map<String, Boolean> cancelledOutgoing = new ConcurrentHashMap<>();
    private final List<PendingRequest> pendingLocal = new ArrayList<>();
    private final List<PendingRequest> pendingBt = new ArrayList<>();
    private boolean localPermissionInFlight = false;
    private boolean btPermissionInFlight = false;
    private volatile boolean scanning = false;
    private boolean receiverRegistered = false;

    private static class PendingRequest {
        final String action;
        final PluginCall call;

        PendingRequest(String action, PluginCall call) {
            this.action = action;
            this.call = call;
        }
    }

    private final TransferBus.Listener busListener = event -> {
        if (instance != null) instance.notifyListeners("transferEvent", event);
    };

    private final BroadcastReceiver bluetoothReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent == null || intent.getAction() == null) return;
            String action = intent.getAction();
            if (BluetoothDevice.ACTION_FOUND.equals(action)) {
                BluetoothDevice device = getBluetoothDeviceExtra(intent);
                if (device != null) emitBluetoothDevice(device);
            } else if (BluetoothAdapter.ACTION_DISCOVERY_FINISHED.equals(action)) {
                scanning = false;
                BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
                emitBluetoothState(true, adapter != null && adapter.isEnabled(), false, null);
            } else if (BluetoothAdapter.ACTION_STATE_CHANGED.equals(action)) {
                int state = intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, BluetoothAdapter.ERROR);
                boolean enabled = state == BluetoothAdapter.STATE_ON;
                if (!enabled && state != BluetoothAdapter.STATE_TURNING_ON) scanning = false;
                emitBluetoothState(true, enabled, scanning, null);
                if (enabled) restartBtListenerIfRunning();
            } else if (BluetoothDevice.ACTION_BOND_STATE_CHANGED.equals(action)) {
                BluetoothDevice device = getBluetoothDeviceExtra(intent);
                if (device != null) emitBluetoothDevice(device);
            }
        }
    };

    // ----------------------------------------------------------- Lifecycle

    @Override
    public void load() {
        instance = this;
        TransferBus.addListener(busListener);
        try {
            IntentFilter filter = new IntentFilter();
            filter.addAction(BluetoothDevice.ACTION_FOUND);
            filter.addAction(BluetoothAdapter.ACTION_DISCOVERY_FINISHED);
            filter.addAction(BluetoothAdapter.ACTION_STATE_CHANGED);
            filter.addAction(BluetoothDevice.ACTION_BOND_STATE_CHANGED);
            ContextCompat.registerReceiver(getContext(), bluetoothReceiver, filter, ContextCompat.RECEIVER_EXPORTED);
            receiverRegistered = true;
        } catch (Exception ignored) {
            // Bluetooth events are optional.
        }
    }

    @Override
    protected void handleOnDestroy() {
        mainHandler.removeCallbacksAndMessages(null);
        if (instance == this) instance = null;
        TransferBus.removeListener(busListener);
        if (receiverRegistered) {
            try {
                getContext().unregisterReceiver(bluetoothReceiver);
            } catch (Exception ignored) {
                // Ignore.
            }
            receiverRegistered = false;
        }
        super.handleOnDestroy();
    }

    public static void emitReceiveState(final boolean running, final JSONObject network, final String error) {
        final BoomSharePlugin plugin = instance;
        if (plugin == null) return;
        plugin.mainHandler.post(() -> {
            JSObject data = new JSObject();
            data.put("running", running);
            if (network != null) {
                JSObject net = new JSObject();
                JSONArray ips = network.optJSONArray("ips");
                net.put("ips", ips != null ? ips : new JSONArray());
                net.put("port", network.optInt("port", TransferServer.HTTP_PORT_START));
                net.put("downloadDir", network.optString("downloadDir", "Загрузки › KostylShare"));
                data.put("network", net);
            }
            if (error != null) data.put("error", error);
            try {
                plugin.notifyListeners("receiveState", data);
            } catch (Exception ignored) {
                // Ignore.
            }
        });
    }

    // ------------------------------------------------------ Shared helpers

    private static Uri getSharedUriExtra(Intent intent) {
        if (Build.VERSION.SDK_INT >= 33) {
            try {
                return intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
            } catch (Exception ignored) {
                // Fall back to the deprecated lookup below.
            }
        }
        return intent.getParcelableExtra(Intent.EXTRA_STREAM);
    }

    private static ArrayList<Uri> getSharedUriListExtra(Intent intent) {
        if (Build.VERSION.SDK_INT >= 33) {
            try {
                return intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri.class);
            } catch (Exception ignored) {
                // Fall back to the deprecated lookup below.
            }
        }
        return intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
    }

    /** Collects content URIs from an ACTION_SEND / ACTION_SEND_MULTIPLE share intent. */
    public static void captureShareIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) return;
        List<Uri> incoming = new ArrayList<>();
        try {
            if (Intent.ACTION_SEND.equals(action)) {
                Uri stream = getSharedUriExtra(intent);
                if (stream != null) incoming.add(stream);
            } else {
                ArrayList<Uri> streams = getSharedUriListExtra(intent);
                if (streams != null) {
                    for (Uri uri : streams) {
                        if (uri != null) incoming.add(uri);
                    }
                }
            }
            if (incoming.isEmpty()) {
                ClipData clip = intent.getClipData();
                if (clip != null) {
                    for (int i = 0; i < clip.getItemCount(); i++) {
                        Uri uri = clip.getItemAt(i).getUri();
                        if (uri != null) incoming.add(uri);
                    }
                }
            }
        } catch (Exception ignored) {
            // Ignore malformed share intents.
        }
        if (incoming.isEmpty()) return;
        synchronized (sharedLock) {
            for (Uri uri : incoming) {
                String raw = uri != null ? uri.toString() : "";
                if (raw.isEmpty() || pendingSharedUris.contains(raw)) continue;
                while (pendingSharedUris.size() >= MAX_SHARED_URIS) pendingSharedUris.remove(0);
                pendingSharedUris.add(raw);
            }
        }
        final BoomSharePlugin plugin = instance;
        if (plugin != null) plugin.mainHandler.post(() -> plugin.notifyListeners("sharedFiles", new JSObject()));
    }

    @PluginMethod
    public void getSharedFiles(PluginCall call) {
        List<String> uris;
        synchronized (sharedLock) {
            uris = new ArrayList<>(pendingSharedUris);
            pendingSharedUris.clear();
        }
        JSONArray files = new JSONArray();
        for (String raw : uris) {
            try {
                files.put(fileRefJson(Uri.parse(raw)));
            } catch (Exception ignored) {
                // Skip files that can no longer be read.
            }
        }
        JSObject response = new JSObject();
        response.put("files", files);
        call.resolve(response);
    }

    public static String getAppVersion(Context context) {
        if (context == null) return "1.3.2";
        try {
            PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            if (info.versionName != null && !info.versionName.isEmpty()) return info.versionName;
        } catch (Exception ignored) {
            // Fall back to the bundled version.
        }
        return "1.3.2";
    }

    public static String getDefaultDeviceName() {
        String model = Build.MODEL;
        if (model == null || model.trim().isEmpty()) return "Android";
        model = model.trim();
        return model.length() > 40 ? model.substring(0, 40) : model;
    }

    public static String getDeviceId(Context context) {
        if (context == null) return "android-unknown";
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String id = null;
        try {
            id = Settings.Secure.getString(context.getContentResolver(), Settings.Secure.ANDROID_ID);
        } catch (Exception ignored) {
            // Fall back to a generated id.
        }
        if (id == null || id.trim().isEmpty()) {
            id = prefs.getString(KEY_DEVICE_ID, null);
            if (id == null) {
                id = UUID.randomUUID().toString();
                prefs.edit().putString(KEY_DEVICE_ID, id).apply();
            }
        }
        return "android-" + id;
    }

    private String cleanName(String value) {
        if (value == null) return "";
        String name = value.replaceAll("[\\x00-\\x1F\\x7F]+", " ").trim();
        return name.length() > 40 ? name.substring(0, 40) : name;
    }

    private void saveName(String name) {
        Context ctx = getContext();
        if (ctx != null) ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_NAME, name).apply();
    }

    private boolean isGranted(String permission) {
        Context ctx = getContext();
        return ctx != null && ContextCompat.checkSelfPermission(ctx, permission) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean needsLocalNetworkPermission() {
        return Build.VERSION.SDK_INT >= 37 && !isGranted(Manifest.permission.ACCESS_LOCAL_NETWORK);
    }

    private boolean needsBluetoothPermissions() {
        if (Build.VERSION.SDK_INT >= 31) {
            return !isGranted(Manifest.permission.BLUETOOTH_SCAN) || !isGranted(Manifest.permission.BLUETOOTH_CONNECT);
        }
        if (Build.VERSION.SDK_INT >= 23) return !isGranted(Manifest.permission.ACCESS_FINE_LOCATION);
        return false;
    }

    private boolean hasBluetoothConnectPermission() {
        return Build.VERSION.SDK_INT < 31 || isGranted(Manifest.permission.BLUETOOTH_CONNECT);
    }

    private void restartBtListenerIfRunning() {
        if (!BoomShareService.isReceiveRunning() || !hasBluetoothConnectPermission()) return;
        TransferServer server = BoomShareService.getActiveServer();
        if (server != null) server.startBluetoothListener();
    }

    private JSObject getNetworkInfoNow() {
        TransferServer server = BoomShareService.getActiveServer();
        JSONObject network = server != null ? server.networkJson() : null;
        JSObject result = new JSObject();
        JSONArray ips = network != null ? network.optJSONArray("ips") : null;
        result.put("ips", ips != null && ips.length() > 0 ? ips : new JSONArray(getLocalIps()));
        result.put("port", network != null ? network.optInt("port", TransferServer.HTTP_PORT_START) : TransferServer.HTTP_PORT_START);
        result.put("downloadDir", network != null ? network.optString("downloadDir", "Загрузки › KostylShare") : "Загрузки › KostylShare");
        return result;
    }

    private BluetoothDevice getBluetoothDeviceExtra(Intent intent) {
        if (Build.VERSION.SDK_INT >= 33) {
            return intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice.class);
        }
        return intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
    }

    private String bluetoothPermissionAlias() {
        return Build.VERSION.SDK_INT >= 31 ? "bluetooth" : "bluetoothLegacy";
    }

    private List<String> getLocalIps() {
        return TransferServer.getLocalIpsSorted();
    }

    private String getDynamicSeed() {
        if (Build.VERSION.SDK_INT < 31) return null;
        try {
            Context ctx = getContext();
            if (ctx == null) return null;
            int id = ctx.getResources().getIdentifier("system_accent1_500", "color", "android");
            if (id == 0) id = ctx.getResources().getIdentifier("system_accent1_600", "color", "android");
            if (id == 0) return null;
            int color = ContextCompat.getColor(ctx, id);
            return String.format(Locale.ROOT, "#%06X", color & 0xFFFFFF);
        } catch (Exception ignored) {
            return null;
        }
    }

    private static String encodeHeader(String value) {
        try {
            return java.net.URLEncoder.encode(value == null ? "" : value, "UTF-8").replace("+", "%20");
        } catch (Exception ignored) {
            return "";
        }
    }

    private static String sanitizeHeaderValue(String value) {
        if (value == null) return "";
        return value.replaceAll("[\\x00-\\x1F\\x7F]+", " ").replaceAll("\\s+", " ").trim();
    }

    private static String normalizeHost(String host) {
        String clean = sanitizeHeaderValue(host);
        if (clean.startsWith("[") && clean.endsWith("]") && clean.length() > 2) {
            return clean.substring(1, clean.length() - 1);
        }
        return clean;
    }

    private static String cleanDisplayIp(String ip) {
        if (ip == null) return "";
        return ip.startsWith("::ffff:") ? ip.substring(7) : ip;
    }

    private static boolean isAllowedGithubUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.isEmpty()) return false;
        try {
            URI uri = new URI(rawUrl);
            if (!"https".equalsIgnoreCase(uri.getScheme())) return false;
            if (uri.getUserInfo() != null && !uri.getUserInfo().isEmpty()) return false;
            String host = uri.getHost();
            if (host == null) return false;
            String lower = host.toLowerCase(Locale.ROOT);
            return "github.com".equals(lower) || "objects.githubusercontent.com".equals(lower) || "api.github.com".equals(lower);
        } catch (Exception ignored) {
            return false;
        }
    }

    private static String guessMime(String name) {
        String lower = name == null ? "" : name.toLowerCase(Locale.ROOT);
        int dot = lower.lastIndexOf('.');
        String ext = dot >= 0 ? lower.substring(dot + 1) : "";
        switch (ext) {
            case "jpg":
            case "jpeg": return "image/jpeg";
            case "png": return "image/png";
            case "gif": return "image/gif";
            case "webp": return "image/webp";
            case "avif": return "image/avif";
            case "bmp": return "image/bmp";
            case "heic": return "image/heic";
            case "svg": return "image/svg+xml";
            case "mp4": return "video/mp4";
            case "mkv": return "video/x-matroska";
            case "mov": return "video/quicktime";
            case "avi": return "video/x-msvideo";
            case "webm": return "video/webm";
            case "3gp": return "video/3gpp";
            case "mp3": return "audio/mpeg";
            case "flac": return "audio/flac";
            case "wav": return "audio/wav";
            case "m4a": return "audio/mp4";
            case "aac": return "audio/aac";
            case "ogg": return "audio/ogg";
            case "pdf": return "application/pdf";
            case "zip": return "application/zip";
            case "rar": return "application/vnd.rar";
            case "7z": return "application/x-7z-compressed";
            case "tar": return "application/x-tar";
            case "gz": return "application/gzip";
            case "apk": return "application/vnd.android.package-archive";
            case "txt": return "text/plain";
            case "md": return "text/markdown";
            case "json": return "application/json";
            case "xml": return "application/xml";
            case "csv": return "text/csv";
            case "rtf": return "application/rtf";
            case "doc": return "application/msword";
            case "docx": return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
            case "xls": return "application/vnd.ms-excel";
            case "xlsx": return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
            case "ppt": return "application/vnd.ms-powerpoint";
            case "pptx": return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
            default: return "application/octet-stream";
        }
    }

    private static void closeQuietly(Closeable closeable) {
        if (closeable == null) return;
        try {
            closeable.close();
        } catch (Exception ignored) {
            // Ignore.
        }
    }

    private static String readLine(InputStream in, int maxBytes) throws IOException {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream(64);
        int value;
        while ((value = in.read()) != -1) {
            if (value == '\n') return new String(buffer.toByteArray(), StandardCharsets.UTF_8);
            if (value == '\r') continue;
            if (buffer.size() >= maxBytes) return null;
            buffer.write(value);
        }
        return null;
    }

    private long resolveSize(String uriString, long declared) {
        if (declared > 0) return declared;
        Context ctx = getContext();
        if (ctx == null) return declared >= 0 ? declared : -1;
        try (AssetFileDescriptor afd = ctx.getContentResolver().openAssetFileDescriptor(Uri.parse(uriString), "r")) {
            if (afd != null && afd.getLength() >= 0) return afd.getLength();
        } catch (Exception ignored) {
            // Unknown size.
        }
        return declared >= 0 ? declared : -1;
    }

    // -------------------------------------------------------------- Init

    @PluginMethod
    public void init(PluginCall call) {
        JSObject result = new JSObject();
        result.put("platform", "android");
        result.put("defaultName", getDefaultDeviceName());
        result.put("appVersion", getAppVersion(getContext()));
        result.put("deviceId", getDeviceId(getContext()));
        String seed = getDynamicSeed();
        if (seed != null) result.put("dynamicSeed", seed);
        result.put("receiveRunning", BoomShareService.isReceiveRunning());
        Context ctx = getContext();
        boolean autoAccept = ctx != null && ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_AUTO_ACCEPT, false);
        result.put("autoAccept", autoAccept);
        result.put("network", getNetworkInfoNow());
        restartBtListenerIfRunning();
        call.resolve(result);
    }

    @PluginMethod
    public void setAutoAccept(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        Context ctx = getContext();
        if (ctx != null) {
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_AUTO_ACCEPT, enabled).apply();
        }
        JSObject result = new JSObject();
        result.put("autoAccept", enabled);
        call.resolve(result);
    }

    @PluginMethod
    public void getNetworkInfo(PluginCall call) {
        String raw = call.getString("name");
        if (raw != null && !raw.trim().isEmpty()) saveName(cleanName(raw));
        call.resolve(getNetworkInfoNow());
    }

    @PluginMethod
    public void setDeviceName(PluginCall call) {
        String name = cleanName(call.getString("name"));
        if (name.isEmpty()) {
            call.reject("Имя устройства не может быть пустым.", "BAD_REQUEST");
            return;
        }
        saveName(name);
        restartBtListenerIfRunning();
        call.resolve();
    }

    // ------------------------------------------------------- Permissions

    private void runWithLocalNetwork(PluginCall call, String action) {
        if (!needsLocalNetworkPermission()) {
            performDeviceAction(action, call);
            return;
        }
        boolean startRequest = false;
        synchronized (pendingLocal) {
            pendingLocal.add(new PendingRequest(action, call));
            if (!localPermissionInFlight) {
                localPermissionInFlight = true;
                startRequest = true;
            }
        }
        if (startRequest) requestPermissionForAlias("localNetwork", call, "localNetworkActionCallback");
    }

    @PermissionCallback
    private void localNetworkActionCallback(PluginCall call) {
        boolean granted = !needsLocalNetworkPermission();
        List<PendingRequest> batch;
        synchronized (pendingLocal) {
            batch = new ArrayList<>(pendingLocal);
            pendingLocal.clear();
            localPermissionInFlight = false;
        }
        if (batch.isEmpty()) {
            if (!granted && call != null) call.reject("Нужно разрешение на доступ к локальной сети.", "PERMISSION_DENIED");
            return;
        }
        for (PendingRequest request : batch) {
            if (granted) performDeviceAction(request.action, request.call);
            else request.call.reject("Нужно разрешение на доступ к локальной сети. Разрешите его в настройках приложения.", "PERMISSION_DENIED");
        }
    }

    private void performDeviceAction(String action, PluginCall call) {
        if ("startReceive".equals(action)) requestNotificationsOrStart(call);
        else if ("discover".equals(action)) doDiscover(call);
        else if ("probe".equals(action)) doProbe(call);
        else if ("send".equals(action)) doSendFiles(call);
    }

    private void requestNotificationsOrStart(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && !isGranted(Manifest.permission.POST_NOTIFICATIONS)) {
            requestPermissionForAlias("notifications", call, "notificationsCallback");
        } else {
            doStartReceive(call);
        }
    }

    @PermissionCallback
    private void notificationsCallback(PluginCall call) {
        // Let the permission dialog fully dismiss before starting the foreground service,
        // otherwise the WebView can stay black after the dialog closes.
        restoreWebViewSoon();
        mainHandler.postDelayed(() -> {
            restoreWebViewSoon();
            doStartReceive(call);
        }, 300);
        mainHandler.postDelayed(this::restoreWebViewSoon, 700);
    }

    private void restoreWebViewSoon() {
        try {
            Bridge bridge = getBridge();
            WebView webView = bridge != null ? bridge.getWebView() : null;
            if (webView == null) return;
            webView.onResume();
            webView.resumeTimers();
            webView.setVisibility(View.VISIBLE);
            webView.setAlpha(1f);
            webView.requestLayout();
            webView.invalidate();
            webView.post(() -> {
                webView.requestLayout();
                webView.invalidate();
            });
        } catch (Exception ignored) {
            // WebView recovery is best-effort.
        }
    }

    // ----------------------------------------------------------- Receiving

    @PluginMethod
    public void startReceive(PluginCall call) {
        runWithLocalNetwork(call, "startReceive");
    }

    private void doStartReceive(final PluginCall call) {
        final Context ctx = getContext();
        if (ctx == null) {
            call.reject("Приложение недоступно.", "NO_CONTEXT");
            return;
        }
        String name = cleanName(call.getString("name"));
        if (name.isEmpty()) name = getDefaultDeviceName();
        saveName(name);
        Intent intent = new Intent(ctx, BoomShareService.class);
        intent.setAction(BoomShareService.ACTION_START);
        intent.putExtra(BoomShareService.EXTRA_NAME, name);
        try {
            ContextCompat.startForegroundService(ctx, intent);
        } catch (Exception error) {
            call.reject("Не удалось запустить приём: " + error.getMessage(), "START_FAILED");
            return;
        }
        new Thread(() -> {
            boolean runningNow = false;
            for (int i = 0; i < 70; i++) {
                if (BoomShareService.isReceiveRunning()) {
                    runningNow = true;
                    break;
                }
                if (BoomShareService.getLastError() != null) break;
                try {
                    Thread.sleep(25);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
            JSObject result = getNetworkInfoNow();
            result.put("running", runningNow);
            if (!runningNow) {
                String error = BoomShareService.getLastError();
                result.put("error", error != null ? error : "Не удалось запустить приём файлов.");
            }
            call.resolve(result);
        }, "BoomShare-StartReceive").start();
    }

    @PluginMethod
    public void stopReceive(final PluginCall call) {
        final Context ctx = getContext();
        if (ctx == null) {
            call.resolve();
            return;
        }
        try {
            ctx.stopService(new Intent(ctx, BoomShareService.class));
        } catch (Exception ignored) {
            // Ignore.
        }
        new Thread(() -> {
            for (int i = 0; i < 80 && BoomShareService.isReceiveRunning(); i++) {
                try {
                    Thread.sleep(20);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
            call.resolve();
        }, "BoomShare-StopReceive").start();
    }

    // ----------------------------------------------------------- Discovery

    @PluginMethod
    public void discover(PluginCall call) {
        runWithLocalNetwork(call, "discover");
    }

    private void doDiscover(final PluginCall call) {
        new Thread(() -> {
            Map<String, JSONObject> peers = new LinkedHashMap<>();
            DatagramSocket socket = null;
            try {
                socket = new DatagramSocket();
                socket.setBroadcast(true);
                socket.setSoTimeout(300);
                byte[] request = DISCOVER_REQUEST.getBytes(StandardCharsets.UTF_8);
                List<InetAddress> targets = new ArrayList<>();
                try {
                    targets.add(InetAddress.getByName("255.255.255.255"));
                } catch (Exception ignored) {
                    // No limited broadcast.
                }
                try {
                    Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
                    while (interfaces != null && interfaces.hasMoreElements()) {
                        NetworkInterface nif = interfaces.nextElement();
                        if (!nif.isUp() || nif.isLoopback()) continue;
                        String lowerName = nif.getName().toLowerCase(Locale.ROOT);
                        if (lowerName.startsWith("rmnet") || lowerName.startsWith("dummy") || lowerName.startsWith("tun") || lowerName.startsWith("tap") || lowerName.startsWith("ppp")) continue;
                        for (InterfaceAddress address : nif.getInterfaceAddresses()) {
                            InetAddress broadcast = address.getBroadcast();
                            if (broadcast != null && !targets.contains(broadcast)) targets.add(broadcast);
                        }
                    }
                } catch (Exception ignored) {
                    // Use the limited broadcast only.
                }
                for (InetAddress target : targets) {
                    try {
                        socket.send(new DatagramPacket(request, request.length, target, TransferServer.DISCOVERY_PORT));
                    } catch (Exception ignored) {
                        // Some interfaces reject broadcast.
                    }
                }
                long startedAt = System.currentTimeMillis();
                long deadline = startedAt + 1700;
                long secondBurstAt = startedAt + 450;
                boolean secondBurstSent = false;
                byte[] buffer = new byte[4096];
                String selfId = getDeviceId(getContext());
                while (System.currentTimeMillis() < deadline) {
                    if (!secondBurstSent && System.currentTimeMillis() >= secondBurstAt) {
                        secondBurstSent = true;
                        for (InetAddress target : targets) {
                            try {
                                socket.send(new DatagramPacket(request, request.length, target, TransferServer.DISCOVERY_PORT));
                            } catch (Exception ignored) {
                                // Best-effort retry burst.
                            }
                        }
                    }
                    DatagramPacket packet = new DatagramPacket(buffer, buffer.length);
                    try {
                        socket.receive(packet);
                    } catch (SocketTimeoutException ignored) {
                        continue;
                    } catch (Exception ignored) {
                        break;
                    }
                    String text = new String(packet.getData(), packet.getOffset(), packet.getLength(), StandardCharsets.UTF_8);
                    if (!text.startsWith(DISCOVER_REPLY_PREFIX)) continue;
                    try {
                        JSONObject data = new JSONObject(text.substring(DISCOVER_REPLY_PREFIX.length()));
                        if (!"BoomShare".equals(data.optString("app"))) continue;
                        String id = data.optString("id");
                        int port = data.optInt("port", 0);
                        if (id.isEmpty() || id.equals(selfId) || port <= 0 || port > 65535) continue;
                        if (packet.getAddress() == null) continue;
                        String host = cleanDisplayIp(packet.getAddress().getHostAddress());
                        String name = sanitizeHeaderValue(data.optString("name", "Устройство"));
                        if (name.length() > 64) name = name.substring(0, 64);
                        if (name.isEmpty()) name = "Устройство";
                        String kind = "pc".equals(data.optString("deviceType")) ? "computer" : "phone";
                        peers.put(id, peerJson(id, name, host, port, "wifi", kind, null, null));
                    } catch (Exception ignored) {
                        // Ignore malformed replies.
                    }
                }
            } catch (Exception ignored) {
                // Returns whatever was found.
            } finally {
                if (socket != null) socket.close();
            }
            JSObject result = new JSObject();
            result.put("peers", new JSONArray(peers.values()));
            call.resolve(result);
        }, "BoomShare-Discover").start();
    }

    @PluginMethod
    public void probe(PluginCall call) {
        runWithLocalNetwork(call, "probe");
    }

    private void doProbe(final PluginCall call) {
        String rawHost = call.getString("host");
        final String host = rawHost != null ? rawHost.trim() : "";
        Integer rawPort = call.getInt("port");
        final int port = rawPort != null ? rawPort : TransferServer.HTTP_PORT_START;
        new Thread(() -> {
            JSONObject peer = probeHost(host, port);
            JSObject result = new JSObject();
            if (peer != null) result.put("peer", peer);
            else result.put("peer", JSONObject.NULL);
            call.resolve(result);
        }, "BoomShare-Probe").start();
    }

    private JSONObject probeHost(String host, int port) {
        String cleanHost = normalizeHost(host);
        if (cleanHost.isEmpty() || port < 1 || port > 65535) return null;
        Socket socket = null;
        try {
            socket = new Socket();
            socket.connect(new InetSocketAddress(cleanHost, port), 2500);
            socket.setSoTimeout(3000);
            String hostHeader = cleanHost.contains(":") ? "[" + cleanHost + "]" : cleanHost;
            String request = "GET /api/ping HTTP/1.1\r\nHost: " + hostHeader + ":" + port + "\r\nConnection: close\r\n\r\n";
            OutputStream out = socket.getOutputStream();
            out.write(request.getBytes(StandardCharsets.US_ASCII));
            out.flush();
            InputStream in = new BufferedInputStream(socket.getInputStream());
            String statusLine = readLine(in, 1024);
            if (statusLine == null || !statusLine.contains(" 200")) return null;
            Map<String, String> headers = new HashMap<>();
            String line;
            while ((line = readLine(in, 4096)) != null && !line.isEmpty()) {
                int colon = line.indexOf(':');
                if (colon > 0) headers.put(line.substring(0, colon).trim().toLowerCase(Locale.ROOT), line.substring(colon + 1).trim());
            }
            String body = readResponseBody(in, headers);
            if (body == null) return null;
            JSONObject data = new JSONObject(body);
            String id = data.optString("id");
            if (!"BoomShare".equals(data.optString("app")) || id.isEmpty() || id.equals(getDeviceId(getContext()))) return null;
            String name = sanitizeHeaderValue(data.optString("name", "Устройство"));
            if (name.length() > 64) name = name.substring(0, 64);
            if (name.isEmpty()) name = "Устройство";
            String kind = "pc".equals(data.optString("deviceType")) ? "computer" : "phone";
            return peerJson(id, name, cleanDisplayIp(cleanHost), port, "wifi", kind, null, null);
        } catch (Exception ignored) {
            return null;
        } finally {
            closeQuietly(socket);
        }
    }

    private static String readResponseBody(InputStream in, Map<String, String> headers) {
        try {
            long contentLength = -1;
            String rawLength = headers.get("content-length");
            if (rawLength != null) {
                try {
                    contentLength = Long.parseLong(rawLength.trim());
                } catch (Exception ignored) {
                    contentLength = -1;
                }
            }
            if (contentLength < 0 || contentLength > 65536) return null;
            ByteArrayOutputStream buffer = new ByteArrayOutputStream((int) contentLength);
            byte[] chunk = new byte[4096];
            long remaining = contentLength;
            while (remaining > 0) {
                int read = in.read(chunk, 0, (int) Math.min(chunk.length, remaining));
                if (read < 0) break;
                buffer.write(chunk, 0, read);
                remaining -= read;
            }
            if (remaining > 0) return null;
            return new String(buffer.toByteArray(), StandardCharsets.UTF_8);
        } catch (Exception ignored) {
            return null;
        }
    }

    private static JSONObject peerJson(String id, String name, String host, int port, String transport, String kind, Boolean paired, String address) throws JSONException {
        JSONObject peer = new JSONObject();
        peer.put("id", id);
        peer.put("name", name == null || name.isEmpty() ? "Устройство" : name);
        peer.put("host", host == null ? "" : host);
        peer.put("port", port);
        peer.put("transport", transport);
        if (kind != null) peer.put("kind", kind);
        if (paired != null) peer.put("paired", paired);
        if (address != null) peer.put("address", address);
        return peer;
    }

    // ------------------------------------------------------------ Sending

    @PluginMethod
    public void sendFiles(PluginCall call) {
        runWithLocalNetwork(call, "send");
    }

    private void doSendFiles(final PluginCall call) {
        String rawBatch = call.getString("batchId");
        final String batchId = rawBatch != null ? rawBatch : "";
        JSONObject peerRaw = call.getObject("peer");
        final JSONObject peer = peerRaw != null ? peerRaw : new JSONObject();
        String sender = cleanName(call.getString("senderName"));
        final String senderName = sender.isEmpty() ? getDefaultDeviceName() : sender;
        JSArray itemsRaw = call.getArray("items");
        final JSONArray items = itemsRaw != null ? itemsRaw : new JSONArray();
        if (peer.optString("host", "").isEmpty() || items.length() == 0) {
            call.reject("Некорректные данные для отправки.", "BAD_REQUEST");
            return;
        }
        new Thread(() -> {
            for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.optJSONObject(i);
                if (item == null) continue;
                String id = item.optString("id", "");
                if (id.isEmpty()) id = UUID.randomUUID().toString();
                if ("bluetooth".equals(peer.optString("transport", "wifi"))) sendBluetoothItem(id, batchId, peer, senderName, item);
                else sendWifiItem(id, batchId, peer, senderName, item);
            }
            call.resolve();
        }, "BoomShare-Send").start();
    }

    @PluginMethod
    public void cancelTransfer(PluginCall call) {
        String id = call.getString("id");
        if (id == null || id.isEmpty()) {
            call.resolve();
            return;
        }
        if (cancelledOutgoing.size() >= 256) cancelledOutgoing.clear();
        cancelledOutgoing.put(id, Boolean.TRUE);
        Closeable active = activeOutgoing.remove(id);
        if (active != null) closeQuietly(active);
        BoomShareService.cancelIncoming(id);
        call.resolve();
    }

    @PluginMethod
    public void respondOffer(PluginCall call) {
        String id = call.getString("id");
        Boolean accept = call.getBoolean("accept");
        TransferServer server = BoomShareService.getActiveServer();
        boolean handled = id != null && !id.isEmpty() && server != null && server.respondToOffer(id, Boolean.TRUE.equals(accept));
        JSObject result = new JSObject();
        result.put("ok", handled);
        call.resolve(result);
    }

    private void emitTransfer(String id, String batchId, String direction, String transport, String status, String fileName, long fileSize, long bytes, String mime, String peerName, String host, String error, String uri, String path) {
        emitTransfer(id, batchId, direction, transport, status, fileName, fileSize, bytes, mime, peerName, host, error, uri, path, false);
    }

    private void emitTransfer(String id, String batchId, String direction, String transport, String status, String fileName, long fileSize, long bytes, String mime, String peerName, String host, String error, String uri, String path, boolean waiting) {
        JSONObject event = new JSONObject();
        try {
            event.put("id", id);
            if (batchId != null && !batchId.isEmpty()) event.put("batchId", batchId);
            event.put("direction", direction);
            event.put("transport", transport);
            event.put("status", status);
            if (waiting) event.put("waiting", true);
            event.put("fileName", fileName);
            event.put("fileSize", fileSize);
            event.put("bytes", bytes);
            if (mime != null) event.put("mime", mime);
            event.put("peerName", peerName);
            if (host != null) event.put("host", host);
            if (error != null) event.put("error", error);
            if (uri != null) event.put("uri", uri);
            if (path != null) event.put("path", path);
            event.put("timestamp", System.currentTimeMillis());
        } catch (JSONException ignored) {
            // Ignore.
        }
        TransferBus.publish(event);
    }

    private void sendWifiItem(String id, String batchId, JSONObject peer, String senderName, JSONObject item) {
        String fileName = item.optString("name", "file");
        if (fileName.isEmpty()) fileName = "file";
        String mime = sanitizeHeaderValue(item.optString("mime", "application/octet-stream"));
        if (mime.isEmpty()) mime = "application/octet-stream";
        String uriString = item.optString("uri", "");
        String host = normalizeHost(peer.optString("host", ""));
        int port = peer.optInt("port", 0);
        String peerName = peer.optString("name", "Устройство");
        if (peerName.isEmpty()) peerName = "Устройство";
        long size = item.optLong("size", 0);

        Socket socket = null;
        InputStream source = null;
        OutputStream out = null;
        boolean done = false;
        long bytes = 0;
        long lastEmit = 0;
        emitTransfer(id, batchId, "send", "wifi", "started", fileName, size, 0, mime, peerName, host, null, null, null, size > 0);
        try {
            Context ctx = getContext();
            if (ctx == null) throw new IOException("Приложение недоступно.");
            if (uriString.isEmpty()) throw new IOException("Файл недоступен для чтения.");
            size = resolveSize(uriString, size);
            if (size < 0) throw new IOException("Не удалось определить размер файла.");
            source = ctx.getContentResolver().openInputStream(Uri.parse(uriString));
            if (source == null) throw new IOException("Файл недоступен для чтения.");

            socket = new Socket();
            activeOutgoing.put(id, socket);
            socket.connect(new InetSocketAddress(host, port), 8000);
            if (cancelledOutgoing.containsKey(id)) throw new IOException("cancelled");
            socket.setSoTimeout(150000);
            socket.setTcpNoDelay(true);
            out = new BufferedOutputStream(socket.getOutputStream(), 128 * 1024);
            BufferedInputStream in = new BufferedInputStream(socket.getInputStream());

            String safeTransferId = sanitizeHeaderValue(id);
            String safeDeviceId = sanitizeHeaderValue(getDeviceId(getContext()));
            String hostHeader = host.contains(":") && !host.startsWith("[") ? "[" + host + "]" : host;
            boolean useExpectContinue = size > 0;
            String header = "POST /api/upload HTTP/1.1\r\n"
                + "Host: " + hostHeader + ":" + port + "\r\n"
                + "Content-Type: " + mime + "\r\n"
                + "Content-Length: " + size + "\r\n"
                + (useExpectContinue ? "Expect: 100-continue\r\n" : "")
                + "Connection: close\r\n"
                + "X-Boom-Id: " + safeDeviceId + "\r\n"
                + "X-Boom-Name: " + encodeHeader(senderName) + "\r\n"
                + "X-Boom-File-Name: " + encodeHeader(fileName) + "\r\n"
                + "X-Boom-File-Size: " + size + "\r\n"
                + "X-Boom-Mime: " + encodeHeader(mime) + "\r\n"
                + "X-Boom-Transfer-Id: " + safeTransferId + "\r\n\r\n";
            out.write(header.getBytes(StandardCharsets.UTF_8));
            out.flush();

            if (useExpectContinue) {
                String interimLine = readLine(in, 2048);
                if (interimLine == null) throw new IOException("Соединение прервано.");
                int interimCode = parseStatusCode(interimLine);
                Map<String, String> interimHeaders = readHeaders(in);
                if (interimCode != 100) {
                    throw new IOException(extractServerError(in, interimHeaders));
                }
                if (cancelledOutgoing.containsKey(id)) throw new IOException("cancelled");
                emitTransfer(id, batchId, "send", "wifi", "started", fileName, size, 0, mime, peerName, host, null, null, null, false);
            }

            byte[] buffer = new byte[128 * 1024];
            int read;
            while ((read = source.read(buffer)) != -1) {
                out.write(buffer, 0, read);
                bytes += read;
                long now = System.currentTimeMillis();
                if (now - lastEmit >= 100) {
                    lastEmit = now;
                    emitTransfer(id, batchId, "send", "wifi", "progress", fileName, size, bytes, mime, peerName, host, null, null, null, false);
                }
                if (cancelledOutgoing.containsKey(id)) throw new IOException("cancelled");
            }
            out.flush();
            if (bytes != size) throw new IOException("Размер файла изменился во время отправки.");

            String statusLine = readLine(in, 2048);
            if (statusLine == null) throw new IOException("Соединение прервано.");
            int statusCode = parseStatusCode(statusLine);
            Map<String, String> responseHeaders = readHeaders(in);
            if (statusCode != 200) {
                throw new IOException(extractServerError(in, responseHeaders));
            }
            done = true;
            emitTransfer(id, batchId, "send", "wifi", "done", fileName, size, bytes, mime, peerName, host, null, null, null, false);
        } catch (Exception error) {
            if (!done) {
                boolean cancelled = cancelledOutgoing.remove(id) != null || "cancelled".equals(error.getMessage());
                if (cancelled) {
                    emitTransfer(id, batchId, "send", "wifi", "cancelled", fileName, size, bytes, mime, peerName, host, null, null, null);
                } else {
                    emitTransfer(id, batchId, "send", "wifi", "error", fileName, size, bytes, mime, peerName, host, friendlyError(error), null, null);
                }
            }
        } finally {
            activeOutgoing.remove(id);
            cancelledOutgoing.remove(id);
            closeQuietly(source);
            closeQuietly(out);
            closeQuietly(socket);
        }
    }

    private static int parseStatusCode(String statusLine) {
        String[] statusParts = statusLine.split(" ");
        try {
            return Integer.parseInt(statusParts.length > 1 ? statusParts[1] : "0");
        } catch (Exception ignored) {
            return 0;
        }
    }

    private static Map<String, String> readHeaders(InputStream in) throws IOException {
        Map<String, String> headers = new HashMap<>();
        String line;
        while ((line = readLine(in, 4096)) != null && !line.isEmpty()) {
            int colon = line.indexOf(':');
            if (colon > 0) headers.put(line.substring(0, colon).trim().toLowerCase(Locale.ROOT), line.substring(colon + 1).trim());
        }
        return headers;
    }

    private static String extractServerError(InputStream in, Map<String, String> responseHeaders) {
        String message = "Устройство отклонило файл.";
        String body = readResponseBody(in, responseHeaders);
        if (body != null && !body.isEmpty()) {
            try {
                String serverError = new JSONObject(body).optString("error", "");
                if (!serverError.isEmpty()) message = serverError;
            } catch (Exception ignored) {
                // Keep the generic message.
            }
        }
        return message;
    }

    private void sendBluetoothItem(String id, String batchId, JSONObject peer, String senderName, JSONObject item) {
        String fileName = item.optString("name", "file");
        if (fileName.isEmpty()) fileName = "file";
        String mime = item.optString("mime", "application/octet-stream");
        if (mime.isEmpty()) mime = "application/octet-stream";
        String uriString = item.optString("uri", "");
        String address = peer.optString("address", peer.optString("host", ""));
        String peerName = peer.optString("name", "Bluetooth");
        if (peerName.isEmpty()) peerName = "Bluetooth";
        long size = item.optLong("size", 0);

        BluetoothSocket socket = null;
        InputStream source = null;
        OutputStream out = null;
        boolean done = false;
        long bytes = 0;
        long lastEmit = 0;
        emitTransfer(id, batchId, "send", "bluetooth", "started", fileName, size, 0, mime, peerName, address, null, null, null);
        try {
            if (!hasBluetoothConnectPermission()) throw new SecurityException("permission");
            Context ctx = getContext();
            if (ctx == null) throw new IOException("Приложение недоступно.");
            if (uriString.isEmpty()) throw new IOException("Файл недоступен для чтения.");
            size = resolveSize(uriString, size);
            if (size < 0) throw new IOException("Не удалось определить размер файла.");
            BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
            if (adapter == null) throw new IOException("Bluetooth не поддерживается на этом устройстве.");
            if (!adapter.isEnabled()) throw new IOException("Bluetooth выключен.");
            BluetoothDevice device = adapter.getRemoteDevice(address);
            if (device.getBondState() != BluetoothDevice.BOND_BONDED) throw new IOException("Сначала сопрягите устройство в Bluetooth.");
            try {
                adapter.cancelDiscovery();
            } catch (Exception ignored) {
                // Discovery is not running.
            }
            source = ctx.getContentResolver().openInputStream(Uri.parse(uriString));
            if (source == null) throw new IOException("Файл недоступен для чтения.");

            socket = device.createRfcommSocketToServiceRecord(BT_UUID);
            activeOutgoing.put(id, socket);
            if (cancelledOutgoing.containsKey(id)) throw new IOException("cancelled");
            socket.connect();
            if (cancelledOutgoing.containsKey(id)) throw new IOException("cancelled");
            out = new BufferedOutputStream(socket.getOutputStream(), 64 * 1024);

            JSONObject header = new JSONObject();
            header.put("fileName", fileName);
            header.put("size", size);
            header.put("mime", mime);
            header.put("name", senderName);
            header.put("transferId", id);
            out.write((BT_GREETING + "\n").getBytes(StandardCharsets.UTF_8));
            out.write((header.toString() + "\n").getBytes(StandardCharsets.UTF_8));
            out.flush();

            byte[] buffer = new byte[64 * 1024];
            int read;
            while ((read = source.read(buffer)) != -1) {
                out.write(buffer, 0, read);
                bytes += read;
                long now = System.currentTimeMillis();
                if (now - lastEmit >= 150) {
                    lastEmit = now;
                    emitTransfer(id, batchId, "send", "bluetooth", "progress", fileName, size, bytes, mime, peerName, address, null, null, null);
                }
                if (cancelledOutgoing.containsKey(id)) throw new IOException("cancelled");
            }
            out.flush();
            if (bytes != size) throw new IOException("Размер файла изменился во время отправки.");

            InputStream in = socket.getInputStream();
            String ack = readLine(in, 64);
            String ackText = ack != null ? ack.trim() : "";
            if (!"OK".equals(ackText)) {
                if ("DENIED".equals(ackText)) throw new IOException("Файл отклонён.");
                if (ackText.startsWith("ERR")) throw new IOException("Устройство не смогло сохранить файл.");
                throw new IOException("Соединение прервано.");
            }
            done = true;
            emitTransfer(id, batchId, "send", "bluetooth", "done", fileName, size, bytes, mime, peerName, address, null, null, null);
        } catch (Exception error) {
            if (!done) {
                boolean cancelled = cancelledOutgoing.remove(id) != null || "cancelled".equals(error.getMessage());
                if (cancelled) {
                    emitTransfer(id, batchId, "send", "bluetooth", "cancelled", fileName, size, bytes, mime, peerName, address, null, null, null);
                } else {
                    String message = friendlyError(error);
                    String raw = error.getMessage() != null ? error.getMessage().toLowerCase(Locale.ROOT) : "";
                    if (raw.contains("read failed") || raw.contains("socket closed") || raw.contains("connection reset") || raw.contains("broken pipe")) {
                        message = "Не удалось подключиться по Bluetooth. Включите приём на втором устройстве и повторите.";
                    }
                    emitTransfer(id, batchId, "send", "bluetooth", "error", fileName, size, bytes, mime, peerName, address, message, null, null);
                }
            }
        } finally {
            activeOutgoing.remove(id);
            cancelledOutgoing.remove(id);
            closeQuietly(source);
            closeQuietly(out);
            closeQuietly(socket);
        }
    }

    private static String friendlyError(Throwable error) {
        if (error instanceof SocketTimeoutException) return "Время ожидания истекло. Проверьте соединение.";
        if (error instanceof ConnectException) return "Устройство не отвечает. Включён ли на нём приём?";
        if (error instanceof NoRouteToHostException) return "Устройство недоступно в сети.";
        if (error instanceof SecurityException) return "Нужно разрешение на доступ к файлам или сети.";
        if (error instanceof IllegalArgumentException) return "Некорректный адрес устройства.";
        String message = error.getMessage();
        if (message == null || message.isEmpty()) return "Не удалось передать файл.";
        if (message.contains("EPERM") || message.contains("Permission denied")) return "Нет доступа к сети или файлу.";
        if (message.contains("ENOSPC") || message.contains("No space")) return "На устройстве недостаточно места.";
        if (message.contains("Broken pipe") || message.contains("Connection reset") || message.contains("Socket closed")) return "Устройство закрыло соединение.";
        return message;
    }

    // ------------------------------------------------------------ Files

    @PluginMethod
    public void chooseFiles(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        try {
            startActivityForResult(call, intent, "pickFilesResult");
        } catch (Exception error) {
            call.reject("Не удалось открыть выбор файлов: " + error.getMessage(), "PICK_FAILED");
        }
    }

    @ActivityCallback
    private void pickFilesResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSONArray files = new JSONArray();
        try {
            if (result != null && result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
                Intent data = result.getData();
                List<Uri> uris = new ArrayList<>();
                ClipData clip = data.getClipData();
                if (clip != null) {
                    for (int i = 0; i < clip.getItemCount(); i++) {
                        Uri uri = clip.getItemAt(i).getUri();
                        if (uri != null && !uris.contains(uri)) uris.add(uri);
                    }
                } else if (data.getData() != null) {
                    uris.add(data.getData());
                }
                for (Uri uri : uris) {
                    try {
                        files.put(fileRefJson(uri));
                    } catch (Exception ignored) {
                        // Skip files that cannot be read.
                    }
                }
            }
        } catch (Exception ignored) {
            // Return whatever was collected.
        }
        JSObject response = new JSObject();
        response.put("files", files);
        call.resolve(response);
    }

    private JSONObject fileRefJson(Uri uri) throws Exception {
        Context ctx = getContext();
        try {
            ctx.getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (Exception ignored) {
            // Some providers do not support persistable permissions.
        }
        String displayName = null;
        long size = -1;
        try (Cursor cursor = ctx.getContentResolver().query(uri, new String[] {OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (nameIndex >= 0 && !cursor.isNull(nameIndex)) displayName = cursor.getString(nameIndex);
                if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) size = cursor.getLong(sizeIndex);
            }
        }
        if (displayName == null || displayName.isEmpty()) {
            String segment = uri.getLastPathSegment();
            displayName = segment != null && !segment.isEmpty() ? segment : "file";
        }
        String mime = ctx.getContentResolver().getType(uri);
        if (mime == null || mime.isEmpty()) mime = guessMime(displayName);
        if (size < 0) {
            try (AssetFileDescriptor afd = ctx.getContentResolver().openAssetFileDescriptor(uri, "r")) {
                if (afd != null) size = afd.getLength();
            } catch (Exception ignored) {
                // Keep unknown size as 0; native resolves it before sending.
            }
        }
        if (size < 0) size = 0;
        JSONObject file = new JSONObject();
        file.put("id", UUID.randomUUID().toString());
        file.put("uri", uri.toString());
        file.put("name", displayName);
        file.put("size", size);
        file.put("mime", mime);
        return file;
    }

    @PluginMethod
    public void openFile(PluginCall call) {
        String uriString = call.getString("uri");
        String path = call.getString("path");
        String mime = call.getString("mime");
        String name = call.getString("name");
        Context ctx = getContext();
        if (ctx == null) {
            call.reject("Приложение недоступно.", "NO_CONTEXT");
            return;
        }
        try {
            Uri uri = null;
            if (uriString != null && !uriString.isEmpty()) {
                uri = Uri.parse(uriString);
            } else if (path != null && !path.isEmpty()) {
                uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", new File(path));
            }
            if (uri == null) {
                call.reject("Файл недоступен.", "NOT_FOUND");
                return;
            }
            String displayName = null;
            long size = -1;
            try (Cursor cursor = ctx.getContentResolver().query(uri, new String[] {OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null)) {
                if (cursor != null && cursor.moveToFirst()) {
                    int nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    int sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE);
                    if (nameIndex >= 0 && !cursor.isNull(nameIndex)) displayName = cursor.getString(nameIndex);
                    if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) size = cursor.getLong(sizeIndex);
                }
            } catch (Exception ignored) {
                // Some providers do not expose metadata.
            }
            if (displayName == null || displayName.isEmpty()) displayName = name != null && !name.isEmpty() ? name : uri.getLastPathSegment();
            if (displayName == null || displayName.isEmpty()) displayName = "file";
            displayName = TransferServer.sanitizeFileName(displayName);

            String resolvedMime = mime != null ? mime : "";
            if (resolvedMime.isEmpty() || "*/*".equals(resolvedMime) || "application/octet-stream".equals(resolvedMime)) {
                String detected = null;
                try {
                    detected = ctx.getContentResolver().getType(uri);
                } catch (Exception ignored) {
                    detected = null;
                }
                if (detected != null && !detected.isEmpty() && !"application/octet-stream".equals(detected)) resolvedMime = detected;
            }
            if (resolvedMime.isEmpty() || "*/*".equals(resolvedMime) || "application/octet-stream".equals(resolvedMime)) {
                resolvedMime = guessMime(displayName);
            }
            if (resolvedMime == null || resolvedMime.isEmpty()) resolvedMime = "*/*";

            boolean mediaProvider = uri.getAuthority() != null && uri.getAuthority().startsWith("media");
            boolean large = size > 64L * 1024 * 1024;
            if (mediaProvider && !large) {
                // MediaStore downloads are not always readable by other apps; share a private copy instead.
                Uri shared = copyToCacheForSharing(ctx, uri, displayName);
                if (shared != null) {
                    launchView(ctx, shared, resolvedMime, displayName);
                    call.resolve();
                    return;
                }
            }
            try {
                launchView(ctx, uri, resolvedMime, displayName);
                call.resolve();
            } catch (Exception first) {
                Uri shared = copyToCacheForSharing(ctx, uri, displayName);
                if (shared == null) throw first;
                launchView(ctx, shared, resolvedMime, displayName);
                call.resolve();
            }
        } catch (Exception error) {
            call.reject("Не удалось открыть файл: " + (error.getMessage() != null && !error.getMessage().isEmpty() ? error.getMessage() : "нет подходящего приложения"), "OPEN_FAILED");
        }
    }

    private void launchView(Context ctx, Uri uri, String mime, String name) throws IOException {
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, mime);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        List<ResolveInfo> handlers = ctx.getPackageManager().queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY);
        if (handlers == null || handlers.isEmpty()) {
            throw new IOException("нет приложения для этого типа файлов");
        }
        for (ResolveInfo info : handlers) {
            if (info.activityInfo == null || info.activityInfo.packageName == null) continue;
            try {
                ctx.grantUriPermission(info.activityInfo.packageName, uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (Exception ignored) {
                // The intent flag still grants read access.
            }
        }
        try {
            ctx.startActivity(intent);
        } catch (SecurityException error) {
            throw new IOException(error.getMessage() != null ? error.getMessage() : "нет доступа к файлу");
        }
    }

    private Uri copyToCacheForSharing(Context ctx, Uri source, String displayName) {
        File dir = new File(ctx.getCacheDir(), "opened");
        try {
            if (!dir.exists() && !dir.mkdirs()) return null;
            long cutoff = System.currentTimeMillis() - 24L * 60L * 60L * 1000L;
            File[] old = dir.listFiles();
            if (old != null) {
                for (File item : old) {
                    if (item.lastModified() < cutoff) {
                        if (item.isDirectory()) {
                            File[] children = item.listFiles();
                            if (children != null) {
                                for (File child : children) {
                                    //noinspection ResultOfMethodCallIgnored
                                    child.delete();
                                }
                            }
                        }
                        //noinspection ResultOfMethodCallIgnored
                        item.delete();
                    }
                }
            }
            String slotName = Integer.toHexString(source.toString().hashCode());
            File slotDir = new File(dir, slotName);
            if (!slotDir.exists() && !slotDir.mkdirs()) return null;
            File target = new File(slotDir, displayName);
            try (InputStream in = ctx.getContentResolver().openInputStream(source)) {
                if (in == null) return null;
                try (OutputStream out = new java.io.FileOutputStream(target)) {
                    byte[] buffer = new byte[64 * 1024];
                    int read;
                    while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);
                }
            }
            return FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", target);
        } catch (Exception ignored) {
            return null;
        }
    }

    @PluginMethod
    public void openFolder(PluginCall call) {
        // The UI hides "open folder" on Android; files open directly from history.
        call.resolve();
    }

    @PluginMethod
    public void chooseFolder(PluginCall call) {
        JSObject result = new JSObject();
        result.put("path", JSONObject.NULL);
        call.resolve(result);
    }

    // ------------------------------------------------------------ Settings

    @PluginMethod
    public void openHotspotSettings(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            call.resolve();
            return;
        }
        Intent intent = new Intent("android.settings.TETHER_WIFI_SETTINGS");
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            ctx.startActivity(intent);
        } catch (Exception error) {
            try {
                ctx.startActivity(new Intent(Settings.ACTION_WIRELESS_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (Exception ignored) {
                call.reject("Не удалось открыть настройки точки доступа.", "NO_SETTINGS");
                return;
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void getLatestRelease(final PluginCall call) {
        new Thread(() -> {
            HttpURLConnection connection = null;
            try {
                Pattern tagPattern = Pattern.compile("/releases/tag/(v?\\d[^/?#\"\\s]*)");
                String tag = null;
                String finalUrl = "";

                // Probe the redirect Location first to avoid downloading the release page HTML.
                URL latestUrl = new URL("https://github.com/bogdangotj/BoomShare/releases/latest");
                connection = (HttpURLConnection) latestUrl.openConnection();
                connection.setInstanceFollowRedirects(false);
                connection.setConnectTimeout(10000);
                connection.setReadTimeout(10000);
                connection.setRequestProperty("User-Agent", "BoomShare");
                connection.setRequestMethod("GET");
                int code = connection.getResponseCode();
                String location = connection.getHeaderField("Location");
                if (location != null && !location.isEmpty()) {
                    Matcher locMatcher = tagPattern.matcher(location);
                    if (locMatcher.find()) {
                        tag = java.net.URLDecoder.decode(locMatcher.group(1), "UTF-8");
                        finalUrl = location.startsWith("http") ? location : "https://github.com" + location;
                    }
                }
                if (tag == null) {
                    connection.disconnect();
                    connection = (HttpURLConnection) latestUrl.openConnection();
                    connection.setInstanceFollowRedirects(true);
                    connection.setConnectTimeout(10000);
                    connection.setReadTimeout(10000);
                    connection.setRequestProperty("User-Agent", "BoomShare");
                    connection.setRequestMethod("GET");
                    code = connection.getResponseCode();
                    finalUrl = connection.getURL() != null ? connection.getURL().toString() : "";
                    if (code == 404) throw new IOException("Релизы пока не опубликованы.");
                    if (code >= 400) throw new IOException("GitHub ответил ошибкой " + code + ".");
                    Matcher urlMatcher = tagPattern.matcher(finalUrl);
                    if (urlMatcher.find()) {
                        tag = java.net.URLDecoder.decode(urlMatcher.group(1), "UTF-8");
                    } else {
                        ByteArrayOutputStream buffer = new ByteArrayOutputStream(16384);
                        try (InputStream stream = connection.getInputStream()) {
                            byte[] chunk = new byte[8192];
                            int read;
                            while (buffer.size() < 512 * 1024 && (read = stream.read(chunk)) != -1) {
                                buffer.write(chunk, 0, read);
                            }
                        }
                        String html = new String(buffer.toByteArray(), StandardCharsets.UTF_8);
                        Matcher htmlMatcher = tagPattern.matcher(html);
                        if (htmlMatcher.find()) {
                            tag = java.net.URLDecoder.decode(htmlMatcher.group(1), "UTF-8");
                        }
                    }
                }
                if (tag == null || tag.isEmpty()) throw new IOException("Релизы пока не опубликованы.");
                String version = tag.startsWith("v") || tag.startsWith("V") ? tag.substring(1) : tag;
                JSObject result = new JSObject();
                result.put("tag", tag);
                result.put("version", version);
                result.put("url", !finalUrl.isEmpty() && finalUrl.contains("/releases/tag/") ? finalUrl : "https://github.com/bogdangotj/BoomShare/releases/tag/" + encodeHeader(tag));
                call.resolve(result);
            } catch (Exception error) {
                String message = error.getMessage() != null && !error.getMessage().isEmpty() ? error.getMessage() : "Не удалось проверить обновления.";
                call.reject(message, "UPDATE_CHECK_FAILED");
            } finally {
                if (connection != null) connection.disconnect();
            }
        }, "BoomShare-UpdateCheck").start();
    }

    @PluginMethod
    public void openUrl(PluginCall call) {
        String url = call.getString("url");
        Context ctx = getContext();
        if (ctx == null || !isAllowedGithubUrl(url)) {
            call.reject("Некорректная ссылка.", "BAD_REQUEST");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            call.resolve();
        } catch (Exception error) {
            call.reject("Не удалось открыть ссылку.", "OPEN_FAILED");
        }
    }

    private long enqueueApkDownload(DownloadManager manager, String url, String rawName) {
        String fileName = rawName != null && !rawName.isEmpty() ? rawName.replaceAll("[^A-Za-z0-9._-]", "_") : "KostylShare-update.apk";
        if (!fileName.toLowerCase(Locale.ROOT).endsWith(".apk")) fileName = fileName + ".apk";
        DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
        request.setTitle(fileName);
        request.setDescription("Обновление BoomShare");
        request.setMimeType("application/vnd.android.package-archive");
        request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
        request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName);
        return manager.enqueue(request);
    }

    @PluginMethod
    public void downloadUpdate(PluginCall call) {
        String url = call.getString("url");
        String rawName = call.getString("fileName");
        Context ctx = getContext();
        if (ctx == null || !isAllowedGithubUrl(url)) {
            call.reject("Некорректная ссылка обновления.", "BAD_REQUEST");
            return;
        }
        try {
            DownloadManager manager = (DownloadManager) ctx.getSystemService(Context.DOWNLOAD_SERVICE);
            if (manager == null) {
                call.reject("Загрузка недоступна на этом устройстве.", "DOWNLOAD_FAILED");
                return;
            }
            long downloadId = enqueueApkDownload(manager, url, rawName);
            JSObject result = new JSObject();
            result.put("id", downloadId);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Не удалось начать загрузку: " + (error.getMessage() != null ? error.getMessage() : "ошибка"), "DOWNLOAD_FAILED");
        }
    }

    @PluginMethod
    public void installUpdate(PluginCall call) {
        String url = call.getString("url");
        String rawName = call.getString("fileName");
        Context ctx = getContext();
        if (ctx == null || !isAllowedGithubUrl(url)) {
            call.reject("Некорректная ссылка обновления.", "BAD_REQUEST");
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (!ctx.getPackageManager().canRequestPackageInstalls()) {
                try {
                    Intent settingsIntent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + ctx.getPackageName()));
                    settingsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(settingsIntent);
                } catch (Exception ignored) {
                    // Ignore.
                }
                call.reject("Разрешите установку приложений из этого источника, затем повторите обновление.", "INSTALL_PERMISSION_REQUIRED");
                return;
            }
        }
        try {
            DownloadManager manager = (DownloadManager) ctx.getSystemService(Context.DOWNLOAD_SERVICE);
            if (manager == null) {
                call.reject("Загрузка недоступна на этом устройстве.", "DOWNLOAD_FAILED");
                return;
            }
            long downloadId = enqueueApkDownload(manager, url, rawName);

            new Thread(() -> {
                boolean success = false;
                Uri contentUri = null;
                int failReason = 0;
                for (int i = 0; i < 720; i++) {
                    DownloadManager.Query query = new DownloadManager.Query().setFilterById(downloadId);
                    Cursor cursor = null;
                    try {
                        cursor = manager.query(query);
                        if (cursor != null && cursor.moveToFirst()) {
                            int status = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
                            if (status == DownloadManager.STATUS_SUCCESSFUL) {
                                success = true;
                                contentUri = manager.getUriForDownloadedFile(downloadId);
                                break;
                            }
                            if (status == DownloadManager.STATUS_FAILED) {
                                int reasonIdx = cursor.getColumnIndex(DownloadManager.COLUMN_REASON);
                                if (reasonIdx >= 0) failReason = cursor.getInt(reasonIdx);
                                break;
                            }
                        }
                    } catch (Exception ignored) {
                        // Retry.
                    } finally {
                        if (cursor != null) cursor.close();
                    }
                    try {
                        Thread.sleep(500);
                    } catch (InterruptedException ignored) {
                        Thread.currentThread().interrupt();
                        break;
                    }
                }
                if (!success || contentUri == null) {
                    String msg;
                    if (failReason == DownloadManager.ERROR_INSUFFICIENT_SPACE) {
                        msg = "Недостаточно места для загрузки обновления.";
                    } else if (failReason == DownloadManager.ERROR_HTTP_DATA_ERROR || failReason == DownloadManager.ERROR_CANNOT_RESUME) {
                        msg = "Сбой сети при загрузке обновления. Попробуйте снова.";
                    } else if (failReason == DownloadManager.ERROR_FILE_ERROR) {
                        msg = "Не удалось сохранить файл обновления.";
                    } else {
                        msg = "Не удалось загрузить обновление.";
                    }
                    call.reject(msg, "DOWNLOAD_FAILED");
                    return;
                }
                try {
                    Intent intent = new Intent(Intent.ACTION_VIEW);
                    intent.setDataAndType(contentUri, "application/vnd.android.package-archive");
                    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(intent);
                    call.resolve();
                } catch (Exception error) {
                    call.reject("Не удалось открыть установщик: " + (error.getMessage() != null ? error.getMessage() : "ошибка"), "INSTALL_FAILED");
                }
            }, "BoomShare-InstallUpdate").start();
        } catch (Exception error) {
            call.reject("Не удалось начать загрузку: " + (error.getMessage() != null ? error.getMessage() : "ошибка"), "DOWNLOAD_FAILED");
        }
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null) {
            try {
                Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + ctx.getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
            } catch (Exception ignored) {
                // Ignore.
            }
        }
        call.resolve();
    }

    // ------------------------------------------------------------ History replay

    @PluginMethod
    public void getEventsSince(PluginCall call) {
        long since = 0L;
        try {
            Object raw = call.getData().opt("since");
            if (raw instanceof Number) since = ((Number) raw).longValue();
        } catch (Exception ignored) {
            since = 0L;
        }
        JSONArray events = new JSONArray();
        for (JSONObject event : TransferBus.eventsSince(since)) events.put(event);
        JSObject result = new JSObject();
        result.put("events", events);
        call.resolve(result);
    }

    // ------------------------------------------------------------ Bluetooth

    private void runWithBluetooth(PluginCall call, String action) {
        if (BluetoothAdapter.getDefaultAdapter() == null) {
            if ("btState".equals(action) || "btScan".equals(action)) call.resolve(bluetoothUnsupported());
            else call.reject("Bluetooth не поддерживается на этом устройстве.", "BLUETOOTH_UNSUPPORTED");
            return;
        }
        if (!needsBluetoothPermissions()) {
            performBluetoothAction(action, call);
            return;
        }
        boolean startRequest = false;
        synchronized (pendingBt) {
            pendingBt.add(new PendingRequest(action, call));
            if (!btPermissionInFlight) {
                btPermissionInFlight = true;
                startRequest = true;
            }
        }
        if (startRequest) requestPermissionForAlias(bluetoothPermissionAlias(), call, "bluetoothPermissionCallback");
    }

    private void performBluetoothAction(String action, PluginCall call) {
        if ("btState".equals(action)) doGetBluetoothState(call);
        else if ("btScan".equals(action)) doStartBluetoothScan(call);
        else if ("btBond".equals(action)) doBondDevice(call);
        else if ("btEnable".equals(action)) doRequestEnableBluetooth(call);
        else call.resolve();
    }

    @PluginMethod
    public void getBluetoothState(PluginCall call) {
        runWithBluetooth(call, "btState");
    }

    @PluginMethod
    public void startBluetoothScan(PluginCall call) {
        runWithBluetooth(call, "btScan");
    }

    @PluginMethod
    public void bondDevice(PluginCall call) {
        runWithBluetooth(call, "btBond");
    }

    @PluginMethod
    public void requestEnableBluetooth(PluginCall call) {
        runWithBluetooth(call, "btEnable");
    }

    @PluginMethod
    public void stopBluetoothScan(PluginCall call) {
        try {
            BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
            if (adapter != null && hasBluetoothConnectPermission() && adapter.isDiscovering()) adapter.cancelDiscovery();
        } catch (Exception ignored) {
            // Discovery is already stopped.
        }
        scanning = false;
        BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
        emitBluetoothState(true, adapter != null && adapter.isEnabled(), false, null);
        call.resolve();
    }

    @PermissionCallback
    private void bluetoothPermissionCallback(PluginCall call) {
        boolean denied = needsBluetoothPermissions();
        List<PendingRequest> batch;
        synchronized (pendingBt) {
            batch = new ArrayList<>(pendingBt);
            pendingBt.clear();
            btPermissionInFlight = false;
        }
        if (denied) {
            if (batch.isEmpty() && call != null) {
                call.reject("Нужно разрешение на доступ к устройствам рядом. Разрешите его в настройках приложения.", "PERMISSION_DENIED");
                return;
            }
            for (PendingRequest req : batch) {
                req.call.reject("Нужно разрешение на доступ к устройствам рядом. Разрешите его в настройках приложения.", "PERMISSION_DENIED");
            }
            return;
        }
        restartBtListenerIfRunning();
        if (batch.isEmpty()) {
            if (call != null) call.resolve();
            return;
        }
        for (PendingRequest req : batch) {
            performBluetoothAction(req.action, req.call);
        }
    }

    private JSObject bluetoothUnsupported() {
        JSObject result = new JSObject();
        result.put("supported", false);
        result.put("enabled", false);
        result.put("scanning", false);
        result.put("devices", new JSONArray());
        return result;
    }

    private void doGetBluetoothState(PluginCall call) {
        BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
        if (adapter == null) {
            call.resolve(bluetoothUnsupported());
            return;
        }
        boolean enabled = adapter.isEnabled();
        JSObject result = new JSObject();
        result.put("supported", true);
        result.put("enabled", enabled);
        result.put("scanning", scanning && enabled);
        result.put("devices", bondedDevicesJson());
        restartBtListenerIfRunning();
        call.resolve(result);
    }

    private void doStartBluetoothScan(PluginCall call) {
        BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
        if (adapter == null) {
            call.resolve(bluetoothUnsupported());
            return;
        }
        JSObject result = new JSObject();
        result.put("supported", true);
        if (!adapter.isEnabled()) {
            result.put("enabled", false);
            result.put("scanning", false);
            result.put("devices", new JSONArray());
            call.resolve(result);
            return;
        }
        try {
            if (adapter.isDiscovering()) adapter.cancelDiscovery();
            boolean started = adapter.startDiscovery();
            scanning = started;
            result.put("enabled", true);
            result.put("scanning", started);
            result.put("devices", bondedDevicesJson());
            if (!started) result.put("error", "Не удалось запустить поиск Bluetooth-устройств.");
            else emitBluetoothState(true, true, true, null);
            call.resolve(result);
        } catch (SecurityException error) {
            call.reject("Нужно разрешение на доступ к устройствам рядом.", "PERMISSION_DENIED");
        } catch (Exception error) {
            call.reject("Не удалось запустить поиск: " + error.getMessage(), "SCAN_FAILED");
        }
    }

    private void doBondDevice(PluginCall call) {
        String address = call.getString("address");
        BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
        if (adapter == null || address == null || address.isEmpty()) {
            call.reject("Не указано Bluetooth-устройство.", "BAD_REQUEST");
            return;
        }
        if (!adapter.isEnabled()) {
            call.reject("Bluetooth выключен.", "BLUETOOTH_OFF");
            return;
        }
        try {
            BluetoothDevice device = adapter.getRemoteDevice(address);
            if (device.getBondState() == BluetoothDevice.BOND_BONDED) {
                emitBluetoothDevice(device);
                call.resolve();
                return;
            }
            boolean started = device.createBond();
            if (!started && device.getBondState() != BluetoothDevice.BOND_BONDING) {
                call.reject("Не удалось начать сопряжение. Попробуйте сопрячь устройство в настройках Bluetooth.", "BOND_FAILED");
                return;
            }
            call.resolve();
        } catch (SecurityException error) {
            call.reject("Нужно разрешение на доступ к устройствам рядом.", "PERMISSION_DENIED");
        } catch (Exception error) {
            call.reject("Не удалось начать сопряжение: " + error.getMessage(), "BOND_FAILED");
        }
    }

    private void doRequestEnableBluetooth(PluginCall call) {
        try {
            Intent intent = new Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE);
            startActivityForResult(call, intent, "enableBluetoothResult");
        } catch (Exception error) {
            call.reject("Не удалось открыть запрос на включение Bluetooth.", "ENABLE_FAILED");
        }
    }

    @ActivityCallback
    private void enableBluetoothResult(PluginCall call, ActivityResult result) {
        BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
        boolean supported = adapter != null;
        boolean enabled = supported && adapter.isEnabled();
        emitBluetoothState(supported, enabled, scanning, null);
        if (enabled) restartBtListenerIfRunning();
        if (call != null) call.resolve();
    }

    private JSONArray bondedDevicesJson() {
        JSONArray devices = new JSONArray();
        try {
            BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
            if (adapter == null || !adapter.isEnabled()) return devices;
            Set<BluetoothDevice> bonded = adapter.getBondedDevices();
            if (bonded == null) return devices;
            for (BluetoothDevice device : bonded) {
                JSONObject peer = bluetoothDeviceJson(device);
                if (peer != null) devices.put(peer);
            }
        } catch (Exception ignored) {
            // Permission missing or adapter is off.
        }
        return devices;
    }

    private JSONObject bluetoothDeviceJson(BluetoothDevice device) {
        if (device == null) return null;
        try {
            String address = device.getAddress();
            if (address == null || address.isEmpty()) return null;
            String name = null;
            try {
                name = device.getName();
            } catch (SecurityException ignored) {
                name = null;
            }
            if (name == null || name.trim().isEmpty()) name = "Bluetooth-устройство";
            boolean paired = device.getBondState() == BluetoothDevice.BOND_BONDED;
            return peerJson("bt:" + address, name, address, 0, "bluetooth", "phone", paired, address);
        } catch (Exception ignored) {
            return null;
        }
    }

    private void emitBluetoothDevice(BluetoothDevice device) {
        JSONObject peer = bluetoothDeviceJson(device);
        if (peer == null) return;
        JSONArray devices = new JSONArray();
        devices.put(peer);
        JSObject event = new JSObject();
        event.put("devices", devices);
        try {
            notifyListeners("bluetoothPeers", event);
        } catch (Exception ignored) {
            // Ignore.
        }
    }

    private void emitBluetoothState(boolean supported, boolean enabled, boolean scan, String error) {
        JSObject event = new JSObject();
        event.put("supported", supported);
        event.put("enabled", enabled);
        event.put("scanning", scan && enabled);
        if (enabled) {
            JSONArray bonded = bondedDevicesJson();
            if (bonded.length() > 0) event.put("devices", bonded);
        }
        if (error != null) event.put("error", error);
        try {
            notifyListeners("bluetoothState", event);
        } catch (Exception ignored) {
            // Ignore.
        }
    }
}
