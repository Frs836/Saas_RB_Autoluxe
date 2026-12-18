package com.rbautoluxe.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.graphics.Bitmap;
import android.widget.RemoteViews;

import org.json.JSONArray;

public class RbaOmsetWidgetProvider extends AppWidgetProvider {

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        for (int appWidgetId : appWidgetIds) {
            RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.rba_omset_widget);
            PendingIntent pi = RbaWidgetDataHelper.createRouteIntent(context, "/omset", 2002);
            views.setOnClickPendingIntent(R.id.omset_widget_root, pi);
            appWidgetManager.updateAppWidget(appWidgetId, views);

            RbaWidgetDataHelper.fetchSummary((data) -> {
                if (data == null) return;
                RemoteViews updated = new RemoteViews(context.getPackageName(), R.layout.rba_omset_widget);
                updated.setOnClickPendingIntent(R.id.omset_widget_root, pi);
                double todayOmset = data.optDouble("todayOmset", 0);
                int todayOrders = data.optInt("todayOrders", 0);
                JSONArray chart7d = data.optJSONArray("chart7d");
                Bitmap chartBmp = RbaWidgetDataHelper.renderLineChartBitmap(chart7d);

                updated.setTextViewText(R.id.omset_amount_text, RbaWidgetDataHelper.formatRupiah(todayOmset));
                updated.setTextViewText(R.id.omset_order_count, todayOrders + " Order");
                updated.setImageViewBitmap(R.id.omset_chart_image, chartBmp);
                appWidgetManager.updateAppWidget(appWidgetId, updated);
            });
        }
    }
}
