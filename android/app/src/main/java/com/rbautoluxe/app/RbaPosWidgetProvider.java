package com.rbautoluxe.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.widget.RemoteViews;

public class RbaPosWidgetProvider extends AppWidgetProvider {

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        for (int appWidgetId : appWidgetIds) {
            RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.rba_pos_widget);
            PendingIntent pi = RbaWidgetDataHelper.createRouteIntent(context, "/pos", 2001);
            views.setOnClickPendingIntent(R.id.pos_widget_root, pi);
            views.setOnClickPendingIntent(R.id.btn_open_pos, pi);
            appWidgetManager.updateAppWidget(appWidgetId, views);

            RbaWidgetDataHelper.fetchSummary((data) -> {
                if (data == null) return;
                RemoteViews updated = new RemoteViews(context.getPackageName(), R.layout.rba_pos_widget);
                updated.setOnClickPendingIntent(R.id.pos_widget_root, pi);
                updated.setOnClickPendingIntent(R.id.btn_open_pos, pi);
                boolean shiftOpen = data.optBoolean("shiftOpen", false);
                String branch = data.optString("branchName", "RB AUTOLUXE");
                updated.setTextViewText(R.id.pos_shift_badge, shiftOpen ? "KASIR AKTIF" : "KASIR TUTUP");
                updated.setTextViewText(R.id.pos_sub_info, branch + " • Cuci, Detailing, Coating");
                appWidgetManager.updateAppWidget(appWidgetId, updated);
            });
        }
    }
}
