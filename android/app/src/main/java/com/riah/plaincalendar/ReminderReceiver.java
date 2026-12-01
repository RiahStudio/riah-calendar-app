package com.riah.plaincalendar;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.CalendarContract;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;

/**
 * Shows the event reminders itself, like Business Calendar does.
 *
 * The phone's calendar storage fires EVENT_REMINDER at each reminder time and
 * expects a calendar app to turn it into a notification. On Captain's S22 the
 * alarms fired on time but Samsung Calendar never posted one (2026-11-13), so
 * reminders set in Riah Calendar went silent. This receiver posts them.
 */
public class ReminderReceiver extends BroadcastReceiver {
    private static final String TAG = "RiahReminder";
    static final String CHANNEL_ID = "riah_reminders";
    /** Ignore alarms older than this (e.g. re-sent after a reboot). */
    private static final long MAX_LATE_MS = 30L * 60L * 1000L;

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !CalendarContract.ACTION_EVENT_REMINDER.equals(intent.getAction())) return;
        final PendingResult pending = goAsync();
        new Thread(() -> {
            try {
                handle(context.getApplicationContext(), intent);
            } catch (Exception e) {
                Log.e(TAG, "reminder failed", e);
            } finally {
                pending.finish();
            }
        }).start();
    }

    private void handle(Context ctx, Intent intent) {
        long alarmTime = intent.getLongExtra(CalendarContract.CalendarAlerts.ALARM_TIME, -1);
        if (alarmTime < 0) {
            Uri data = intent.getData();
            if (data != null && data.getLastPathSegment() != null) {
                try { alarmTime = Long.parseLong(data.getLastPathSegment()); } catch (NumberFormatException ignored) {}
            }
        }
        if (alarmTime < 0) return;
        if (System.currentTimeMillis() - alarmTime > MAX_LATE_MS) return;
        if (ctx.checkSelfPermission(android.Manifest.permission.READ_CALENDAR) != PackageManager.PERMISSION_GRANTED) return;

        ensureChannel(ctx);
        NotificationManagerCompat nm = NotificationManagerCompat.from(ctx);
        if (!nm.areNotificationsEnabled()) return;

        String[] proj = new String[] {
            CalendarContract.CalendarAlerts.EVENT_ID,
            CalendarContract.CalendarAlerts.TITLE,
            CalendarContract.CalendarAlerts.BEGIN,
            CalendarContract.CalendarAlerts.END,
            CalendarContract.CalendarAlerts.ALL_DAY,
            CalendarContract.CalendarAlerts.EVENT_LOCATION,
            CalendarContract.CalendarAlerts.SELF_ATTENDEE_STATUS,
            CalendarContract.CalendarAlerts.MINUTES,
        };
        try (Cursor c = ctx.getContentResolver().query(
                CalendarContract.CalendarAlerts.CONTENT_URI, proj,
                CalendarContract.CalendarAlerts.ALARM_TIME + " = ?",
                new String[] { String.valueOf(alarmTime) }, null)) {
            if (c == null) return;
            while (c.moveToNext()) {
                long eventId = c.getLong(0);
                String title = c.getString(1);
                long begin = c.getLong(2);
                long end = c.getLong(3);
                boolean allDay = c.getInt(4) != 0;
                String where = c.getString(5);
                int self = c.isNull(6) ? 0 : c.getInt(6);
                if (self == CalendarContract.Attendees.ATTENDEE_STATUS_DECLINED) continue;
                post(ctx, nm, eventId, title, begin, end, allDay, where);
            }
        }
    }

    private void post(Context ctx, NotificationManagerCompat nm, long eventId, String title,
                      long begin, long end, boolean allDay, String where) {
        String name = (title == null || title.trim().isEmpty()) ? "(No title)" : title.trim();
        String when;
        if (allDay) {
            SimpleDateFormat d = new SimpleDateFormat("EEE, MMM d", Locale.US);
            d.setTimeZone(TimeZone.getTimeZone("UTC")); // all-day events are stored at UTC midnight
            when = "All day · " + d.format(new Date(begin));
        } else {
            SimpleDateFormat t = new SimpleDateFormat("h:mm a", Locale.US);
            when = t.format(new Date(begin)) + (end > begin ? " – " + t.format(new Date(end)) : "");
            if (!isSameDay(begin, System.currentTimeMillis())) {
                when = new SimpleDateFormat("EEE, MMM d", Locale.US).format(new Date(begin)) + " · " + when;
            }
        }
        String text = (where != null && !where.trim().isEmpty()) ? when + " · " + where.trim() : when;

        Intent open = new Intent(ctx, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int id = (int) ((eventId * 31L) ^ (begin / 60000L));
        PendingIntent pi = PendingIntent.getActivity(ctx, id, open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_reminder)
            .setContentTitle(name)
            .setContentText(text)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
            .setCategory(NotificationCompat.CATEGORY_EVENT)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setWhen(begin)
            .setShowWhen(false)
            .setAutoCancel(true)
            .setContentIntent(pi);
        try {
            nm.notify("event", id, b.build());
        } catch (SecurityException e) {
            Log.w(TAG, "notification permission missing", e);
        }
    }

    private static boolean isSameDay(long a, long b) {
        SimpleDateFormat k = new SimpleDateFormat("yyyyMMdd", Locale.US);
        return k.format(new Date(a)).equals(k.format(new Date(b)));
    }

    static void ensureChannel(Context ctx) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager m = ctx.getSystemService(NotificationManager.class);
        if (m == null || m.getNotificationChannel(CHANNEL_ID) != null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "Event reminders", NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription("Reminders for your calendar events");
        ch.enableVibration(true);
        m.createNotificationChannel(ch);
    }
}
