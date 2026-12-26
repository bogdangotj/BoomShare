package com.boomshare.app;

import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.JSObject;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * In-process event bus between the receive service and the Capacitor plugin.
 * Keeps a small ring of recent transfer events so the UI can catch up after being paused.
 */
public final class TransferBus {

    public interface Listener {
        void onEvent(JSObject event);
    }

    private static final int MAX_RECENT = 200;
    private static final CopyOnWriteArrayList<Listener> LISTENERS = new CopyOnWriteArrayList<>();
    private static final ArrayList<JSONObject> RECENT = new ArrayList<>();
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    private TransferBus() {}

    public static void addListener(Listener listener) {
        if (listener != null) LISTENERS.addIfAbsent(listener);
    }

    public static void removeListener(Listener listener) {
        LISTENERS.remove(listener);
    }

    public static void publish(JSONObject event) {
        if (event == null) return;
        synchronized (RECENT) {
            RECENT.add(event);
            while (RECENT.size() > MAX_RECENT) RECENT.remove(0);
        }
        for (final Listener listener : LISTENERS) {
            MAIN.post(() -> {
                try {
                    listener.onEvent(JSObject.fromJSONObject(event));
                } catch (Exception ignored) {
                    // A closed WebView must not break background receiving.
                }
            });
        }
    }

    public static List<JSONObject> eventsSince(long since) {
        List<JSONObject> result = new ArrayList<>();
        synchronized (RECENT) {
            for (JSONObject event : RECENT) {
                if (event.optLong("timestamp", 0L) >= since) result.add(event);
            }
        }
        return result;
    }
}
