package com.boomshare.app;

import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(BoomSharePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }

    @Override
    public void onResume() {
        super.onResume();
        restoreWebView();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) restoreWebView();
    }

    private void restoreWebView() {
        doRestoreWebView();
        new Handler(Looper.getMainLooper()).postDelayed(this::doRestoreWebView, 250);
        new Handler(Looper.getMainLooper()).postDelayed(this::doRestoreWebView, 600);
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