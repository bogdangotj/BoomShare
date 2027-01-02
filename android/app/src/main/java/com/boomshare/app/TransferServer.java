package com.boomshare.app;

import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothServerSocket;
import android.bluetooth.BluetoothSocket;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import androidx.core.content.FileProvider;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.BindException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Local receive server: HTTP uploads over Wi-Fi/hotspot, UDP discovery responder and
 * a Bluetooth RFCOMM listener. Files are saved into Downloads/KostylShare.
 */
public class TransferServer {

    public interface NameProvider {
        String getName();
    }

    public interface AutoAcceptProvider {
        boolean isAutoAccept();
    }

    public static final int DISCOVERY_PORT = 47820;
    public static final int HTTP_PORT_START = 47821;
    public static final String BT_GREETING = "BOOMSHARE_BT_V1";
    private static final int HTTP_PORT_TRIES = 10;
    private static final long OFFER_TIMEOUT_MS = 120000L;
    private static final String DISCOVER_REQUEST = "BOOMSHARE_DISCOVER_V1";
    private static final String DISCOVER_REPLY_PREFIX = "BOOMSHARE_HERE_V1 ";
    private static final UUID BT_UUID = UUID.fromString("8f4d8c4e-6a1b-4c2d-9e3f-5a7b8c9d0e1f");

    private final Context context;
    private final String deviceId;
    private final NameProvider nameProvider;
    private final AutoAcceptProvider autoAcceptProvider;
    private final String appVersion;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final AtomicBoolean running = new AtomicBoolean(false);
    private final AtomicBoolean btListenerStarted = new AtomicBoolean(false);
    private final Map<String, Closeable> activeTransfers = new ConcurrentHashMap<>();
    private final Map<String, Boolean> cancelledTransfers = new ConcurrentHashMap<>();
    private final Map<String, PendingOffer> pendingOffers = new ConcurrentHashMap<>();

    private static class PendingOffer {
        final CountDownLatch latch = new CountDownLatch(1);
        volatile boolean accepted = false;
    }

    private volatile ServerSocket httpServer;
    private volatile int httpPort = 0;
    private volatile DatagramSocket discoverySocket;
    private volatile BluetoothServerSocket btServerSocket;

    public TransferServer(Context context, String deviceId, NameProvider nameProvider) {
        this(context, deviceId, nameProvider, null);
    }

    public TransferServer(Context context, String deviceId, NameProvider nameProvider, AutoAcceptProvider autoAcceptProvider) {
        this.context = context.getApplicationContext();
        this.deviceId = deviceId;
        this.nameProvider = nameProvider;
        this.autoAcceptProvider = autoAcceptProvider;
        this.appVersion = BoomSharePlugin.getAppVersion(this.context);
    }

    public int start() throws IOException {
        if (!running.compareAndSet(false, true)) return httpPort;
        IOException lastError = null;
        for (int i = 0; i < HTTP_PORT_TRIES; i++) {
            int port = HTTP_PORT_START + i;
            ServerSocket candidate = new ServerSocket();
            candidate.setReuseAddress(true);
            try {
                candidate.bind(new InetSocketAddress(port));
                candidate.setSoTimeout(1000);
                httpServer = candidate;
                httpPort = port;
                break;
            } catch (IOException error) {
                lastError = error;
                closeQuietly(candidate);
                if (!(error instanceof BindException)) break;
            }
        }
        if (httpServer == null) {
            running.set(false);
            throw lastError != null ? lastError : new IOException("Нет свободного порта для приёма.");
        }
        startThread(this::httpLoop, "BoomShare-HTTP");
        startThread(this::discoveryLoop, "BoomShare-Discovery");
        startBluetoothListener();
        return httpPort;
    }

    public void stop() {
        boolean wasRunning = running.getAndSet(false);
        if (!wasRunning && httpServer == null) return;
        closeQuietly(httpServer);
        httpServer = null;
        DatagramSocket udp = discoverySocket;
        discoverySocket = null;
        closeQuietly(udp);
        BluetoothServerSocket bt = btServerSocket;
        btServerSocket = null;
        closeQuietly(bt);
        for (Map.Entry<String, Closeable> entry : new ArrayList<>(activeTransfers.entrySet())) {
            closeQuietly(entry.getValue());
        }
        activeTransfers.clear();
        for (PendingOffer offer : new ArrayList<>(pendingOffers.values())) {
            offer.accepted = false;
            offer.latch.countDown();
        }
        pendingOffers.clear();
        cancelledTransfers.clear();
        pool.shutdownNow();
        try {
            pool.awaitTermination(300, TimeUnit.MILLISECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
    }

    public boolean isRunning() {
        return running.get();
    }

    public JSONObject pingJson() {
        JSONObject object = new JSONObject();
        try {
            object.put("app", "BoomShare");
            object.put("protocol", 1);
            object.put("id", deviceId);
            object.put("name", currentName());
            object.put("port", httpPort > 0 ? httpPort : HTTP_PORT_START);
            object.put("deviceType", "android");
            object.put("version", appVersion);
        } catch (JSONException ignored) {
            // Never happens with string and number values.
        }
        return object;
    }

    public JSONObject networkJson() {
        JSONObject object = new JSONObject();
        try {
            object.put("ips", new JSONArray(getLocalIps()));
            object.put("port", running.get() && httpPort > 0 ? httpPort : HTTP_PORT_START);
            object.put("downloadDir", "Загрузки › KostylShare");
        } catch (JSONException ignored) {
            // Never happens with string and number values.
        }
        return object;
    }

    public void startBluetoothListener() {
        if (!running.get()) return;
        if (!btListenerStarted.compareAndSet(false, true)) return;
        startThread(() -> {
            BluetoothServerSocket server = null;
            try {
                BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
                if (adapter == null || !adapter.isEnabled()) {
                    btListenerStarted.set(false);
                    return;
                }
                server = adapter.listenUsingRfcommWithServiceRecord("BoomShare", BT_UUID);
                btServerSocket = server;
                while (running.get()) {
                    BluetoothSocket client;
                    try {
                        client = server.accept();
                    } catch (IOException error) {
                        break;
                    }
                    if (client == null) break;
                    final BluetoothSocket accepted = client;
                    pool.execute(() -> handleBluetoothClient(accepted));
                }
            } catch (SecurityException | IOException error) {
                // Bluetooth is off or the permission is not granted yet. The plugin restarts the listener later.
            } finally {
                closeQuietly(server);
                btServerSocket = null;
                btListenerStarted.set(false);
            }
        }, "BoomShare-Bluetooth");
    }

    public void cancelIncoming(String transferId) {
        if (transferId == null) return;
        if (cancelledTransfers.size() >= 256) cancelledTransfers.clear();
        cancelledTransfers.put(transferId, Boolean.TRUE);
        Closeable socket = activeTransfers.remove(transferId);
        closeQuietly(socket);
        PendingOffer offer = pendingOffers.get(transferId);
        if (offer != null) {
            offer.accepted = false;
            offer.latch.countDown();
        }
    }

    /** Called by the UI when the user accepts or declines an incoming file. */
    public boolean respondToOffer(String transferId, boolean accept) {
        if (transferId == null) return false;
        PendingOffer offer = pendingOffers.get(transferId);
        if (offer == null) return false;
        offer.accepted = accept;
        offer.latch.countDown();
        return true;
    }

    /**
     * Publishes an "offered" event and waits for the user's decision before any file data is read.
     * Returns false if the offer was declined, cancelled or timed out (a cancelled event is published).
     */
    private boolean awaitAcceptance(String transferId, String transport, String fileName, long fileSize, String mime, String peerName, String host) {
        if (autoAcceptProvider != null && autoAcceptProvider.isAutoAccept()) {
            return !cancelledTransfers.containsKey(transferId) && running.get();
        }
        if (cancelledTransfers.remove(transferId) != null || !running.get()) {
            JSONObject event = makeEvent(transferId, null, "receive", transport, "cancelled", fileName, fileSize, 0, mime, peerName, host);
            try {
                event.put("error", "Файл отклонён.");
            } catch (JSONException ignored) {
                // Ignore.
            }
            TransferBus.publish(event);
            return false;
        }
        PendingOffer offer = new PendingOffer();
        pendingOffers.put(transferId, offer);
        TransferBus.publish(makeEvent(transferId, null, "receive", transport, "offered", fileName, fileSize, 0, mime, peerName, host));
        boolean accepted = false;
        boolean timedOut = false;
        try {
            accepted = offer.latch.await(OFFER_TIMEOUT_MS, TimeUnit.MILLISECONDS) && offer.accepted;
            timedOut = !accepted && offer.latch.getCount() > 0;
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
        } finally {
            pendingOffers.remove(transferId, offer);
        }
        boolean cancelled = cancelledTransfers.remove(transferId) != null || !running.get();
        if (!accepted || cancelled) {
            JSONObject event = makeEvent(transferId, null, "receive", transport, "cancelled", fileName, fileSize, 0, mime, peerName, host);
            try {
                event.put("error", timedOut ? "Время ожидания истекло." : "Файл отклонён.");
            } catch (JSONException ignored) {
                // Ignore.
            }
            TransferBus.publish(event);
            return false;
        }
        return true;
    }

    private String currentName() {
        String name = nameProvider != null ? nameProvider.getName() : null;
        if (name == null || name.trim().isEmpty()) return "Android";
        name = name.trim();
        return name.length() > 40 ? name.substring(0, 40) : name;
    }

    private static void startThread(Runnable runnable, String name) {
        Thread thread = new Thread(runnable, name);
        thread.setDaemon(true);
        thread.start();
    }

    // ------------------------------------------------------------------ HTTP

    private void httpLoop() {
        while (running.get()) {
            ServerSocket server = httpServer;
            if (server == null) break;
            try {
                final Socket socket = server.accept();
                pool.execute(() -> handleHttpClient(socket));
            } catch (SocketTimeoutException ignored) {
                // Poll the running flag.
            } catch (IOException error) {
                if (!running.get()) break;
            }
        }
    }

    private void handleHttpClient(Socket socket) {
        try {
            socket.setSoTimeout(30000);
            socket.setTcpNoDelay(true);
            BufferedInputStream in = new BufferedInputStream(socket.getInputStream(), 256 * 1024);
            BufferedOutputStream out = new BufferedOutputStream(socket.getOutputStream(), 64 * 1024);
            String requestLine = readLine(in, 8192);
            if (requestLine == null) return;
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) {
                writeJson(out, 400, errorJson("Некорректный запрос."));
                return;
            }
            String method = parts[0];
            String path = parts[1];
            int queryIndex = path.indexOf('?');
            if (queryIndex >= 0) path = path.substring(0, queryIndex);

            Map<String, String> headers = new HashMap<>();
            String line;
            while ((line = readLine(in, 8192)) != null && !line.isEmpty()) {
                int colon = line.indexOf(':');
                if (colon <= 0) continue;
                headers.put(line.substring(0, colon).trim().toLowerCase(Locale.ROOT), line.substring(colon + 1).trim());
            }

            if ("GET".equals(method) && "/api/ping".equals(path)) {
                writeJson(out, 200, pingJson());
                return;
            }
            if ("POST".equals(method) && "/api/upload".equals(path)) {
                handleHttpUpload(socket, in, out, headers);
                return;
            }
            if ("OPTIONS".equals(method)) {
                out.write("HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
                out.flush();
                return;
            }
            writeJson(out, 404, errorJson("Метод не найден."));
        } catch (Exception ignored) {
            // Dropped connections are expected on flaky Wi-Fi.
        } finally {
            closeQuietly(socket);
        }
    }

    private void handleHttpUpload(Socket socket, InputStream in, OutputStream out, Map<String, String> headers) throws IOException {
        String rawName = decodeHeader(headers.get("x-boom-file-name"));
        if (rawName.isEmpty()) {
            writeJson(out, 400, errorJson("Не указано имя файла."));
            return;
        }
        String fileName = sanitizeFileName(baseName(rawName));
        String transferId = headers.get("x-boom-transfer-id");
        if (transferId == null || transferId.isEmpty() || transferId.length() > 128 || !transferId.matches("[A-Za-z0-9._:-]+")) {
            transferId = UUID.randomUUID().toString();
        }
        if (activeTransfers.containsKey(transferId) || pendingOffers.containsKey(transferId)) {
            transferId = UUID.randomUUID().toString();
        }
        String peerName = sanitizeHeaderText(decodeHeader(headers.get("x-boom-name")), 64);
        if (peerName.isEmpty()) peerName = "Устройство";
        String mime = sanitizeHeaderText(decodeHeader(headers.get("x-boom-mime")), 128);
        if (mime.isEmpty()) mime = "application/octet-stream";

        long contentLength = parseLong(headers.get("content-length"), -1);
        long declaredSize = contentLength;
        if (declaredSize < 0) {
            String sizeHeader = headers.get("x-boom-file-size");
            if (sizeHeader != null) {
                long parsed = parseLong(sizeHeader, -1);
                if (parsed >= 0) declaredSize = parsed;
            }
        }
        if (contentLength < 0 || declaredSize < 0) {
            writeJson(out, 411, errorJson("Не указан размер файла."));
            return;
        }
        String host = cleanDisplayIp(socket.getInetAddress() != null ? socket.getInetAddress().getHostAddress() : "");
        if (!awaitAcceptance(transferId, "wifi", fileName, declaredSize, mime, peerName, host)) {
            writeJson(out, 403, errorJson("Файл отклонён."));
            return;
        }
        if ("100-continue".equalsIgnoreCase(headers.get("expect"))) {
            out.write("HTTP/1.1 100 Continue\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
            out.flush();
        }
        receivePayload(socket, in, out, transferId, "wifi", fileName, mime, peerName, host, declaredSize, contentLength, true);
    }

    // ------------------------------------------------------ Shared receiver

    private void receivePayload(Closeable socket, InputStream in, OutputStream responseOut, String transferId, String transport, String fileName, String mime, String peerName, String host, long declaredSize, long bytesToRead, boolean httpReply) {
        SaveTarget target;
        try {
            target = openSaveTarget(fileName, mime);
        } catch (Exception error) {
            String message = "Не удалось сохранить файл: " + (error.getMessage() != null ? error.getMessage() : "ошибка записи");
            JSONObject event = makeEvent(transferId, null, "receive", transport, "error", fileName, declaredSize, 0, mime, peerName, host);
            try {
                event.put("error", message);
            } catch (JSONException ignored) {
                // Ignore.
            }
            TransferBus.publish(event);
            try {
                if (httpReply) writeJson(responseOut, 500, errorJson(message));
                else {
                    responseOut.write("ERR\n".getBytes(StandardCharsets.US_ASCII));
                    responseOut.flush();
                }
            } catch (IOException ignored) {
                // Client is already gone.
            }
            return;
        }

        String savedName = target.displayName;
        JSONObject started = makeEvent(transferId, null, "receive", transport, "started", savedName, declaredSize, 0, mime, peerName, host);
        TransferBus.publish(started);

        activeTransfers.put(transferId, socket);
        long bytes = 0;
        long lastEmit = 0;
        boolean failed = false;
        String failure = null;
        byte[] buffer = new byte[128 * 1024];

        try {
            while (bytes < bytesToRead) {
                int want = (int) Math.min(buffer.length, bytesToRead - bytes);
                int read = in.read(buffer, 0, want);
                if (read < 0) {
                    failed = true;
                    failure = "Соединение прервано.";
                    break;
                }
                target.out.write(buffer, 0, read);
                bytes += read;
                long now = System.currentTimeMillis();
                if (now - lastEmit >= 120) {
                    lastEmit = now;
                    TransferBus.publish(makeEvent(transferId, null, "receive", transport, "progress", savedName, declaredSize, bytes, mime, peerName, host));
                }
            }
        } catch (IOException error) {
            failed = true;
            failure = "Соединение прервано.";
        }

        activeTransfers.remove(transferId, socket);
        boolean cancelled = cancelledTransfers.remove(transferId) != null || !running.get();
        if (!failed && bytes < bytesToRead) {
            failed = true;
            failure = "Соединение прервано.";
        }

        if (failed) {
            abortSaveTarget(target);
            JSONObject event = makeEvent(transferId, null, "receive", transport, cancelled ? "cancelled" : "error", savedName, Math.max(declaredSize, bytes), bytes, mime, peerName, host);
            if (!cancelled) {
                try {
                    event.put("error", failure != null ? failure : "Соединение прервано.");
                } catch (JSONException ignored) {
                    // Ignore.
                }
            }
            TransferBus.publish(event);
            if (!httpReply) {
                try {
                    responseOut.write("ERR\n".getBytes(StandardCharsets.US_ASCII));
                    responseOut.flush();
                } catch (IOException ignored) {
                    // Socket is already closed.
                }
            }
            return;
        }

        try {
            target.out.flush();
            target.out.close();
            target.out = null;
            SavedFile saved = commitSaveTarget(target);
            JSONObject event = makeEvent(transferId, null, "receive", transport, "done", saved.displayName, bytes, bytes, mime, peerName, host);
            event.put("uri", saved.uri);
            if (saved.path != null) event.put("path", saved.path);
            TransferBus.publish(event);
            if (httpReply) {
                JSONObject response = new JSONObject();
                response.put("ok", true);
                response.put("id", transferId);
                response.put("fileName", saved.displayName);
                response.put("size", bytes);
                writeJson(responseOut, 200, response);
            } else {
                responseOut.write("OK\n".getBytes(StandardCharsets.US_ASCII));
                responseOut.flush();
            }
        } catch (Exception error) {
            abortSaveTarget(target);
            JSONObject event = makeEvent(transferId, null, "receive", transport, "error", savedName, declaredSize, bytes, mime, peerName, host);
            try {
                event.put("error", "Не удалось сохранить файл: " + (error.getMessage() != null ? error.getMessage() : "ошибка записи"));
            } catch (JSONException ignored) {
                // Ignore.
            }
            TransferBus.publish(event);
            try {
                if (httpReply) writeJson(responseOut, 500, errorJson("Не удалось сохранить файл."));
                else {
                    responseOut.write("ERR\n".getBytes(StandardCharsets.US_ASCII));
                    responseOut.flush();
                }
            } catch (IOException ignored) {
                // Socket is already closed.
            }
        }
    }

    // ---------------------------------------------------------- File saving

    private static class SaveTarget {
        OutputStream out;
        Uri uri;
        File file;
        String displayName;
        boolean mediaStore;
    }

    private static class SavedFile {
        final String uri;
        final String path;
        final String displayName;

        SavedFile(String uri, String path, String displayName) {
            this.uri = uri;
            this.path = path;
            this.displayName = displayName;
        }
    }

    private SaveTarget openSaveTarget(String fileName, String mime) throws IOException {
        SaveTarget target = new SaveTarget();
        target.displayName = fileName;
        if (Build.VERSION.SDK_INT >= 29) {
            ContentResolver resolver = context.getContentResolver();
            String relative = Environment.DIRECTORY_DOWNLOADS + "/KostylShare/";
            String unique = uniqueMediaName(resolver, relative, fileName);
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, unique);
            values.put(MediaStore.Downloads.MIME_TYPE, mime);
            values.put(MediaStore.Downloads.RELATIVE_PATH, relative);
            values.put(MediaStore.Downloads.IS_PENDING, 1);
            Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) throw new IOException("Не удалось создать файл в Загрузках.");
            OutputStream stream = resolver.openOutputStream(uri, "w");
            if (stream == null) {
                try {
                    resolver.delete(uri, null, null);
                } catch (Exception ignored) {
                    // Ignore cleanup errors.
                }
                throw new IOException("Не удалось открыть файл для записи.");
            }
            target.uri = uri;
            target.out = stream;
            target.mediaStore = true;
            target.displayName = unique;
            try (Cursor cursor = resolver.query(uri, new String[] {MediaStore.Downloads.DISPLAY_NAME}, null, null, null)) {
                if (cursor != null && cursor.moveToFirst()) {
                    String actual = cursor.getString(0);
                    if (actual != null && !actual.isEmpty()) target.displayName = actual;
                }
            } catch (Exception ignored) {
                // Keep the requested name.
            }
            return target;
        }

        File dir = new File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "KostylShare");
        if (!dir.exists() && !dir.mkdirs()) throw new IOException("Не удалось создать папку для файлов.");
        File file = uniqueFile(dir, fileName);
        target.file = file;
        target.out = new FileOutputStream(file);
        target.mediaStore = false;
        target.displayName = file.getName();
        return target;
    }

    private SavedFile commitSaveTarget(SaveTarget target) {
        if (target.mediaStore) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.IS_PENDING, 0);
            try {
                context.getContentResolver().update(target.uri, values, null, null);
            } catch (Exception ignored) {
                // The file is still readable by this app even if publishing the row failed.
            }
            return new SavedFile(target.uri.toString(), null, target.displayName);
        }
        Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", target.file);
        return new SavedFile(uri.toString(), target.file.getAbsolutePath(), target.displayName);
    }

    private void abortSaveTarget(SaveTarget target) {
        if (target == null) return;
        closeQuietly(target.out);
        if (target.mediaStore && target.uri != null) {
            try {
                context.getContentResolver().delete(target.uri, null, null);
            } catch (Exception ignored) {
                // Ignore cleanup errors.
            }
        } else if (target.file != null) {
            //noinspection ResultOfMethodCallIgnored
            target.file.delete();
        }
    }

    private static String uniqueMediaName(ContentResolver resolver, String relative, String fileName) {
        String ext = "";
        String base = fileName;
        int dot = fileName.lastIndexOf('.');
        if (dot > 0) {
            ext = fileName.substring(dot);
            base = fileName.substring(0, dot);
        }
        for (int i = 0; i < 1000; i++) {
            String candidate = i == 0 ? fileName : base + " (" + i + ")" + ext;
            Cursor cursor = null;
            try {
                cursor = resolver.query(
                    MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                    new String[] {MediaStore.Downloads._ID},
                    MediaStore.Downloads.RELATIVE_PATH + " = ? AND " + MediaStore.Downloads.DISPLAY_NAME + " = ?",
                    new String[] {relative, candidate},
                    null
                );
                if (cursor == null || !cursor.moveToFirst()) return candidate;
            } catch (Exception ignored) {
                return candidate;
            } finally {
                closeQuietly(cursor);
            }
        }
        return base + "-" + System.currentTimeMillis() + ext;
    }

    private static File uniqueFile(File dir, String fileName) {
        File candidate = new File(dir, fileName);
        if (!candidate.exists()) return candidate;
        String ext = "";
        String base = fileName;
        int dot = fileName.lastIndexOf('.');
        if (dot > 0) {
            ext = fileName.substring(dot);
            base = fileName.substring(0, dot);
        }
        for (int i = 1; i < 1000; i++) {
            File next = new File(dir, base + " (" + i + ")" + ext);
            if (!next.exists()) return next;
        }
        return new File(dir, base + "-" + System.currentTimeMillis() + ext);
    }

    // ------------------------------------------------------ UDP discovery

    private void discoveryLoop() {
        DatagramSocket socket = null;
        try {
            socket = new DatagramSocket(null);
            discoverySocket = socket;
            socket.setReuseAddress(true);
            socket.setBroadcast(true);
            socket.bind(new InetSocketAddress(DISCOVERY_PORT));
            socket.setSoTimeout(1200);
            byte[] buffer = new byte[1024];
            while (running.get()) {
                DatagramPacket packet = new DatagramPacket(buffer, buffer.length);
                try {
                    socket.receive(packet);
                } catch (SocketTimeoutException ignored) {
                    continue;
                }
                String text = new String(packet.getData(), packet.getOffset(), packet.getLength(), StandardCharsets.UTF_8).trim();
                if (!DISCOVER_REQUEST.equals(text)) continue;
                byte[] reply = (DISCOVER_REPLY_PREFIX + pingJson().toString()).getBytes(StandardCharsets.UTF_8);
                socket.send(new DatagramPacket(reply, reply.length, packet.getAddress(), packet.getPort()));
            }
        } catch (Exception ignored) {
            // Discovery is best-effort. HTTP and Bluetooth keep working.
        } finally {
            closeQuietly(socket);
        }
    }

    // ---------------------------------------------------- Bluetooth server

    private void handleBluetoothClient(BluetoothSocket socket) {
        try {
            BufferedInputStream in = new BufferedInputStream(socket.getInputStream(), 128 * 1024);
            BufferedOutputStream out = new BufferedOutputStream(socket.getOutputStream(), 16 * 1024);
            String greeting = readLine(in, 256);
            if (greeting == null || !BT_GREETING.equals(greeting.trim())) return;
            String headerLine = readLine(in, 16384);
            if (headerLine == null) return;
            JSONObject header = new JSONObject(headerLine);
            String rawName = header.optString("fileName", "file");
            String fileName = sanitizeFileName(baseName(rawName));
            long size = header.optLong("size", -1);
            if (size < 0) return;
            String transferId = header.optString("transferId", "");
            if (transferId.isEmpty() || transferId.length() > 128 || !transferId.matches("[A-Za-z0-9._:-]+")) {
                transferId = UUID.randomUUID().toString();
            }
            if (activeTransfers.containsKey(transferId) || pendingOffers.containsKey(transferId)) {
                transferId = UUID.randomUUID().toString();
            }
            String peerName = sanitizeHeaderText(header.optString("name", "Устройство"), 64);
            if (peerName.isEmpty()) peerName = "Устройство";
            String mime = sanitizeHeaderText(header.optString("mime", "application/octet-stream"), 128);
            if (mime.isEmpty()) mime = "application/octet-stream";
            String host = "";
            try {
                if (socket.getRemoteDevice() != null) host = socket.getRemoteDevice().getAddress();
            } catch (SecurityException ignored) {
                // Address is only informational.
            }
            if (!awaitAcceptance(transferId, "bluetooth", fileName, size, mime, peerName, host)) {
                try {
                    out.write("DENIED\n".getBytes(StandardCharsets.US_ASCII));
                    out.flush();
                } catch (IOException ignored) {
                    // Client is already gone.
                }
                return;
            }
            receivePayload(socket, in, out, transferId, "bluetooth", fileName, mime, peerName, host, size, size, false);
        } catch (Exception ignored) {
            // Malformed input or dropped Bluetooth connection.
        } finally {
            closeQuietly(socket);
        }
    }

    // ------------------------------------------------------------- Helpers

    private List<String> getLocalIps() {
        return getLocalIpsSorted();
    }

    public static List<String> getLocalIpsSorted() {
        List<IpCandidate> candidates = new ArrayList<>();
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces != null && interfaces.hasMoreElements()) {
                NetworkInterface nif = interfaces.nextElement();
                if (!nif.isUp() || nif.isLoopback()) continue;
                String lowerName = nif.getName().toLowerCase(Locale.ROOT);
                if (lowerName.startsWith("rmnet") || lowerName.startsWith("dummy") || lowerName.startsWith("tun") || lowerName.startsWith("tap") || lowerName.startsWith("ppp") || lowerName.startsWith("veth") || lowerName.startsWith("docker") || lowerName.startsWith("br-") || lowerName.startsWith("wg") || lowerName.startsWith("utun") || lowerName.startsWith("zt") || lowerName.startsWith("tailscale")) continue;
                Enumeration<InetAddress> addresses = nif.getInetAddresses();
                while (addresses.hasMoreElements()) {
                    InetAddress address = addresses.nextElement();
                    if (address instanceof Inet4Address && !address.isLoopbackAddress() && !address.isLinkLocalAddress()) {
                        String ip = address.getHostAddress();
                        if (ip != null && !ip.isEmpty()) {
                            candidates.add(new IpCandidate(ip, scoreInterface(lowerName, ip)));
                        }
                    }
                }
            }
        } catch (Exception ignored) {
            // Returns an empty list when network interfaces are unavailable.
        }
        Collections.sort(candidates, (a, b) -> Integer.compare(b.score, a.score));
        List<String> result = new ArrayList<>();
        for (IpCandidate candidate : candidates) {
            if (!result.contains(candidate.ip)) result.add(candidate.ip);
        }
        return result;
    }

    private static final class IpCandidate {
        final String ip;
        final int score;

        IpCandidate(String ip, int score) {
            this.ip = ip;
            this.score = score;
        }
    }

    private static int scoreInterface(String lowerName, String ip) {
        int score = 0;
        if (lowerName.startsWith("wlan") || lowerName.startsWith("wifi") || lowerName.startsWith("ap") || lowerName.startsWith("swlan") || lowerName.startsWith("softap")) {
            score += 6;
        } else if (lowerName.startsWith("p2p") || lowerName.startsWith("eth")) {
            score += 3;
        }
        if (ip.startsWith("192.168.")) score += 4;
        else if (ip.startsWith("10.") || ip.startsWith("172.")) score += 2;
        return score;
    }

    private static JSONObject errorJson(String message) {
        JSONObject object = new JSONObject();
        try {
            object.put("ok", false);
            object.put("error", message);
        } catch (JSONException ignored) {
            // Ignore.
        }
        return object;
    }

    private static void writeJson(OutputStream out, int status, JSONObject payload) throws IOException {
        byte[] body = payload.toString().getBytes(StandardCharsets.UTF_8);
        String reason = status == 200 ? "OK" : status == 400 ? "Bad Request" : status == 403 ? "Forbidden" : status == 404 ? "Not Found" : status == 411 ? "Length Required" : "Internal Server Error";
        String head = "HTTP/1.1 " + status + " " + reason + "\r\n"
            + "Content-Type: application/json; charset=utf-8\r\n"
            + "Content-Length: " + body.length + "\r\n"
            + "Cache-Control: no-store\r\n"
            + "Connection: close\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.US_ASCII));
        out.write(body);
        out.flush();
    }

    private static JSONObject makeEvent(String id, String batchId, String direction, String transport, String status, String fileName, long fileSize, long bytes, String mime, String peerName, String host) {
        JSONObject event = new JSONObject();
        try {
            event.put("id", id);
            if (batchId != null && !batchId.isEmpty()) event.put("batchId", batchId);
            event.put("direction", direction);
            event.put("transport", transport);
            event.put("status", status);
            event.put("fileName", fileName);
            event.put("fileSize", fileSize);
            event.put("bytes", bytes);
            if (mime != null) event.put("mime", mime);
            event.put("peerName", peerName);
            if (host != null) event.put("host", host);
            event.put("timestamp", System.currentTimeMillis());
        } catch (JSONException ignored) {
            // Ignore.
        }
        return event;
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

    private static String cleanDisplayIp(String ip) {
        if (ip == null) return "";
        return ip.startsWith("::ffff:") ? ip.substring(7) : ip;
    }

    private static String sanitizeHeaderText(String value, int maxLength) {
        if (value == null) return "";
        String clean = value.replaceAll("[\\x00-\\x1F\\x7F]+", " ").replaceAll("\\s+", " ").trim();
        return clean.length() > maxLength ? clean.substring(0, maxLength) : clean;
    }

    private static String decodeHeader(String value) {
        if (value == null) return "";
        try {
            return URLDecoder.decode(value, "UTF-8");
        } catch (Exception ignored) {
            return value;
        }
    }

    private static long parseLong(String value, long fallback) {
        if (value == null) return fallback;
        try {
            return Long.parseLong(value.trim());
        } catch (Exception ignored) {
            return fallback;
        }
    }

    private static String baseName(String value) {
        if (value == null) return "file";
        String normalized = value.replace('\\', '/');
        int slash = normalized.lastIndexOf('/');
        return slash >= 0 ? normalized.substring(slash + 1) : normalized;
    }

    public static String sanitizeFileName(String input) {
        String name = input == null ? "" : input;
        name = name.replaceAll("[\\x00-\\x1F\\x7F]", "");
        name = name.replaceAll("[\\\\/:*?\"<>|]", "_");
        name = name.replaceAll("\\s+", " ").trim();
        name = name.replaceAll("[. ]+$", "");
        if (name.isEmpty()) name = "file";
        if (name.matches("(?i)^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\\..*)?$")) name = "_" + name;
        if (name.length() > 180) {
            int dot = name.lastIndexOf('.');
            String ext = dot > 0 && name.length() - dot <= 16 ? name.substring(dot) : "";
            String stem = name.substring(0, 180 - ext.length()).replaceAll("[. ]+$", "");
            name = (stem.isEmpty() ? "file" : stem) + ext;
        }
        return name;
    }

    private static void closeQuietly(Closeable closeable) {
        if (closeable == null) return;
        try {
            closeable.close();
        } catch (Exception ignored) {
            // Ignore.
        }
    }

    private static void closeQuietly(Cursor cursor) {
        if (cursor == null) return;
        try {
            cursor.close();
        } catch (Exception ignored) {
            // Ignore.
        }
    }
}
