package com.rbautoluxe.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

public class RbaQueueWidgetProvider extends AppWidgetProvider {

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        for (int appWidgetId : appWidgetIds) {
            RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.rba_queue_widget);
            PendingIntent pi = RbaWidgetDataHelper.createRouteIntent(context, "/pos/orders", 2003);
            views.setOnClickPendingIntent(R.id.queue_widget_root, pi);
            appWidgetManager.updateAppWidget(appWidgetId, views);

            RbaWidgetDataHelper.fetchSummary((data) -> {
                if (data == null) return;
                RemoteViews updated = new RemoteViews(context.getPackageName(), R.layout.rba_queue_widget);
                updated.setOnClickPendingIntent(R.id.queue_widget_root, pi);

                updated.setTextViewText(R.id.queue_count_queued, String.valueOf(data.optInt("queuedCount", 0)));
                updated.setTextViewText(R.id.queue_count_working, String.valueOf(data.optInt("workingCount", 0)));
                updated.setTextViewText(R.id.queue_count_ready, String.valueOf(data.optInt("readyCount", 0)));

                JSONArray topOrders = data.optJSONArray("topOrders");
                StringBuilder summary = new StringBuilder();
                if (topOrders != null && topOrders.length() > 0) {
                    int limit = Math.min(2, topOrders.length());
                    for (int i = 0; i < limit; i++) {
                        JSONObject item = topOrders.optJSONObject(i);
                        if (item == null) continue;
                        if (summary.length() > 0) summary.append("\n");
                        summary.append(item.optString("plate", "-"))
                               .append(" • ")
                               .append(item.optString("model", "Unit"))
                               .append(" (")
                               .append(item.optString("statusLabel", "-"))
                               .append(")");
                    }
                } else {
                    summary.append("Tidak ada antrian aktif saat ini");
                }
                updated.setTextViewText(R.id.queue_latest_list, summary.toString());
                appWidgetManager.updateAppWidget(appWidgetId, updated);
            });
        }
    }
}
