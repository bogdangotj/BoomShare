package com.boomshare.app;

import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(BoomSharePlugin.class);
        BoomSharePlugin.captureShareIntent(getIntent());
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        BoomSharePlugin.captureShareIntent(intent);
    }

    @Override
    public void onResume() {
        super.onResume();
        restoreWebView();
    }

    @Override
    public void onPause() {
        mainHandler.removeCallbacksAndMessages(null);
        super.onPause();
    }

    @Override
    public void onDestroy() {
        mainHandler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) restoreWebView();
    }

    private void restoreWebView() {
        mainHandler.removeCallbacksAndMessages(null);
        doRestoreWebView();
        mainHandler.postDelayed(this::doRestoreWebView, 250);
        mainHandler.postDelayed(this::doRestoreWebView, 600);
    }

    private void doRestoreWebView() {
        Bridge bridge = getBridge();
        WebView webView = bridge != null ? bridge.getWebView() : null;
        if (webView == null) return;
        try {
            webView.onResume();
        } catch (Exception ignored) {
            // WebView may already be resumed.
        }
        try {
            webView.resumeTimers();
        } catch (Exception ignored) {
            // Ignore.
        }
        webView.setVisibility(View.VISIBLE);
        webView.setAlpha(1f);
        webView.requestLayout();
        webView.invalidate();
        webView.post(() -> {
            webView.requestLayout();
            webView.invalidate();
        });
    }
}