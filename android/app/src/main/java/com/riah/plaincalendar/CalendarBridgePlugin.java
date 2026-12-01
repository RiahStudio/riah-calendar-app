package com.riah.plaincalendar;

import android.Manifest;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.provider.CalendarContract;
import android.provider.Settings;
import android.util.Log;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONObject;

import java.util.HashMap;
import java.util.Map;
import java.util.TimeZone;

/**
 * Native bridge to the Android CalendarProvider — the same store Business
 * Calendar reads/writes. Google accounts sync into it via the OS, so events
 * from Gmail/Google Calendar appear here without any separate OAuth flow.
 */
@CapacitorPlugin(
    name = "CalendarBridge",
    permissions = {
        @Permission(alias = "calendar", strings = {
            Manifest.permission.READ_CALENDAR,
            Manifest.permission.WRITE_CALENDAR
        })
    }
)
public class CalendarBridgePlugin extends Plugin {

    private static final String TAG = "CalendarBridge";

    @PluginMethod
    public void hasPermission(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("value", getPermissionState("calendar") == PermissionState.GRANTED);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        if (getPermissionState("calendar") == PermissionState.GRANTED) {
            JSObject ret = new JSObject();
            ret.put("value", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("calendar", call, "permissionResult");
    }

    @PermissionCallback
    private void permissionResult(PluginCall call) {
        boolean granted = getPermissionState("calendar") == PermissionState.GRANTED;
        JSObject ret = new JSObject();
        ret.put("value", granted);
        call.resolve(ret);
    }

    @PluginMethod
    public void listCalendars(PluginCall call) {
        if (!checkPermission(call)) return;
        JSArray out = new JSArray();
        Cursor c = null;
        try {
            c = getContext().getContentResolver().query(
                CalendarContract.Calendars.CONTENT_URI,
                new String[]{
                    CalendarContract.Calendars._ID,
                    CalendarContract.Calendars.CALENDAR_DISPLAY_NAME,
                    CalendarContract.Calendars.ACCOUNT_NAME,
                    CalendarContract.Calendars.CALENDAR_COLOR,
                    CalendarContract.Calendars.VISIBLE,
                    CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL,
                    CalendarContract.Calendars.IS_PRIMARY,
                    CalendarContract.Calendars.ALLOWED_REMINDERS,
                    CalendarContract.Calendars.ACCOUNT_TYPE
                },
                null, null,
                CalendarContract.Calendars.CALENDAR_DISPLAY_NAME + " ASC"
            );
            if (c != null) {
                while (c.moveToNext()) {
                    JSObject cal = new JSObject();
                    long id = c.getLong(0);
                    cal.put("id", String.valueOf(id));
                    cal.put("name", c.getString(1));
                    cal.put("account", c.getString(2));
                    cal.put("color", c.getInt(3));
                    cal.put("visible", c.getInt(4) == 1);
                    cal.put("canWrite", c.getInt(5) >= CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR);
                    cal.put("isPrimary", !c.isNull(6) && c.getInt(6) == 1);
                    String allowed = c.getString(7);
                    cal.put("allowedReminders", allowed != null ? allowed : "");
                    cal.put("accountType", c.getString(8));
                    out.put(cal);
                }
            }
        } catch (Exception e) {
            Log.e(TAG, "listCalendars error", e);
            call.reject("listCalendars failed: " + e.getMessage());
            return;
        } finally {
            if (c != null) c.close();
        }
        JSObject ret = new JSObject();
        ret.put("calendars", out);
        call.resolve(ret);
    }

    /**
     * Fetch occurrences in [startMs, endMs] from CalendarContract.Instances.
     * Instances is the table Google Calendar actually fills for "what's on this
     * day." Querying Events with a fake "visibility" column threw on stock
     * Android, so the JS load failed and the grid stayed empty while Sync still
     * said it worked. Each row is already expanded — leave rrule empty.
     */
    @PluginMethod
    public void queryEvents(PluginCall call) {
        if (!checkPermission(call)) return;
        long endMs = call.getLong("endMs", System.currentTimeMillis() + 400L * 24 * 3600 * 1000);
        long startMs = call.getLong("startMs", endMs - 800L * 24 * 3600 * 1000);
        JSArray out = new JSArray();
        Cursor c = null;
        try {
            Uri.Builder builder = CalendarContract.Instances.CONTENT_URI.buildUpon();
            ContentUris.appendId(builder, startMs);
            ContentUris.appendId(builder, endMs);
            c = getContext().getContentResolver().query(
                builder.build(),
                new String[]{
                    CalendarContract.Instances.EVENT_ID,
                    CalendarContract.Instances.CALENDAR_ID,
                    CalendarContract.Instances.TITLE,
                    CalendarContract.Instances.DESCRIPTION,
                    CalendarContract.Instances.EVENT_LOCATION,
                    CalendarContract.Instances.BEGIN,
                    CalendarContract.Instances.END,
                    CalendarContract.Instances.ALL_DAY,
                    CalendarContract.Instances.AVAILABILITY,
                    CalendarContract.Events.ACCESS_LEVEL
                },
                null, null,
                CalendarContract.Instances.BEGIN + " ASC"
            );
            if (c != null) {
                Map<String, JSArray> remMap = loadReminders();
                Map<String, String> attMap = loadAttendees();
                while (c.moveToNext()) {
                    JSObject ev = new JSObject();
                    String id = String.valueOf(c.getLong(0));
                    ev.put("id", id);
                    ev.put("calendarId", String.valueOf(c.getLong(1)));
                    ev.put("title", c.getString(2));
                    ev.put("notes", c.getString(3));
                    ev.put("location", c.getString(4));
                    ev.put("startMs", c.getLong(5));
                    long end = c.getLong(6);
                    ev.put("endMs", end > 0 ? end : c.getLong(5) + 3600_000L);
                    ev.put("allDay", c.getInt(7) == 1);
                    ev.put("rrule", "");
                    ev.put("availability", c.getInt(8));
                    ev.put("visibility", c.getInt(9));
                    JSArray rems = remMap.get(id);
                    ev.put("reminders", rems != null ? rems : new JSArray());
                    String atts = attMap.get(id);
                    ev.put("attendees", atts != null ? atts : "");
                    out.put(ev);
                }
            }
        } catch (Exception e) {
            Log.e(TAG, "queryEvents error", e);
            call.reject("queryEvents failed: " + e.getMessage());
            return;
        } finally {
            if (c != null) c.close();
        }
        JSObject ret = new JSObject();
        ret.put("events", out);
        call.resolve(ret);
    }

    /**
     * One series row from Events (RRULE + reminders with method). Instances
     * query leaves rrule empty on purpose so JS does not re-expand Google's
     * already-expanded occurrences.
     */
    @PluginMethod
    public void getEvent(PluginCall call) {
        if (!checkPermission(call)) return;
        Cursor c = null;
        try {
            long eventId = Long.parseLong(call.getString("id"));
            c = getContext().getContentResolver().query(
                ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, eventId),
                new String[]{
                    CalendarContract.Events._ID,
                    CalendarContract.Events.RRULE,
                    CalendarContract.Events.CALENDAR_ID,
                    CalendarContract.Events.AVAILABILITY,
                    CalendarContract.Events.ACCESS_LEVEL,
                    CalendarContract.Events.DTSTART,
                    CalendarContract.Events.DTEND,
                    CalendarContract.Events.DURATION,
                    CalendarContract.Events.ALL_DAY,
                    CalendarContract.Events.TITLE,
                    CalendarContract.Events.EVENT_TIMEZONE
                },
                null, null, null);
            JSObject ev = new JSObject();
            ev.put("id", String.valueOf(eventId));
            ev.put("rrule", "");
            if (c != null && c.moveToFirst()) {
                String rrule = c.getString(1);
                ev.put("rrule", rrule != null ? rrule : "");
                ev.put("calendarId", String.valueOf(c.getLong(2)));
                ev.put("availability", c.getInt(3));
                ev.put("visibility", c.getInt(4));
                ev.put("dtstart", c.getLong(5));
                ev.put("dtend", c.getLong(6));
                ev.put("allDay", c.getInt(8) == 1);
                ev.put("title", c.getString(9) != null ? c.getString(9) : "");
            }
            JSArray rems = new JSArray();
            Cursor rc = null;
            try {
                rc = getContext().getContentResolver().query(
                    CalendarContract.Reminders.CONTENT_URI,
                    new String[]{
                        CalendarContract.Reminders.MINUTES,
                        CalendarContract.Reminders.METHOD
                    },
                    CalendarContract.Reminders.EVENT_ID + " = ?",
                    new String[]{String.valueOf(eventId)},
                    null);
                if (rc != null) {
                    while (rc.moveToNext()) {
                        rems.put(reminderObject(rc.getLong(0), rc.getInt(1)));
                    }
                }
            } finally {
                if (rc != null) rc.close();
            }
            ev.put("reminders", rems);
            call.resolve(ev);
        } catch (Exception e) {
            Log.e(TAG, "getEvent error", e);
            call.reject("getEvent failed: " + e.getMessage());
        } finally {
            if (c != null) c.close();
        }
    }

    private JSObject reminderObject(long minutes, int method) {
        JSObject r = new JSObject();
        r.put("minutes", minutes);
        r.put("method", method == CalendarContract.Reminders.METHOD_EMAIL ? "email" : "alert");
        return r;
    }

    private Map<String, JSArray> loadReminders() {
        Map<String, JSArray> map = new HashMap<>();
        Cursor rc = null;
        try {
            rc = getContext().getContentResolver().query(
                CalendarContract.Reminders.CONTENT_URI,
                new String[]{
                    CalendarContract.Reminders.EVENT_ID,
                    CalendarContract.Reminders.MINUTES,
                    CalendarContract.Reminders.METHOD
                },
                null, null, null);
            if (rc != null) {
                while (rc.moveToNext()) {
                    String eid = String.valueOf(rc.getLong(0));
                    JSArray arr = map.get(eid);
                    if (arr == null) { arr = new JSArray(); map.put(eid, arr); }
                    arr.put(reminderObject(rc.getLong(1), rc.getInt(2)));
                }
            }
        } catch (Exception e) {
            Log.e(TAG, "loadReminders error", e);
        } finally {
            if (rc != null) rc.close();
        }
        return map;
    }

    private Map<String, String> loadAttendees() {
        Map<String, String> map = new HashMap<>();
        Cursor ac = null;
        try {
            ac = getContext().getContentResolver().query(
                CalendarContract.Attendees.CONTENT_URI,
                new String[]{CalendarContract.Attendees.EVENT_ID, CalendarContract.Attendees.ATTENDEE_NAME, CalendarContract.Attendees.ATTENDEE_EMAIL},
                null, null, null);
            if (ac != null) {
                while (ac.moveToNext()) {
                    String eid = String.valueOf(ac.getLong(0));
                    String name = ac.getString(1);
                    String email = ac.getString(2);
                    String part = (name != null && !name.isEmpty()) ? name : (email != null ? email : "");
                    if (part.isEmpty()) continue;
                    String prev = map.get(eid);
                    map.put(eid, prev == null || prev.isEmpty() ? part : prev + ", " + part);
                }
            }
        } catch (Exception e) {
            Log.e(TAG, "loadAttendees error", e);
        } finally {
            if (ac != null) ac.close();
        }
        return map;
    }

    private int reminderMethod(String method) {
        if (method != null && method.equalsIgnoreCase("email")) {
            return CalendarContract.Reminders.METHOD_EMAIL;
        }
        return CalendarContract.Reminders.METHOD_ALERT;
    }

    private void writeReminders(long eventId, JSArray reminders) {
        if (reminders == null) return;
        for (int i = 0; i < reminders.length(); i++) {
            try {
                long mins = -1;
                int method = CalendarContract.Reminders.METHOD_ALERT;
                JSONObject jo = reminders.optJSONObject(i);
                if (jo != null) {
                    mins = jo.optLong("minutes", -1);
                    method = reminderMethod(jo.optString("method", "alert"));
                } else {
                    mins = reminders.optLong(i, -1);
                }
                if (mins < 0) continue;
                ContentValues rv = new ContentValues();
                rv.put(CalendarContract.Reminders.EVENT_ID, eventId);
                rv.put(CalendarContract.Reminders.MINUTES, mins);
                rv.put(CalendarContract.Reminders.METHOD, method);
                getContext().getContentResolver().insert(CalendarContract.Reminders.CONTENT_URI, rv);
            } catch (Exception e) {
                Log.e(TAG, "writeReminders error", e);
            }
        }
    }

    private void writeAttendees(long eventId, String raw) {
        if (raw == null || raw.trim().isEmpty()) return;
        String[] parts = raw.split(",");
        for (String p : parts) {
            String s = p.trim();
            if (s.isEmpty()) continue;
            try {
                ContentValues av = new ContentValues();
                av.put(CalendarContract.Attendees.EVENT_ID, eventId);
                av.put(CalendarContract.Attendees.ATTENDEE_RELATIONSHIP, CalendarContract.Attendees.RELATIONSHIP_ATTENDEE);
                av.put(CalendarContract.Attendees.ATTENDEE_TYPE, CalendarContract.Attendees.TYPE_REQUIRED);
                av.put(CalendarContract.Attendees.ATTENDEE_STATUS, CalendarContract.Attendees.ATTENDEE_STATUS_NONE);
                if (s.contains("@")) {
                    av.put(CalendarContract.Attendees.ATTENDEE_EMAIL, s);
                    av.put(CalendarContract.Attendees.ATTENDEE_NAME, s.substring(0, s.indexOf('@')));
                } else {
                    av.put(CalendarContract.Attendees.ATTENDEE_NAME, s);
                }
                getContext().getContentResolver().insert(CalendarContract.Attendees.CONTENT_URI, av);
            } catch (Exception e) {
                Log.e(TAG, "writeAttendees error", e);
            }
        }
    }

    private String callScope(PluginCall call) {
        String s = call.getString("scope");
        return (s == null || s.isEmpty()) ? "all" : s;
    }

    /** JS often sends ids as strings; Capacitor getLong() then returns null. */
    private long longArg(PluginCall call, String key, long fallback) {
        JSObject data = call.getData();
        if (data == null || !data.has(key) || data.isNull(key)) return fallback;
        try {
            Object raw = data.get(key);
            if (raw instanceof Number) return ((Number) raw).longValue();
            String s = String.valueOf(raw).trim();
            if (s.isEmpty() || "null".equals(s) || "undefined".equals(s)) return fallback;
            return Long.parseLong(s);
        } catch (Exception e) {
            return fallback;
        }
    }

    private long callInstanceMs(PluginCall call) {
        return longArg(call, "instanceStartMs", 0L);
    }

    private String untilStamp(long ms, boolean allDay) {
        java.util.Calendar cal = java.util.Calendar.getInstance(TimeZone.getTimeZone("UTC"));
        cal.setTimeInMillis(ms);
        if (allDay) {
            return String.format(java.util.Locale.US, "%04d%02d%02d",
                cal.get(java.util.Calendar.YEAR),
                cal.get(java.util.Calendar.MONTH) + 1,
                cal.get(java.util.Calendar.DAY_OF_MONTH));
        }
        return String.format(java.util.Locale.US, "%04d%02d%02dT%02d%02d%02dZ",
            cal.get(java.util.Calendar.YEAR),
            cal.get(java.util.Calendar.MONTH) + 1,
            cal.get(java.util.Calendar.DAY_OF_MONTH),
            cal.get(java.util.Calendar.HOUR_OF_DAY),
            cal.get(java.util.Calendar.MINUTE),
            cal.get(java.util.Calendar.SECOND));
    }

    private String withUntil(String rrule, long untilMs, boolean allDay) {
        if (rrule == null) rrule = "";
        String cleaned = rrule.replaceAll(";?UNTIL=[^;]+", "").replaceAll(";?COUNT=[^;]+", "");
        if (cleaned.startsWith(";")) cleaned = cleaned.substring(1);
        if (cleaned.isEmpty()) return cleaned;
        return cleaned + ";UNTIL=" + untilStamp(Math.max(0L, untilMs - 1000L), allDay);
    }

    private Cursor eventRow(long eventId) {
        return getContext().getContentResolver().query(
            ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, eventId),
            new String[]{
                CalendarContract.Events._ID,
                CalendarContract.Events.RRULE,
                CalendarContract.Events.CALENDAR_ID,
                CalendarContract.Events.DTSTART,
                CalendarContract.Events.DTEND,
                CalendarContract.Events.DURATION,
                CalendarContract.Events.ALL_DAY,
                CalendarContract.Events.TITLE,
                CalendarContract.Events.EVENT_TIMEZONE,
                CalendarContract.Events.DESCRIPTION,
                CalendarContract.Events.EVENT_LOCATION
            },
            null, null, null);
    }

    private long rowDuration(Cursor c) {
        long start = c.getLong(3);
        long end = c.isNull(4) ? 0 : c.getLong(4);
        if (end > start) return end - start;
        return c.getInt(6) == 1 ? 24L * 3600_000L : 3600_000L;
    }

    private void fillEventValues(PluginCall call, ContentValues v) {
        if (call.getString("title") != null) v.put(CalendarContract.Events.TITLE, call.getString("title"));
        if (call.getString("notes") != null) v.put(CalendarContract.Events.DESCRIPTION, call.getString("notes"));
        if (call.getString("location") != null) v.put(CalendarContract.Events.EVENT_LOCATION, call.getString("location"));
        if (call.getLong("startMs", Long.MIN_VALUE) != Long.MIN_VALUE) v.put(CalendarContract.Events.DTSTART, call.getLong("startMs"));
        if (call.getLong("endMs", Long.MIN_VALUE) != Long.MIN_VALUE) v.put(CalendarContract.Events.DTEND, call.getLong("endMs"));
        if (call.hasOption("allDay")) v.put(CalendarContract.Events.ALL_DAY, Boolean.TRUE.equals(call.getBoolean("allDay")) ? 1 : 0);
        if (call.hasOption("availability")) v.put(CalendarContract.Events.AVAILABILITY, call.getInt("availability"));
        if (call.hasOption("visibility")) v.put(CalendarContract.Events.ACCESS_LEVEL, call.getInt("visibility"));
        v.put(CalendarContract.Events.EVENT_TIMEZONE, TimeZone.getDefault().getID());
    }

    private void replaceRemindersAndAttendees(PluginCall call, long eventId) {
        if (call.hasOption("reminders") || call.hasOption("reminderMinutes")) {
            getContext().getContentResolver().delete(
                CalendarContract.Reminders.CONTENT_URI,
                CalendarContract.Reminders.EVENT_ID + " = ?",
                new String[]{String.valueOf(eventId)});
            JSArray reminders = call.getArray("reminders");
            if (reminders == null) {
                Long reminder = call.getLong("reminderMinutes", 0L);
                if (reminder != null && reminder > 0) {
                    reminders = new JSArray();
                    reminders.put(reminder);
                }
            }
            writeReminders(eventId, reminders);
        }
        if (call.getString("attendees") != null || call.getObject("attendees") != null) {
            getContext().getContentResolver().delete(
                CalendarContract.Attendees.CONTENT_URI,
                CalendarContract.Attendees.EVENT_ID + " = ?",
                new String[]{String.valueOf(eventId)});
            writeAttendees(eventId, call.getString("attendees"));
        }
    }

    private boolean deleteThisInstance(long eventId, long inst) {
        if (inst <= 0) return false;
        Cursor c = null;
        try {
            c = eventRow(eventId);
            if (c == null || !c.moveToFirst()) return false;
            String rrule = c.getString(1);
            if (rrule == null || rrule.isEmpty()) return false;
            boolean allDay = c.getInt(6) == 1;
            ContentValues v = new ContentValues();
            v.put(CalendarContract.Events.CALENDAR_ID, c.getLong(2));
            v.put(CalendarContract.Events.TITLE, c.getString(7));
            v.put(CalendarContract.Events.DESCRIPTION, c.getString(9));
            v.put(CalendarContract.Events.EVENT_LOCATION, c.getString(10));
            v.put(CalendarContract.Events.DTSTART, inst);
            v.put(CalendarContract.Events.DTEND, inst + rowDuration(c));
            v.put(CalendarContract.Events.ALL_DAY, allDay ? 1 : 0);
            String tz = c.getString(8);
            v.put(CalendarContract.Events.EVENT_TIMEZONE, tz != null && !tz.isEmpty() ? tz : TimeZone.getDefault().getID());
            v.put(CalendarContract.Events.ORIGINAL_ID, eventId);
            v.put(CalendarContract.Events.ORIGINAL_INSTANCE_TIME, inst);
            v.put(CalendarContract.Events.ORIGINAL_ALL_DAY, allDay ? 1 : 0);
            v.put(CalendarContract.Events.STATUS, CalendarContract.Events.STATUS_CANCELED);
            v.put(CalendarContract.Events.HAS_ALARM, 0);
            getContext().getContentResolver().insert(CalendarContract.Events.CONTENT_URI, v);
            return true;
        } finally {
            if (c != null) c.close();
        }
    }

    /** Google often ignores an RRULE UNTIL shrink. Cancel each leftover occurrence instead. */
    private int cancelInstancesFrom(long eventId, long inst) {
        if (eventId <= 0 || inst <= 0) return 0;
        java.util.ArrayList<Long> begins = new java.util.ArrayList<>();
        Uri.Builder builder = CalendarContract.Instances.CONTENT_URI.buildUpon();
        ContentUris.appendId(builder, inst);
        ContentUris.appendId(builder, inst + 800L * 24 * 3600 * 1000);
        Cursor c = null;
        try {
            c = getContext().getContentResolver().query(
                builder.build(),
                new String[]{
                    CalendarContract.Instances.EVENT_ID,
                    CalendarContract.Instances.BEGIN
                },
                CalendarContract.Instances.EVENT_ID + "=?",
                new String[]{String.valueOf(eventId)},
                CalendarContract.Instances.BEGIN + " ASC");
            if (c != null) {
                while (c.moveToNext()) {
                    if (c.getLong(0) != eventId) continue;
                    long begin = c.getLong(1);
                    if (begin >= inst) begins.add(begin);
                }
            }
        } finally {
            if (c != null) c.close();
        }
        int n = 0;
        for (long begin : begins) {
            if (deleteThisInstance(eventId, begin)) n++;
        }
        Log.i(TAG, "cancelInstancesFrom eventId=" + eventId + " inst=" + inst + " canceled=" + n);
        return n;
    }

    private boolean updateThisInstance(PluginCall call, long eventId) {
        long inst = callInstanceMs(call);
        if (inst <= 0) return false;
        Cursor c = null;
        try {
            c = eventRow(eventId);
            if (c == null || !c.moveToFirst()) return false;
            String rrule = c.getString(1);
            if (rrule == null || rrule.isEmpty()) return false;
            boolean allDay = call.hasOption("allDay")
                ? Boolean.TRUE.equals(call.getBoolean("allDay"))
                : c.getInt(6) == 1;
            ContentValues v = new ContentValues();
            v.put(CalendarContract.Events.CALENDAR_ID, c.getLong(2));
            fillEventValues(call, v);
            v.remove(CalendarContract.Events.RRULE);
            if (!v.containsKey(CalendarContract.Events.TITLE)) v.put(CalendarContract.Events.TITLE, c.getString(7));
            if (!v.containsKey(CalendarContract.Events.DTSTART)) v.put(CalendarContract.Events.DTSTART, inst);
            if (!v.containsKey(CalendarContract.Events.DTEND)) v.put(CalendarContract.Events.DTEND, inst + rowDuration(c));
            v.put(CalendarContract.Events.ORIGINAL_ID, eventId);
            v.put(CalendarContract.Events.ORIGINAL_INSTANCE_TIME, inst);
            v.put(CalendarContract.Events.ORIGINAL_ALL_DAY, allDay ? 1 : 0);
            v.put(CalendarContract.Events.STATUS, CalendarContract.Events.STATUS_CONFIRMED);
            Uri uri = getContext().getContentResolver().insert(CalendarContract.Events.CONTENT_URI, v);
            long newId = uri != null ? ContentUris.parseId(uri) : -1;
            if (newId > 0) replaceRemindersAndAttendees(call, newId);
            return true;
        } finally {
            if (c != null) c.close();
        }
    }

    private boolean splitFuture(PluginCall call, long eventId, boolean deleteRest) {
        long inst = callInstanceMs(call);
        if (inst <= 0) return false;
        Cursor c = null;
        try {
            c = eventRow(eventId);
            if (c == null || !c.moveToFirst()) return false;
            String rrule = c.getString(1);
            if (rrule == null || rrule.isEmpty()) return false;
            long masterStart = c.getLong(3);
            if (inst <= masterStart + 60_000L) return false;
            boolean allDay = c.getInt(6) == 1;
            ContentValues untilV = new ContentValues();
            untilV.put(CalendarContract.Events.RRULE, withUntil(rrule, inst, allDay));
            getContext().getContentResolver().update(
                ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, eventId),
                untilV, null, null);
            if (deleteRest) return true;
            ContentValues v = new ContentValues();
            v.put(CalendarContract.Events.CALENDAR_ID, c.getLong(2));
            fillEventValues(call, v);
            if (!v.containsKey(CalendarContract.Events.TITLE)) v.put(CalendarContract.Events.TITLE, c.getString(7));
            if (!v.containsKey(CalendarContract.Events.DTSTART)) v.put(CalendarContract.Events.DTSTART, inst);
            if (!v.containsKey(CalendarContract.Events.DTEND)) v.put(CalendarContract.Events.DTEND, inst + rowDuration(c));
            String newRule = call.getString("rrule");
            if (newRule == null || newRule.isEmpty()) {
                newRule = rrule.replaceAll(";?UNTIL=[^;]+", "").replaceAll(";?COUNT=[^;]+", "");
                if (newRule.startsWith(";")) newRule = newRule.substring(1);
            }
            if (newRule != null && !newRule.isEmpty()) v.put(CalendarContract.Events.RRULE, newRule);
            Uri uri = getContext().getContentResolver().insert(CalendarContract.Events.CONTENT_URI, v);
            long newId = uri != null ? ContentUris.parseId(uri) : -1;
            if (newId > 0) replaceRemindersAndAttendees(call, newId);
            return true;
        } finally {
            if (c != null) c.close();
        }
    }

    @PluginMethod
    public void insertEvent(PluginCall call) {
        if (!checkPermission(call)) return;
        try {
            ContentValues v = new ContentValues();
            long calId = longArg(call, "calendarId", 0L);
            if (calId <= 0) {
                call.reject("insertEvent failed: Event values must include a calendar_id");
                return;
            }
            v.put(CalendarContract.Events.CALENDAR_ID, calId);
            v.put(CalendarContract.Events.TITLE, call.getString("title") == null ? "" : call.getString("title"));
            v.put(CalendarContract.Events.DESCRIPTION, call.getString("notes") == null ? "" : call.getString("notes"));
            v.put(CalendarContract.Events.EVENT_LOCATION, call.getString("location") == null ? "" : call.getString("location"));
            v.put(CalendarContract.Events.DTSTART, call.getLong("startMs"));
            v.put(CalendarContract.Events.DTEND, call.getLong("endMs"));
            boolean allDay = call.getBoolean("allDay", false);
            v.put(CalendarContract.Events.ALL_DAY, allDay ? 1 : 0);
            v.put(CalendarContract.Events.EVENT_TIMEZONE, TimeZone.getDefault().getID());
            if (call.hasOption("availability")) v.put(CalendarContract.Events.AVAILABILITY, call.getInt("availability"));
            if (call.hasOption("visibility")) v.put(CalendarContract.Events.ACCESS_LEVEL, call.getInt("visibility"));
            String rrule = call.getString("rrule");
            if (rrule != null && !rrule.isEmpty()) {
                v.put(CalendarContract.Events.RRULE, rrule);
            }
            JSArray insertReminders = call.getArray("reminders");
            v.put(CalendarContract.Events.HAS_ALARM, (insertReminders != null && insertReminders.length() > 0) ? 1 : 0);
            Uri uri = getContext().getContentResolver().insert(CalendarContract.Events.CONTENT_URI, v);
            long eventId = uri != null ? ContentUris.parseId(uri) : -1;
            if (eventId > 0) {
                JSArray reminders = call.getArray("reminders");
                if (reminders == null) {
                    Long reminder = call.getLong("reminderMinutes", 0L);
                    if (reminder != null && reminder > 0) {
                        reminders = new JSArray();
                        reminders.put(reminder);
                    }
                }
                writeReminders(eventId, reminders);
                writeAttendees(eventId, call.getString("attendees"));
            }
            JSObject ret = new JSObject();
            ret.put("id", String.valueOf(eventId));
            call.resolve(ret);
        } catch (Exception e) {
            Log.e(TAG, "insertEvent error", e);
            call.reject("insertEvent failed: " + e.getMessage());
        }
    }

    @PluginMethod
    public void updateEvent(PluginCall call) {
        if (!checkPermission(call)) return;
        try {
            String id = call.getString("id");
            long eventId = Long.parseLong(id);
            String scope = callScope(call);
            if ("this".equals(scope) && updateThisInstance(call, eventId)) {
                JSObject ret = new JSObject();
                ret.put("rows", 1);
                call.resolve(ret);
                return;
            }
            if ("future".equals(scope) && splitFuture(call, eventId, false)) {
                JSObject ret = new JSObject();
                ret.put("rows", 1);
                call.resolve(ret);
                return;
            }
            ContentValues v = new ContentValues();
            if (call.getString("title") != null) v.put(CalendarContract.Events.TITLE, call.getString("title"));
            if (call.getString("notes") != null) v.put(CalendarContract.Events.DESCRIPTION, call.getString("notes"));
            if (call.getString("location") != null) v.put(CalendarContract.Events.EVENT_LOCATION, call.getString("location"));
            if (call.getLong("startMs", Long.MIN_VALUE) != Long.MIN_VALUE) v.put(CalendarContract.Events.DTSTART, call.getLong("startMs"));
            if (call.getLong("endMs", Long.MIN_VALUE) != Long.MIN_VALUE) v.put(CalendarContract.Events.DTEND, call.getLong("endMs"));
            if (call.hasOption("allDay")) v.put(CalendarContract.Events.ALL_DAY, Boolean.TRUE.equals(call.getBoolean("allDay")) ? 1 : 0);
            if (call.hasOption("availability")) v.put(CalendarContract.Events.AVAILABILITY, call.getInt("availability"));
            if (call.hasOption("visibility")) v.put(CalendarContract.Events.ACCESS_LEVEL, call.getInt("visibility"));
            String rrule = call.getString("rrule");
            // Android rejects the literal "null" ("Invalid recurrence rule: null"); clear it properly.
            if (rrule != null) {
                if (rrule.isEmpty()) v.putNull(CalendarContract.Events.RRULE);
                else v.put(CalendarContract.Events.RRULE, rrule);
            }
            // A row may store DTEND (one-time) or DURATION (repeating, how Google syncs them).
            // Android rejects a row with both, so write whichever fits the final rule.
            if (v.containsKey(CalendarContract.Events.DTEND)) {
                String finalRule = rrule;
                if (finalRule == null) {
                    Cursor rc = null;
                    try {
                        rc = eventRow(eventId);
                        if (rc != null && rc.moveToFirst()) finalRule = rc.getString(1);
                    } finally {
                        if (rc != null) rc.close();
                    }
                }
                if (finalRule != null && !finalRule.isEmpty() && v.containsKey(CalendarContract.Events.DTSTART)) {
                    long secs = Math.max(0L, (v.getAsLong(CalendarContract.Events.DTEND) - v.getAsLong(CalendarContract.Events.DTSTART)) / 1000L);
                    v.put(CalendarContract.Events.DURATION, "P" + secs + "S");
                    v.putNull(CalendarContract.Events.DTEND);
                } else {
                    v.putNull(CalendarContract.Events.DURATION);
                }
            }
            int rows = getContext().getContentResolver().update(
                ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, eventId), v, null, null);
            // 0 rows means the provider refused the write (read-only or shared calendar). Say so:
            // answering {rows:0} made the app toast "Saved" over an edit that never happened.
            if (rows == 0) {
                call.reject("read-only calendar: the event was not updated");
                return;
            }
            // reminders: replace all if provided
            // Delete by EVENT_ID (foreign key), not Reminders._ID — those are
            // different ID spaces. withAppendedId(Reminders, eventId) would
            // delete an unrelated reminder row and leave this event's old ones.
            if (call.hasOption("reminders") || call.hasOption("reminderMinutes")) {
                getContext().getContentResolver().delete(
                    CalendarContract.Reminders.CONTENT_URI,
                    CalendarContract.Reminders.EVENT_ID + " = ?",
                    new String[]{String.valueOf(eventId)});
                JSArray reminders = call.getArray("reminders");
                if (reminders == null) {
                    Long reminder = call.getLong("reminderMinutes", 0L);
                    if (reminder != null && reminder > 0) {
                        reminders = new JSArray();
                        reminders.put(reminder);
                    }
                }
                writeReminders(eventId, reminders);
            }
            // attendees: replace all if provided (same EVENT_ID selection)
            if (call.getObject("attendees") != null) {
                getContext().getContentResolver().delete(
                    CalendarContract.Attendees.CONTENT_URI,
                    CalendarContract.Attendees.EVENT_ID + " = ?",
                    new String[]{String.valueOf(eventId)});
                writeAttendees(eventId, call.getString("attendees"));
            }
            JSObject ret = new JSObject();
            ret.put("rows", rows);
            call.resolve(ret);
        } catch (Exception e) {
            Log.e(TAG, "updateEvent error", e);
            call.reject("updateEvent failed: " + e.getMessage());
        }
    }

    @PluginMethod
    public void deleteEvent(PluginCall call) {
        if (!checkPermission(call)) return;
        try {
            String id = call.getString("id");
            long eventId = Long.parseLong(id);
            String scope = callScope(call);
            if ("this".equals(scope) && deleteThisInstance(eventId, callInstanceMs(call))) {
                JSObject ret = new JSObject();
                ret.put("rows", 1);
                call.resolve(ret);
                return;
            }
            if ("future".equals(scope)) {
                long inst = callInstanceMs(call);
                boolean split = splitFuture(call, eventId, true);
                int canceled = cancelInstancesFrom(eventId, inst);
                if (split || canceled > 0) {
                    JSObject ret = new JSObject();
                    ret.put("rows", Math.max(1, canceled));
                    call.resolve(ret);
                    return;
                }
                // This-and-future on the first occurrence is "all". Any later
                // occurrence that failed to split must not wipe the series.
                boolean seriesStart = inst <= 0;
                Cursor c = null;
                try {
                    c = eventRow(eventId);
                    if (c != null && c.moveToFirst()) {
                        seriesStart = inst <= c.getLong(3) + 60_000L;
                    }
                } finally {
                    if (c != null) c.close();
                }
                if (!seriesStart) {
                    call.reject("Couldn't change this and future events");
                    return;
                }
            }
            int rows = getContext().getContentResolver().delete(
                ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, eventId), null, null);
            JSObject ret = new JSObject();
            ret.put("rows", rows);
            call.resolve(ret);
        } catch (Exception e) {
            Log.e(TAG, "deleteEvent error", e);
            call.reject("deleteEvent failed: " + e.getMessage());
        }
    }


    @PluginMethod
    public void addGoogleAccount(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_ADD_ACCOUNT);
            intent.putExtra(Settings.EXTRA_ACCOUNT_TYPES, new String[]{"com.google"});
            startActivityForResult(call, intent, "onAddAccount");
        } catch (Exception e) {
            try {
                startActivityForResult(call, new Intent(Settings.ACTION_SYNC_SETTINGS), "onAddAccount");
            } catch (Exception e2) {
                Log.e(TAG, "addGoogleAccount error", e2);
                call.reject("Couldn't open Google accounts");
            }
        }
    }

    @ActivityCallback
    private void onAddAccount(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    /** Create a calendar on this phone, or on a Google account already on the device. */
    @PluginMethod
    public void createCalendar(PluginCall call) {
        if (!checkPermission(call)) return;
        try {
            String name = call.getString("name", "").trim();
            if (name.isEmpty()) { call.reject("Calendar name required"); return; }
            String accountType = call.getString("accountType", CalendarContract.ACCOUNT_TYPE_LOCAL);
            String accountName = call.getString("account", accountType);
            boolean google = "com.google".equals(accountType);
            if (google && (accountName == null || accountName.trim().isEmpty())) {
                call.reject("Pick a Google account");
                return;
            }
            ContentValues v = new ContentValues();
            v.put(CalendarContract.Calendars.NAME, name);
            v.put(CalendarContract.Calendars.CALENDAR_DISPLAY_NAME, name);
            v.put(CalendarContract.Calendars.CALENDAR_COLOR, call.getInt("color", 0xFF2E97));
            v.put(CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL, CalendarContract.Calendars.CAL_ACCESS_OWNER);
            v.put(CalendarContract.Calendars.VISIBLE, 1);
            Uri uri;
            if (google) {
                v.put(CalendarContract.Calendars.ACCOUNT_NAME, accountName);
                v.put(CalendarContract.Calendars.ACCOUNT_TYPE, "com.google");
                v.put(CalendarContract.Calendars.OWNER_ACCOUNT, accountName);
                v.put(CalendarContract.Calendars.SYNC_EVENTS, 1);
                v.put(CalendarContract.Calendars.CALENDAR_TIME_ZONE, TimeZone.getDefault().getID());
                uri = CalendarContract.Calendars.CONTENT_URI.buildUpon()
                    .appendQueryParameter(CalendarContract.CALLER_IS_SYNCADAPTER, "true")
                    .appendQueryParameter(CalendarContract.Calendars.ACCOUNT_NAME, accountName)
                    .appendQueryParameter(CalendarContract.Calendars.ACCOUNT_TYPE, "com.google")
                    .build();
            } else {
                v.put(CalendarContract.Calendars.ACCOUNT_NAME, CalendarContract.ACCOUNT_TYPE_LOCAL);
                v.put(CalendarContract.Calendars.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL);
                v.put(CalendarContract.Calendars.OWNER_ACCOUNT, CalendarContract.ACCOUNT_TYPE_LOCAL);
                v.put(CalendarContract.Calendars.SYNC_EVENTS, 0);
                uri = CalendarContract.Calendars.CONTENT_URI;
            }
            Uri inserted = getContext().getContentResolver().insert(uri, v);
            JSObject ret = new JSObject();
            ret.put("id", inserted != null ? String.valueOf(ContentUris.parseId(inserted)) : "");
            call.resolve(ret);
        } catch (Exception e) {
            Log.e(TAG, "createCalendar error", e);
            call.reject("createCalendar failed: " + e.getMessage());
        }
    }

    private boolean checkPermission(PluginCall call) {
        if (getPermissionState("calendar") == PermissionState.GRANTED) return true;
        call.reject("Calendar permission not granted");
        return false;
    }
}
