package com.rbautoluxe.app;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private WebView printWebViewRef;
    private String pendingRoute = null;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Minta izin POST_NOTIFICATIONS (Android 13+), RECORD_AUDIO (Voice Note), & Galeri
        java.util.List<String> neededPermissions = new java.util.ArrayList<>();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                neededPermissions.add(Manifest.permission.POST_NOTIFICATIONS);
            }
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.READ_MEDIA_IMAGES)
                    != PackageManager.PERMISSION_GRANTED) {
                neededPermissions.add(Manifest.permission.READ_MEDIA_IMAGES);
            }
        } else {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.READ_EXTERNAL_STORAGE)
                    != PackageManager.PERMISSION_GRANTED) {
                neededPermissions.add(Manifest.permission.READ_EXTERNAL_STORAGE);
            }
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            neededPermissions.add(Manifest.permission.RECORD_AUDIO);
        }
        if (!neededPermissions.isEmpty()) {
            ActivityCompat.requestPermissions(
                this,
                neededPermissions.toArray(new String[0]),
                101
            );
        }

        // Bridge native PrintManager & AlarmManager agar cetak PDF & alarm background berfungsi di APK
        if (this.bridge != null && this.bridge.getWebView() != null) {
            this.bridge.getWebView().addJavascriptInterface(new AndroidPrintBridge(), "AndroidPrintBridge");
            this.bridge.getWebView().addJavascriptInterface(new AndroidAlarmBridge(), "AndroidAlarmBridge");
        }
        handleWidgetRouteIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleWidgetRouteIntent(intent);
    }

    private void handleWidgetRouteIntent(Intent intent) {
        if (intent == null) return;
        String route = intent.getStringExtra("extra_route");
        if ((route == null || !route.startsWith("/")) && intent.getDataString() != null) {
            String dataStr = intent.getDataString();
            if (dataStr != null && dataStr.startsWith("https://rb-autoluxe.vercel.app/")) {
                route = dataStr.substring("https://rb-autoluxe.vercel.app".length());
            }
        }
        if (route != null && route.startsWith("/")) {
            pendingRoute = route.replace("'", "");
            tryApplyPendingRoute(0);
        }
    }

    private void tryApplyPendingRoute(final int attempt) {
        if (pendingRoute == null || attempt > 25) return;
        if (this.bridge == null || this.bridge.getWebView() == null) {
            new android.os.Handler(android.os.Looper.getMainLooper())
                .postDelayed(() -> tryApplyPendingRoute(attempt + 1), 300);
            return;
        }
        final WebView webView = this.bridge.getWebView();
        webView.postDelayed(() -> {
            if (pendingRoute == null) return;
            String currentUrl = webView.getUrl();
            int progress = webView.getProgress();
            if (currentUrl != null && currentUrl.startsWith("https://rb-autoluxe.vercel.app") && progress >= 85) {
                final String target = pendingRoute;
                pendingRoute = null;
                webView.evaluateJavascript(
                    "if((window.location.pathname + window.location.search) !== '" + target + "'){window.location.assign('" + target + "');}",
                    null
                );
            } else {
                tryApplyPendingRoute(attempt + 1);
            }
        }, 300);
    }

    private class AndroidAlarmBridge {
        @JavascriptInterface
        public void syncAlarms(final String configJson) {
            RbaAlarmReceiver.saveAndScheduleAll(MainActivity.this, configJson);
        }

        @JavascriptInterface
        public void stopAlarm() {
            Intent stopIntent = new Intent(MainActivity.this, RbaAlarmService.class);
            stopIntent.setAction(RbaAlarmService.ACTION_STOP);
            startService(stopIntent);
        }
    }

    private class AndroidPrintBridge {
        @JavascriptInterface
        public void printHtml(final String htmlContent, final String jobName) {
            runOnUiThread(() -> {
                WebView printWebView = new WebView(MainActivity.this);
                printWebView.getSettings().setJavaScriptEnabled(false);
                printWebView.setWebViewClient(new WebViewClient() {
                    @Override
                    public void onPageFinished(WebView view, String url) {
                        PrintManager printManager = (PrintManager) getSystemService(Context.PRINT_SERVICE);
                        if (printManager != null) {
                            PrintAttributes attrs = new PrintAttributes.Builder()
                                .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                                .build();
                            printManager.print(
                                jobName,
                                view.createPrintDocumentAdapter(jobName),
                                attrs
                            );
                        }
                        printWebViewRef = null;
                    }
                });
                printWebViewRef = printWebView;
                printWebView.loadDataWithBaseURL(
                    "https://rb-autoluxe.vercel.app",
                    htmlContent,
                    "text/html",
                    "UTF-8",
                    null
                );
            });
        }

        @JavascriptInterface
        public void printCurrentPage(final String jobName) {
            runOnUiThread(() -> {
                if (bridge != null && bridge.getWebView() != null) {
                    PrintManager printManager = (PrintManager) getSystemService(Context.PRINT_SERVICE);
                    if (printManager != null) {
                        PrintAttributes attrs = new PrintAttributes.Builder()
                            .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                            .build();
                        printManager.print(
                            jobName,
                            bridge.getWebView().createPrintDocumentAdapter(jobName),
                            attrs
                        );
                    }
                }
            });
        }
    }
}
