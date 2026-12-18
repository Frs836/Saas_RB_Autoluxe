package com.rbautoluxe.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.widget.RemoteViews;

public class RbaQuickWidgetProvider extends AppWidgetProvider {

    private static PendingIntent createRouteIntent(Context context, String route, int requestCode) {
        Intent intent = new Intent(context, MainActivity.class);
        intent.setAction("com.rbautoluxe.app.OPEN_ROUTE_" + requestCode);
        intent.putExtra("extra_route", route);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        for (int appWidgetId : appWidgetIds) {
            RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.rba_quick_widget);
            views.setOnClickPendingIntent(R.id.btn_widget_pos, createRouteIntent(context, "/pos", 1001));
            views.setOnClickPendingIntent(R.id.btn_widget_queue, createRouteIntent(context, "/pos/orders", 1002));
            views.setOnClickPendingIntent(R.id.btn_widget_komisi, createRouteIntent(context, "/komisi", 1003));
            views.setOnClickPendingIntent(R.id.btn_widget_log, createRouteIntent(context, "/laporan/aktivitas", 1004));
            appWidgetManager.updateAppWidget(appWidgetId, views);
        }
    }
}
