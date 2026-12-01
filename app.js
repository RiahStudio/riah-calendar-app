/* Plain Calendar — an ad-free, offline clone of Business Calendar 2's core.
   Browser: all data in localStorage. Android APK: events read/write the
   device CalendarProvider (your Google accounts sync in via the OS). */
"use strict";

const STORE_KEY = "plaincal.v1";

const DEFAULT_CATS = [
  { id: "c1", name: "Personal", color: "#1a73e8" },
  { id: "c2", name: "Work",     color: "#188038" },
  { id: "c3", name: "Family",   color: "#e8710a" },
  { id: "c4", name: "Health",   color: "#d93025" },
  { id: "c5", name: "Social",   color: "#9334e6" },
  { id: "c6", name: "Travel",   color: "#129eaf" },
  { id: "c7", name: "Finance",  color: "#b06000" },
  { id: "c8", name: "Other",    color: "#5f6368" },
];

function uid() { return "e" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

/* ---------- native bridge (Capacitor Android) ---------- */
const isNative = () => !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
const bridge = () => (isNative() && window.Capacitor.Plugins && window.Capacitor.Plugins.CalendarBridge) || null;

const BYDAY_ONE = { SU: "sunday", MO: "monday", TU: "tuesday", WE: "wednesday", TH: "thursday", FR: "friday", SA: "saturday" };

function asReminder(x) {
  if (x && typeof x === "object" && x.minutes != null) {
    const minutes = Number(x.minutes);
    return {
      minutes: Number.isFinite(minutes) ? minutes : -1,
      method: x.method === "email" ? "email" : "alert",
      custom: !!x.custom,
    };
  }
  const n = Number(x);
  if (!Number.isFinite(n) || n <= 0) return { minutes: -1, method: "alert" };
  return { minutes: n, method: "alert" };
}

function parseRepeatInterval(rrule) {
  const m = String(rrule || "").match(/INTERVAL=(\d+)/);
  return m ? Math.max(1, Number(m[1])) : 1;
}
function parseRepeatUnit(rrule) {
  const freq = (String(rrule || "").match(/FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)/) || [])[1];
  return { DAILY: "days", WEEKLY: "weeks", MONTHLY: "months", YEARLY: "years" }[freq] || "weeks";
}
function untilFromRrule(rrule) {
  const m = String(rrule || "").match(/UNTIL=(\d{8})/);
  if (!m) return "";
  const s = m[1];
  return s.slice(0, 4) + "-" + s.slice(4, 6) + "-" + s.slice(6, 8);
}
function untilToRrule(key, allDay) {
  if (!key) return "";
  const d = String(key).replace(/-/g, "");
  return allDay ? d : (d + "T000000Z");
}
function countFromRrule(rrule) {
  const m = String(rrule || "").match(/COUNT=(\d+)/);
  return m ? Math.max(1, Math.min(999, Number(m[1]))) : 0;
}
function parseRepeat(rrule) {
  if (!rrule) return "none";
  const freq = (String(rrule).match(/FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)/) || [])[1];
  if (!freq) return "none";
  if (parseRepeatInterval(rrule) > 1) return "custom";
  const by = (String(rrule).match(/BYDAY=([^;]+)/) || [])[1];
  if (freq === "WEEKLY" && by) {
    const days = by.split(",").map(s => s.trim()).filter(Boolean);
    const key = days.slice().sort().join(",");
    if (key === "FR,MO,TH,TU,WE") return "weekdays";
    if (days.length === 1 && BYDAY_ONE[days[0]]) return BYDAY_ONE[days[0]];
  }
  return freq.toLowerCase();
}

function rruleFromRepeat(rep, every, unit, untilKey, allDay, count) {
  let rule = {
    none: "",
    daily: "FREQ=DAILY",
    weekdays: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
    sunday: "FREQ=WEEKLY;BYDAY=SU",
    monday: "FREQ=WEEKLY;BYDAY=MO",
    tuesday: "FREQ=WEEKLY;BYDAY=TU",
    wednesday: "FREQ=WEEKLY;BYDAY=WE",
    thursday: "FREQ=WEEKLY;BYDAY=TH",
    friday: "FREQ=WEEKLY;BYDAY=FR",
    saturday: "FREQ=WEEKLY;BYDAY=SA",
    weekly: "FREQ=WEEKLY",
    monthly: "FREQ=MONTHLY",
    yearly: "FREQ=YEARLY",
  }[rep] || "";
  if (rep === "custom") {
    const n = Math.max(1, Math.min(99, Number(every) || 1));
    const freq = { days: "DAILY", weeks: "WEEKLY", months: "MONTHLY", years: "YEARLY" }[unit] || "WEEKLY";
    rule = n > 1 ? ("FREQ=" + freq + ";INTERVAL=" + n) : ("FREQ=" + freq);
  }
  if (rule && untilKey) rule += ";UNTIL=" + untilToRrule(untilKey, allDay);
  else if (rule && count) rule += ";COUNT=" + Math.max(1, Math.min(999, Number(count) || 1));
  return rule;
}

function pickDefaultCalendar() {
  const writable = (state.calendars || []).filter(c => c.canWrite !== false);
  const synced = writable.filter(c => c.account && String(c.account).toUpperCase() !== "LOCAL");
  const pool = synced.length ? synced : (writable.length ? writable : (state.calendars || []));
  if (!pool.length) return null;
  const primary = pool.find(c => c.isPrimary);
  if (primary) return primary;
  const named = pool.find(c => {
    const name = String(c.name || "").trim().toLowerCase();
    const acct = String(c.account || "").trim().toLowerCase();
    if (!name || !acct) return false;
    if (name === acct) return true;
    return name === acct.split("@")[0];
  });
  return named || pool[0];
}

function nativeToLocal(nev) {
  // CalendarProvider stores all-day events as UTC midnight; shift to local midnight of the same day.
  const sd = new Date(nev.allDay ? nev.startMs + new Date(nev.startMs).getTimezoneOffset() * 60000 : nev.startMs);
  const ed = new Date(nev.allDay ? nev.endMs + new Date(nev.endMs).getTimezoneOffset() * 60000 : nev.endMs);
  return {
    id: "n" + nev.id,
    calendarId: nev.calendarId,
    title: nev.title || "",
    notes: nev.notes || "",
    location: nev.location || "",
    date: fmtDayKey(sd),
    start: sd.getHours() * 60 + sd.getMinutes(),
    end: ed.getHours() * 60 + ed.getMinutes(),
    endDate: fmtDayKey(ed),
    allDay: !!nev.allDay,
    repeat: parseRepeat(nev.rrule),
    repeatEvery: parseRepeat(nev.rrule) === "custom" ? parseRepeatInterval(nev.rrule) : undefined,
    repeatUnit: parseRepeat(nev.rrule) === "custom" ? parseRepeatUnit(nev.rrule) : undefined,
    until: untilFromRrule(nev.rrule) || undefined,
    count: countFromRrule(nev.rrule) || undefined,
    reminders: (nev.reminders && nev.reminders.length) ? nev.reminders.map(asReminder) : [],
    availability: nev.availability != null ? nev.availability : 0,
    privacy: nev.visibility != null ? nev.visibility : 0,
    attendees: nev.attendees || "",
    color: null, // filled from calendar below
    native: true,
    _beginMs: nev.startMs,
  };
}
function wallMs(key, min, allDay) {
  const [y, m, d] = String(key || "").split("-").map(Number);
  if (!y || !m || !d) return 0;
  if (allDay) return Date.UTC(y, m - 1, d, 0, 0);
  const h = Math.floor((min || 0) / 60), mi = (min || 0) % 60;
  return new Date(y, m - 1, d, h, mi).getTime();
}
function localToNative(ev) {
  const mk = (key, min) => wallMs(key, min, ev.allDay);
  const rrule = rruleFromRepeat(ev.repeat || "none", ev.repeatEvery, ev.repeatUnit, ev.until, ev.allDay, ev.count);
  return {
    id: ev.native ? ev.id.slice(1) : null,
    calendarId: Number(ev.calendarId),
    title: ev.title,
    notes: ev.notes || "",
    location: ev.location || "",
    startMs: mk(ev.date, ev.start),
    endMs: mk(ev.endDate || ev.date, ev.end),
    allDay: !!ev.allDay,
    rrule,
    reminders: (ev.reminders && ev.reminders.length)
      ? ev.reminders.map(asReminder).filter(r => r.minutes >= 0)
      : (ev.reminder != null ? [asReminder(ev.reminder)].filter(r => r.minutes >= 0) : []),
    availability: ev.availability != null ? ev.availability : 0,
    visibility: ev.privacy != null ? ev.privacy : 0,
    attendees: ev.attendees || "",
  };
}
function localCatFor(nev) {
  // map native calendars onto the closest app category color by similarity
  return "c1";
}

/* ---------- state ---------- */
let state = {
  cats: JSON.parse(JSON.stringify(DEFAULT_CATS)),
  events: [],
  tasks: [],
  calendars: [],
  settings: { weekStart: 1, weekNums: false, time24: false, clockVer: 2, remVer: 1, compact: false, startView: "month", showWeekend: true, defDur: 60, defRem: 60, defStart: 1080, dark: true, showDone: true, showAds: true },
};
let cursor = new Date();           // current focused date
let view = "month";                // month | week | day | agenda | year | tasks | search
const BMC_URL = "https://www.buymeacoffee.com/riahstudio"; // support link; "_system" opens the real browser on Android
let selectedDate = new Date();     // date used for "new event" placement
let editingEventId = null;
let editingTaskId = null;
let editingInstKey = "";
let editingSeriesDate = "";
let editingInstMs = 0;
let editingWasRepeat = false;
let scopeWait = null;

function save() {
  const toStore = { ...state };
  if (isNative() && bridge()) {
    // Events live in the device calendars on Android — EXCEPT the ones a failed write left behind.
    // Dropping those was losing real events: the calendar refused the write and the only copy went
    // with it on the next reload.
    toStore.events = (state.events || []).filter(ev => ev && ev.localOnly);
  }
  localStorage.setItem(STORE_KEY, JSON.stringify(toStore));
}

function load() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return;
    const d = JSON.parse(raw);
    state.cats = d.cats && d.cats.length ? d.cats : DEFAULT_CATS;
    state.events = d.events || [];
    state.events.forEach(ev => {
      // legacy migration: single reminder → reminders array
      if (!ev.reminders) ev.reminders = ev.reminder ? [ev.reminder] : [];
      if (ev.availability == null) ev.availability = 0;
      if (ev.privacy == null) ev.privacy = 0;
    });
    state.tasks = d.tasks || [];
    state.settings = Object.assign({ weekStart: 1, weekNums: false, time24: false, compact: false, startView: "month", showWeekend: true, defDur: 60, defRem: 60, defStart: 1080, dark: true, showDone: true, showAds: true }, d.settings || {});
    // Captain, 2026-11-10: 12-hour clock by default. Older saves carry time24: true from the old default, so flip them once.
    if (!(state.settings.clockVer >= 2)) { state.settings.time24 = false; state.settings.clockVer = 2; }
    // Captain 2026-11-13: new events get a 1-hour reminder. Flip old saves once; the Settings choice wins after that.
    if (!(state.settings.remVer >= 1)) { state.settings.defRem = 60; state.settings.remVer = 1; }
  } catch (e) { console.warn("load failed", e); }
}

/* Load events from the device calendars (native only). */
async function nativeLoadEvents() {
  const b = bridge();
  if (!b) return false;
  try {
    const perm = await b.requestPermission();
    if (!perm.value) return false;
    const calRes = await b.listCalendars();
    state.calendars = calRes.calendars || [];
    adoptDeviceCalendarsIfNeeded(state.calendars);
    const now = Date.now();
    const evRes = await b.queryEvents({ startMs: now - 400 * 24 * 3600 * 1000, endMs: now + 400 * 24 * 3600 * 1000 });
    const calColor = {};
    for (const c of state.calendars) calColor[c.id] = cssHex(c.color);
    const deviceEvents = (evRes.events || []).map(nativeToLocal).map(ev => {
      ev.color = calColor[ev.calendarId] || "#1a73e8";
      return ev;
    });
    // Events whose device write failed earlier stay visible until they are retried or deleted.
    const held = (state.events || []).filter(ev => ev && ev.localOnly);
    state.events = deviceEvents.concat(held.filter(h => !deviceEvents.some(d => d.title === h.title && d.date === h.date)));
    return true;
  } catch (e) {
    console.warn("nativeLoadEvents failed", e);
    return false;
  }
}

function fillCalAccountSelect() {
  const sel = document.getElementById("calAddAccount");
  if (!sel) return;
  const seen = new Set();
  const opts = [{ value: "local", label: "This phone only" }];
  for (const c of (state.calendars || [])) {
    if (c.canWrite === false) continue;
    const type = String(c.accountType || "");
    const acct = String(c.account || "");
    if (!acct || !type || type === "LOCAL" || acct.toUpperCase() === "LOCAL") continue;
    const key = type + ":" + acct;
    if (seen.has(key)) continue;
    seen.add(key);
    opts.push({ value: key, label: type === "com.google" ? ("Google · " + acct) : acct });
  }
  const keep = sel.value;
  sel.innerHTML = opts.map(o => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`).join("");
  if (keep && opts.some(o => o.value === keep)) sel.value = keep;
}

function googleCalKeys() {
  return (state.calendars || [])
    .filter(c => String(c.accountType || "") === "com.google")
    .map(c => String(c.account || "") + "\0" + String(c.id || ""))
    .sort()
    .join("|");
}

function readNewCalAccount() {
  const raw = (document.getElementById("calAddAccount") && document.getElementById("calAddAccount").value) || "local";
  if (!raw || raw === "local") return {};
  const i = raw.indexOf(":");
  if (i < 0) return {};
  return { accountType: raw.slice(0, i), account: raw.slice(i + 1) };
}

let calResumeAt = 0;
window.__calResume = function () {
  const now = Date.now();
  if (now - calResumeAt < 800) return;
  calResumeAt = now;
  nativeLoadEvents().then(function () {
    const pick = pickDefaultCalendar();
    if (pick) state.defaultCalendarId = pick.id;
    renderCalChips();
    rerender();
  });
};

/* ---------- helpers ---------- */
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DOW_LONG = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];
const MONTHS_SHORT = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const HOUR_PX = 60;

function startOfDay(d) { const x = new Date(d); x.setHours(0,0,0,0); return x; }
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function daysBetween(a, b) {
  return Math.round((startOfDay(b) - startOfDay(a)) / 86400000);
}
function addMonths(d, n) { const x = new Date(d); x.setDate(1); x.setMonth(x.getMonth() + n); return x; }
function addMonthKeepDay(d, n) {
  const day = d.getDate();
  const x = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const last = new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate();
  x.setDate(Math.min(day, last));
  return x;
}
function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}
function monthShowsTodayOnLastRow(year, month, today, weekStart) {
  const ws = weekStart == null ? Number(state.settings.weekStart) : Number(weekStart);
  const first = new Date(year, month, 1);
  const lead = (first.getDay() - ws + 7) % 7;
  const days = new Date(year, month + 1, 0).getDate();
  const rows = Math.ceil((lead + days) / 7);
  const lastStart = startOfDay(addDays(first, -lead + (rows - 1) * 7));
  const lastEnd = addDays(lastStart, 6);
  const t = startOfDay(today);
  return t >= lastStart && t <= lastEnd;
}
function monthViewCursor(d, weekStart) {
  const src = startOfDay(d);
  if (monthShowsTodayOnLastRow(src.getFullYear(), src.getMonth(), src, weekStart)) {
    return new Date(src.getFullYear(), src.getMonth() + 1, 1);
  }
  return src;
}
function stepMonth(dir) {
  let next = addMonths(cursor, dir);
  const today = new Date();
  const ws = state.settings.weekStart;
  for (let i = 0; i < 14 && monthShowsTodayOnLastRow(next.getFullYear(), next.getMonth(), today, ws); i++) {
    next = addMonths(next, dir);
  }
  return next;
}
function landOnDate(d) {
  selectedDate = startOfDay(d);
  cursor = (view === "month" && sameDay(selectedDate, new Date()))
    ? monthViewCursor(selectedDate)
    : new Date(selectedDate);
}
function goToToday() { landOnDate(new Date()); }
function fmtDayKey(d) {
  const p = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}
function parseDayKey(key) {
  if (key instanceof Date) return startOfDay(key);
  const [y, m, dd] = String(key || "").split("-").map(Number);
  return new Date(y, m - 1, dd);
}
function fmtTime(hm, opts) {
  const time24 = (opts && opts.time24 !== undefined) ? opts.time24 : state.settings.time24;
  if (hm === null || hm === undefined) return "";
  let h = Math.floor(hm / 60), m = hm % 60;
  const mm = String(m).padStart(2, "0");
  if (time24) return h + ":" + mm;
  const ap = h >= 12 ? "PM" : "AM";
  let hh = h % 12; if (hh === 0) hh = 12;
  return hh + ":" + mm + " " + ap;
}
function parseTimeToMin(str) {
  const [h, m] = str.split(":").map(Number);
  return h * 60 + (m || 0);
}
/* BC2-style compact clock: "9:30a" / "12p" (12h) or "09:30" (24h) */
function fmtTimeCompact(hm) {
  if (hm === null || hm === undefined) return "";
  let h = Math.floor(hm / 60), m = hm % 60;
  if (state.settings.time24) return h + ":" + String(m).padStart(2, "0");
  const ap = h >= 12 ? "p" : "a";
  let hh = h % 12; if (hh === 0) hh = 12;
  return hh + (m ? ":" + String(m).padStart(2, "0") : "") + ap;
}
/* apply theme + compact classes from settings */
function toggleTheme() {
  state.settings.dark = !state.settings.dark;
  const el = document.getElementById("setDark");
  if (el) el.classList.toggle("on", state.settings.dark);
  applyTheme();
  save();
}

function applyTheme() {
  document.documentElement.dataset.theme = state.settings.dark ? "dark" : "light";
  document.documentElement.dataset.look = state.settings.look === "boring" ? "boring" : "riah";
  document.body.classList.toggle("compact", !!state.settings.compact);
}
function minToTimeStr(hm) {
  const h = Math.floor(hm / 60), m = hm % 60;
  return String(h).padStart(2, "0") + ":" + String(m).padStart(2, "0");
}
function catById(id) { return state.cats.find(c => c.id === id) || state.cats[state.cats.length - 1]; }
function catColor(id) { return catById(id).color; }
function cssHex(color) {
  if (color == null || color === "") return "#00897b";
  if (typeof color === "number" && Number.isFinite(color)) {
    const rgb = (color >>> 0) & 0xffffff;
    return "#" + rgb.toString(16).padStart(6, "0");
  }
  let s = String(color).trim();
  if (s.charAt(0) === "#") s = s.slice(1);
  if (s.charAt(0) === "-" && /^-?[0-9a-fA-F]+$/.test(s)) {
    const n = parseInt(s, 16);
    if (Number.isFinite(n)) return cssHex(n);
  }
  if (s.length === 8 && /^[0-9a-fA-F]+$/.test(s)) s = s.slice(2);
  if (s.length === 3 && /^[0-9a-fA-F]+$/.test(s)) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  if (s.length === 6 && /^[0-9a-fA-F]+$/.test(s)) return "#" + s.toLowerCase();
  return "#00897b";
}
function evColor(ev) { return cssHex(ev.color || catColor(ev.category)); }
function parseHex(hex) {
  const h = cssHex(hex).slice(1);
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0, l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  return [h, s, l];
}
function hslToRgb(h, s, l) {
  const f = (n) => {
    const k = (n + h * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    return Math.round(255 * (l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1)));
  };
  return [f(0), f(8), f(4)];
}
function linePaint(ev) {
  const rgb = parseHex(evColor(ev));
  let [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  if (state.settings && state.settings.dark) {
    s = Math.max(s, 0.58);
    l = Math.min(0.64, Math.max(l, 0.54));
  } else {
    s = Math.max(s, 0.5);
    if (l > 0.78) l = 0.52;
    if (l < 0.28) l = 0.42;
  }
  const out = hslToRgb(h, s, l);
  return "#" + out.map(x => x.toString(16).padStart(2, "0")).join("");
}

/* How many extra days after the start this event occupies. Google/Android
   all-day DTEND is exclusive; in-app all-day end dates are inclusive. */
function eventSpanLen(ev) {
  const start = parseDayKey(ev.date);
  let last = ev.endDate ? parseDayKey(ev.endDate) : start;
  if (last < start) last = start;
  if (ev.allDay) {
    if (ev.native && last > start) last = addDays(last, -1);
  } else if (ev.endDate && ev.endDate !== ev.date) {
    const endMin = ev.end == null ? 0 : ev.end;
    if (endMin === 0 && last > start) last = addDays(last, -1);
  }
  if (last < start) last = start;
  return daysBetween(start, last);
}

function repeatOccursOn(d, rep, base) {
  if (startOfDay(d) < startOfDay(base)) return false;
  const day = d.getDay();
  if (rep === "weekdays") return day >= 1 && day <= 5;
  if (rep === "sunday") return day === 0;
  if (rep === "monday") return day === 1;
  if (rep === "tuesday") return day === 2;
  if (rep === "wednesday") return day === 3;
  if (rep === "thursday") return day === 4;
  if (rep === "friday") return day === 5;
  if (rep === "saturday") return day === 6;
  return false;
}

/* expand recurring events into concrete instances for a date range [from, to] inclusive.
   Multi-day events that *start* before the range still count if they overlap it. */
function expandEvents(from, to) {
  const out = [];
  const f = startOfDay(from), t = startOfDay(to);
  for (const ev of state.events) {
    const calKey = ev.calendarId || ev.category;
    if (!isCalActive(calKey)) continue; // opt-in native calendars / browser category toggles
    const base = parseDayKey(ev.date);
    const len = eventSpanLen(ev);
    const rep = ev.repeat || "none";
    const until = ev.until ? startOfDay(parseDayKey(ev.until)) : null;
    const countLimit = Math.max(0, Math.min(999, Number(ev.count) || 0));
    const ex = new Set(ev.exdates || []);
    let occN = 0;
    const add = (d) => {
      const occStart = startOfDay(d);
      if (until && occStart > until) return "stop";
      if (rep !== "none") {
        occN++;
        if (countLimit && occN > countLimit) return "stop";
      }
      if (ex.has(fmtDayKey(occStart))) return;
      const occLast = addDays(occStart, len);
      if (occLast < f || occStart > t) return;
      const inst = Object.assign({}, ev, { _instDate: occStart, _instLast: occLast, _seriesId: ev.id });
      out.push(inst);
    };
    if (rep === "none") {
      add(base);
    } else if (rep === "custom") {
      const every = Math.max(1, Number(ev.repeatEvery) || 1);
      const unit = ev.repeatUnit || "days";
      let d = new Date(base);
      let guard = 0;
      while (d <= t && guard < 4000) {
        if (add(new Date(d)) === "stop") break;
        if (unit === "days") d = addDays(d, every);
        else if (unit === "weeks") d = addDays(d, 7 * every);
        else if (unit === "months") d = addMonthKeepDay(d, every);
        else d = new Date(d.getFullYear() + every, d.getMonth(), d.getDate());
        guard++;
      }
    } else if (rep === "daily" || rep === "weekly" || rep === "monthly" || rep === "yearly") {
      let d = new Date(base);
      let guard = 0;
      while (d <= t && guard < 4000) {
        if (add(new Date(d)) === "stop") break;
        if (rep === "daily") d = addDays(d, 1);
        else if (rep === "weekly") d = addDays(d, 7);
        else if (rep === "monthly") d = addMonthKeepDay(d, 1);
        else if (rep === "yearly") d = new Date(d.getFullYear() + 1, d.getMonth(), d.getDate());
        guard++;
      }
    } else {
      let d = new Date(base);
      let guard = 0;
      while (d <= t && guard < 4000) {
        if (repeatOccursOn(d, rep, base) && add(new Date(d)) === "stop") break;
        d = addDays(d, 1);
        guard++;
      }
    }
  }
  out.sort((a, b) => (a._instDate - b._instDate) || ((a.start || 0) - (b.start || 0)));
  return out;
}
function eventsOnDay(d) {
  return expandEvents(d, d);
}
const listedHits = { agenda: [], search: [], popup: [], day: [] };
let listedOpenAt = 0;
function wrapInstance(raw, instKey) {
  const d = startOfDay(instKey ? parseDayKey(instKey) : parseDayKey(raw.date));
  return Object.assign({}, raw, { _instDate: d, _instLast: addDays(d, eventSpanLen(raw)), _seriesId: raw.id });
}
function findInstance(id, instKey, beginMs) {
  const sid = String(id || "");
  if (!sid) return null;
  const begin = Number(beginMs);
  if (Number.isFinite(begin) && begin > 0) {
    const raw = state.events.find(e => String(e.id) === sid && Number(e._beginMs) === begin);
    if (raw) return wrapInstance(raw, instKey);
  }
  if (instKey) {
    const byDate = state.events.find(e => String(e.id) === sid && e.date === instKey);
    if (byDate) return wrapInstance(byDate, instKey);
  }
  const day = instKey ? parseDayKey(instKey) : startOfDay(new Date());
  const pool = expandEvents(addDays(day, -1), addDays(day, 1));
  const hit = pool.find(x => String(x._seriesId || x.id) === sid && (!instKey || fmtDayKey(x._instDate) === instKey))
    || pool.find(x => String(x._seriesId || x.id) === sid);
  if (hit) return hit;
  const any = state.events.find(e => String(e.id) === sid);
  return any ? wrapInstance(any, instKey) : null;
}
function instanceFromEl(el) {
  return el ? findInstance(el.dataset.id, el.dataset.inst, el.dataset.begin) : null;
}
function openDayFromPopup() {
  if (!dayPopDate) return;
  const d = new Date(dayPopDate);
  hideDayPopup();
  // Captain, 2026-11-22: a tap in the dropdown opens the day list screen (each event with its
  // colour slice), the day view he liked. Captain, 2026-11-24: the hour-by-hour grid is gone for good;
  // the Day view tab and header taps land on the same list.
  openDaySheet(d);
}

function openListedEvent(item, kind) {
  if (!item) return;
  const now = Date.now();
  if (now - listedOpenAt < 400) return;
  const i = Number(item.dataset.hit);
  const inst = (Number.isFinite(i) && listedHits[kind] && listedHits[kind][i]) || instanceFromEl(item);
  if (!inst) return;
  listedOpenAt = now;
  if (kind === "search") document.getElementById("searchInput").blur();
  if (kind === "popup") hideDayPopup();
  openEventDetails(inst);
}

function openWeekDayList(el) {
  const inst = instanceFromEl(el);
  const col = el.closest("[data-key]");
  const key = (col && col.dataset.key) || el.dataset.inst;
  const d = key ? parseDayKey(key) : (inst && inst._instDate ? new Date(inst._instDate) : null);
  if (!d) { if (inst) openEventDetails(inst); return; }
  // same day screen as the month grid, so the two views open the same thing
  openDaySheet(d);
}

function lineGeom(ev, win0, winLen) {
  // Vertical time-of-day in the month cell (Business Calendar): Y = start, height = duration.
  if (ev.allDay) return { left: 2, width: 96, top: 0, height: 10 };
  const g = dockVSpan(ev, win0, winLen, 100);
  return { left: 2, width: 96, top: g.top, height: Math.max(10, g.height) };
}

function packTimedLanes(evs) {
  const items = evs.slice().sort((a, b) => (a.start || 0) - (b.start || 0));
  const ends = [];
  const out = [];
  // Captain, 2026-11-30: one overlap shrank every bar in that day's square. Each item now
  // also carries cols = lanes used by its own overlap group, so lone events keep full width.
  let group = [], groupEnd = -1;
  const closeGroup = () => { const c = group.reduce((m, it) => Math.max(m, it.lane + 1), 1); group.forEach(it => { it.cols = c; }); group = []; };
  for (const ev of items) {
    const s = ev.start == null ? 0 : ev.start;
    const e = ev.end == null ? s + 60 : ev.end;
    if (group.length && s >= groupEnd) closeGroup();
    let li = ends.findIndex(end => s >= end);
    if (li === -1) { li = ends.length; ends.push(e); }
    else ends[li] = e;
    const it = { ev, lane: li };
    out.push(it); group.push(it);
    groupEnd = Math.max(groupEnd, e);
  }
  closeGroup();
  return out;
}

function isDockAllDay(ev) {
  if (ev.allDay) return true;
  const s = ev.start == null ? 0 : ev.start;
  const e = ev.end == null ? s + 60 : ev.end;
  const spans = !!(ev.endDate && ev.endDate !== ev.date);
  if (spans && s === 0 && (e === 0 || e >= 12 * 60)) return true;
  if (!spans && e > s && (e - s) >= 12 * 60) return true;
  return false;
}
function isMonthSpan(ev) {
  if (ev.allDay) return true;
  if (!(ev.endDate && ev.endDate !== ev.date)) return false;
  return isDockAllDay(ev);
}

function dockVSpan(ev, win0, winLen, plotH) {
  const s = ev.start == null ? 0 : ev.start;
  const e = ev.end == null ? s + 60 : ev.end;
  let end = e;
  if (end <= s) end = s + 60;
  const a = Math.max(0, s - win0);
  const b = Math.min(winLen, Math.max(a + 30, end - win0));
  const top = (a / winLen) * plotH;
  let height = Math.max(5, ((b - a) / winLen) * plotH);
  if (top + height > plotH) height = Math.max(5, plotH - top);
  return { top, height };
}

function renderMonthDock() {
  const dock = document.getElementById("monthDock");
  if (!dock) return;
  const d = selectedDate || new Date();
  const dowEl = document.getElementById("monthDockDow");
  const dateEl = document.getElementById("monthDockDate");
  if (dowEl) dowEl.textContent = DOW_LONG[d.getDay()].slice(0, 3).toUpperCase();
  if (dateEl) dateEl.textContent = String(d.getDate());
  dock.classList.toggle("today", sameDay(d, new Date()));
  const track = document.getElementById("monthDockTrack");
  if (!track) return;
  const evs = eventsOnDay(d);
  const allday = evs.filter(isDockAllDay);
  const packed = packTimedLanes(evs.filter(e => !isDockAllDay(e)));
  const WIN0 = 6 * 60;
  const WIN = 18 * 60;
  const PLOT = 32;
  const lanes = packed.reduce((m, item) => Math.max(m, item.lane + 1), 1);
  const col = 100 / Math.min(lanes, 4);
  let html = `<div class="dock-hours" aria-hidden="true"><i>6a</i><i>12</i><i>6p</i><i>12</i></div><div class="dock-plot">`;
  for (let i = 0; i < Math.min(allday.length, 2); i++) {
    html += `<div class="dock-line dock-allday" style="top:${1 + i * 3}px;height:2px;left:0;width:100%;background:${linePaint(allday[i])}"></div>`;
  }
  for (const item of packed) {
    if (item.lane > 3) continue;
    const g = dockVSpan(item.ev, WIN0, WIN, PLOT);
    html += `<div class="dock-line" style="top:${Math.round(g.top)}px;height:${Math.round(g.height)}px;left:${item.lane * col}%;width:${col - 2}%;background:${linePaint(item.ev)}"></div>`;
  }
  html += `</div>`;
  track.innerHTML = html;
}

let dayPopDate = null;
let dayPopFresh = false;
let lastDayTap = { key: "", t: 0 };

function dayFromMonthClick(e) {
  const cell = e.target.closest(".day-cell");
  if (cell && cell.dataset.key) return parseDayKey(cell.dataset.key);
  const row = e.target.closest(".month-row");
  if (!row) return null;
  const cells = row.querySelectorAll(".day-cell");
  const x = e.clientX;
  for (let i = 0; i < cells.length; i++) {
    const r = cells[i].getBoundingClientRect();
    if (x >= r.left && x < r.right) return parseDayKey(cells[i].dataset.key);
  }
  return null;
}

function isDayPopOpen() {
  const pop = document.getElementById("dayPop");
  return !!(pop && pop.classList.contains("show"));
}

function hideDayPopup() {
  const pop = document.getElementById("dayPop");
  if (pop) {
    pop.classList.remove("show");
    pop.classList.remove("pop-in");
  }
  dayPopDate = null;
  dayPopFresh = false;
}

function fmtDayPopTime(hm) {
  if (hm === null || hm === undefined) return "";
  if (state.settings.time24) return fmtTime(hm);
  let h = Math.floor(hm / 60), m = hm % 60;
  const mm = String(m).padStart(2, "0");
  const ap = h >= 12 ? "pm" : "am";
  let hh = h % 12; if (hh === 0) hh = 12;
  return String(hh).padStart(2, "0") + ":" + mm + ap;
}

function openDayPopup(d) {
  dayPopDate = new Date(d);
  selectedDate = new Date(d);
  cursor = new Date(d);
  const evs = eventsOnDay(d);
  document.getElementById("dayPopDow").textContent = DOW_LONG[d.getDay()].toUpperCase();
  document.getElementById("dayPopTitle").textContent = MONTHS[d.getMonth()] + " " + d.getDate() + ", " + d.getFullYear();
  listedHits.popup = evs;
  if (!evs.length) {
    document.getElementById("dayPopList").innerHTML = '<div class="day-pop-row day-pop-empty" data-open-day="1">Nothing on this day</div>';
    dayPopFresh = true;
    document.getElementById("dayPop").classList.add("show");
    return;
  }
  let html = "";
  for (let i = 0; i < evs.length; i++) {
    const ev = evs[i];
    const time = ev.allDay ? "" : (fmtDayPopTime(ev.start) + (ev.end != null ? "-" + fmtDayPopTime(ev.end) : ""));
    html += `<div class="day-pop-row" data-hit="${i}" data-id="${ev._seriesId || ev.id}" data-inst="${fmtDayKey(ev._instDate)}" data-begin="${ev._beginMs || ""}">
      <span class="dp-bar" style="background:${evColor(ev)}"></span>
      <span class="dp-main">${time ? `<span class="dp-time">${time}</span>` : ""}<span class="dp-title">${escapeHtml(ev.title)}</span></span></div>`;
  }
  document.getElementById("dayPopList").innerHTML = html;
  dayPopFresh = true;
  document.getElementById("dayPop").classList.add("show");
}


/* ---------- day agenda sheet ----------
   A tap on a month cell used to float a small card over the grid. It now opens a proper screen:
   the day, its events with their calendar colours, a way through to adding one or opening the
   full day view. */
let daySheetDate = null;

function openDaySheet(d) {
  daySheetDate = startOfDay(d || selectedDate || new Date());
  selectedDate = new Date(daySheetDate);
  cursor = new Date(daySheetDate);
  renderDaySheet();
  showSheet("daySheet");
}

// One row per event: time, colour slice, title, place. The day sheet and the Day view both use it.
function dayRowsHtml(evs) {
  if (!evs.length) return '<div class="day-sheet-empty">Nothing on this day. Add something and it lands here.</div>';
  return evs.map((ev, i) => {
    const allDay = !!ev.allDay;
    const t1 = allDay ? "All day" : fmtTime(ev.start);
    const t2 = (!allDay && ev.end != null && ev.end !== ev.start) ? fmtTime(ev.end) : "";
    const loc = ev.location ? '<div class="ds-loc">' + escapeHtml(ev.location) + '</div>' : "";
    return '<div class="day-sheet-row" data-hit="' + i + '">'
      + '<div class="ds-time"><span>' + t1 + '</span>' + (t2 ? '<span class="ds-time2">' + t2 + '</span>' : '') + '</div>'
      + '<span class="ds-bar" style="background:' + evColor(ev) + '"></span>'
      + '<div class="ds-main"><div class="ds-title">' + escapeHtml(ev.title) + '</div>' + loc + '</div>'
      + '</div>';
  }).join("");
}

function renderDaySheet() {
  if (!daySheetDate) return;
  const d = daySheetDate;
  const evs = eventsOnDay(d);
  document.getElementById("daySheetDow").textContent = DOW_LONG[d.getDay()].toUpperCase();
  document.getElementById("daySheetDate").textContent = MONTHS[d.getMonth()] + " " + d.getDate() + ", " + d.getFullYear();
  document.getElementById("daySheetCount").textContent = evs.length ? (evs.length + (evs.length === 1 ? " event" : " events")) : "nothing scheduled";
  const list = document.getElementById("daySheetList");
  list.innerHTML = dayRowsHtml(evs);
  list.querySelectorAll(".day-sheet-row").forEach(row => {
    row.addEventListener("click", () => {
      const ev = evs[Number(row.getAttribute("data-hit"))];
      if (!ev) return;
      hideSheet("daySheet");
      openEventDetails(ev);
    });
  });
}


function placeDayPopup() {
  const pop = document.getElementById("dayPop");
  if (!pop || !pop.classList.contains("show") || !dayPopDate) return;
  const key = fmtDayKey(dayPopDate);
  // Month anchors on the day cell; week anchors on that day's column header.
  const cell = view === "week"
    ? document.querySelector('#weekHead .day-h[data-key="' + key + '"]')
    : document.querySelector('.day-cell[data-key="' + key + '"]');
  const grid = document.getElementById(view === "week" ? "weekHead" : "monthGrid");
  if (!cell || !grid) return;
  const cr = cell.getBoundingClientRect();
  const gr = grid.getBoundingClientRect();
  const colW = cr.width || (gr.width / 7);
  const popW = Math.min(window.innerWidth - 16, Math.max(300, Math.round(colW * 6)));
  pop.style.width = popW + "px";
  pop.style.maxWidth = popW + "px";
  pop.style.maxHeight = "none";
  const tabs = document.getElementById("tabs");
  const capEl = tabs && tabs.offsetHeight ? tabs : document.querySelector(".topbar");
  const ceiling = Math.max(8, capEl ? capEl.getBoundingClientRect().bottom + 4 : 8);
  let floor = window.innerHeight - 8;
  try {
    const sb = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--safe-bottom")) || 0;
    if (sb > 0) floor = window.innerHeight - sb - 8;
  } catch (e) {}
  const dateY = cr.top;
  const spaceAbove = dateY - ceiling;
  const spaceBelow = floor - dateY;
  void pop.offsetHeight;
  // Like Business Calendar: the card grows to fit every event and slides over
  // the grid to make room; it only scrolls once it is taller than the screen.
  const full = pop.offsetHeight || 120;
  const room = Math.max(80, floor - ceiling);
  const ph = Math.min(full, room);
  if (full > room) pop.style.maxHeight = Math.floor(room) + "px";
  const openBelow = spaceAbove < 120 && spaceBelow > spaceAbove;
  let left = cr.left + cr.width / 2 - popW / 2;
  left = Math.max(8, Math.min(left, window.innerWidth - popW - 8));
  let top = openBelow ? dateY + 20 : dateY - ph;
  top = Math.max(ceiling, Math.min(top, floor - ph));
  pop.style.left = Math.round(left) + "px";
  pop.style.top = Math.round(top) + "px";
  const ox = (cr.left + cr.width / 2) - left;
  const oy = Math.max(0, Math.min(ph, (openBelow ? dateY + 20 : dateY) - top));
  pop.style.transformOrigin = Math.round(ox) + "px " + Math.round(oy) + "px";
  if (dayPopFresh) {
    pop.classList.remove("pop-in");
    void pop.offsetWidth;
    pop.classList.add("pop-in");
    dayPopFresh = false;
  }
}

/* ---------- rendering: month (Google-Calendar style) ---------- */
const hiddenCals = new Set(); // browser-mode category toggles only
// Native: opt-in selection. Empty = no device calendars until user taps Add.
function loadSelectedCals() {
  try {
    const raw = localStorage.getItem("riah.selectedCals");
    if (raw === null) return new Set(); // first launch / after reset: nothing pre-selected
    const arr = JSON.parse(raw);
    return new Set((arr || []).map(String));
  } catch (e) { return new Set(); }
}
const selectedCals = loadSelectedCals();
function saveSelectedCals() {
  try { localStorage.setItem("riah.selectedCals", JSON.stringify([...selectedCals])); } catch (e) {}
}
function adoptDeviceCalendarsIfNeeded(cals) {
  try {
    if (localStorage.getItem("riah.selectedCals") !== null) return [...selectedCals];
  } catch (e) { return [...selectedCals]; }
  for (const c of cals || []) {
    if (c && c.visible !== false && c.id != null) selectedCals.add(String(c.id));
  }
  saveSelectedCals();
  return [...selectedCals];
}
function isCalActive(id) {
  const key = String(id);
  if (isNative() && state.calendars && state.calendars.length) {
    return selectedCals.has(key);
  }
  return !hiddenCals.has(key);
}

function renderMonth() {
  const ws = state.settings.weekStart; // 0=Sun 1=Mon 6=Sat
  const today = new Date();
  if (monthShowsTodayOnLastRow(cursor.getFullYear(), cursor.getMonth(), today, ws)) {
    cursor = addMonths(cursor, 1);
  }
  const y = cursor.getFullYear(), m = cursor.getMonth();
  const first = new Date(y, m, 1);
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const lead = (first.getDay() - ws + 7) % 7;
  const gridStart = addDays(first, -lead);
  const totalCells = Math.ceil((lead + daysInMonth) / 7) * 7;
  const gridEnd = addDays(gridStart, totalCells - 1);
  const showWk = state.settings.weekNums;

  // weekday header
  const wd = document.getElementById("weekdays");
  let wdHtml = "";
  if (showWk) wdHtml += `<div class="wkno-h"></div>`;
  for (let i = 0; i < 7; i++) wdHtml += `<div>${DOW[(ws + i) % 7]}</div>`;
  wd.innerHTML = wdHtml;
  wd.style.gridTemplateColumns = showWk ? "26px repeat(7,1fr)" : "repeat(7,1fr)";

  const grid = document.getElementById("monthGrid");
  const all = expandEvents(gridStart, gridEnd);
  const cols = showWk ? "26px repeat(7,1fr)" : "repeat(7,1fr)";
  let html = "";

  for (let w = 0; w < totalCells / 7; w++) {
    const weekStart = addDays(gridStart, w * 7);
    const weekEnd = addDays(weekStart, 6);
    const weekEvs = all.filter(e => {
      const last = e._instLast || e._instDate;
      return last >= weekStart && e._instDate <= weekEnd;
    });

    // split: spanning bars (all-day / multi-day) vs timed ticks (incl. overnight)
    const spans = [], chips = [];
    for (const ev of weekEvs) {
      if (isMonthSpan(ev)) spans.push(ev); else chips.push(ev);
    }

    // lane-pack the spanning bars (no horizontal overlap per lane)
    const laneH = state.settings.compact ? 12 : 14;
    const lanes = [];
    for (const ev of spans) {
      const last = ev._instLast || ev._instDate;
      const s0 = Math.max(0, daysBetween(weekStart, ev._instDate));
      const e0 = Math.min(6, daysBetween(weekStart, last));
      ev._s0 = s0; ev._e0 = e0;
      let li = lanes.findIndex(lane => lane.every(o => o._e0 < s0 || o._s0 > e0));
      if (li === -1) { li = lanes.length; lanes.push([]); }
      lanes[li].push(ev); ev._lane = li;
    }
    const stripH = Math.max(lanes.length, 1) * laneH + 3;

    let strip = "";
    if (spans.length) {
      strip = `<div class="bar-strip" style="height:${stripH}px">`;
      for (const ev of spans) {
        const left = (ev._s0 / 7) * 100;
        const wdt = ((ev._e0 - ev._s0 + 1) / 7) * 100;
        const top = ev._lane * laneH;
        const rl = ev._s0 === 0 ? 0 : 3;
        const rr = ev._e0 === 6 ? 0 : 3;
        strip += `<div class="bar-span" style="left:${left}%;width:${wdt}%;top:${top}px;background:${linePaint(ev)};border-radius:${rl}px ${rr}px ${rr}px ${rl}px" data-id="${ev._seriesId}" data-inst="${fmtDayKey(ev._instDate)}"></div>`;
      }
      strip += `</div>`;
    }

    let cells = "";
    if (showWk) cells += `<div class="wkno-cell">${weekNumber(weekStart)}</div>`;
    for (let i = 0; i < 7; i++) {
      const d = addDays(weekStart, i);
      const inMonth = d.getMonth() === m;
      const key = fmtDayKey(d);
      const isToday = sameDay(d, today);
      const isSel = sameDay(d, selectedDate);
      const isPicked = dayPopDate && sameDay(d, dayPopDate);
      const isWk = d.getDay() === 0 || d.getDay() === 6;
      const hasTask = state.tasks.some(t => !t.done && t.due === key);
      const dayLines = chips.filter(e => {
        const last = e._instLast || e._instDate;
        return e._instDate <= d && last >= d;
      });
      const packed = packTimedLanes(dayLines);
      const maxLanes = state.settings.compact ? 6 : 5;
      const shown = packed.filter(item => item.lane < maxLanes);
      // Like Business Calendar: timed events sit in a narrow band on the right of the cell.
      let lineHtml = "";
      for (const item of shown) {
        const n = Math.min(item.cols || 1, maxLanes);
        const colW = 38 / n;
        const g = lineGeom(item.ev, 6 * 60, 18 * 60);
        const left = 58 + item.lane * colW;
        const width = Math.max(8, colW - 1);
        lineHtml += `<div class="ev-line" style="left:${left}%;width:${width}%;top:${g.top}%;height:${g.height}%;background:${linePaint(item.ev)}" data-id="${item.ev._seriesId}" data-inst="${fmtDayKey(item.ev._instDate)}"></div>`;
      }
      cells += `<div class="day-cell ${inMonth ? "" : "other"} ${isWk ? "weekend" : ""} ${isToday ? "today" : ""} ${isSel ? "selected" : ""} ${isPicked ? "picked" : ""}" data-key="${key}">
        <div class="daynum">${d.getDate()}${hasTask ? `<span class="task-arrow">▲</span>` : ""}</div><div class="cell-body cell-lines">${lineHtml}</div></div>`;
    }
    html += `<div class="month-row${showWk ? " with-wk" : ""}" style="grid-template-columns:${cols}">${cells}${strip}</div>`;
  }
  grid.innerHTML = html;
  renderMonthDock();
  // Force month grid to fill everything under the weekday headers (BC2 full-bleed).
  layoutMonthGrid();
  requestAnimationFrame(() => { layoutMonthGrid(); placeDayPopup(); });
  setTimeout(function () { layoutMonthGrid(); placeDayPopup(); }, 350);
  document.getElementById("topTitle").textContent = MONTHS[m] + " " + y;
}

function layoutMonthGrid() {
  var g = document.getElementById("monthGrid");
  if (!g) return;
  if (!g._ro && typeof ResizeObserver === "function") {
    g._ro = new ResizeObserver(function () {
      if (view === "month") layoutMonthGrid();
    });
    g._ro.observe(g);
  }
  if (g._laying) return;
  g._laying = true;
  var dock = document.getElementById("monthDock");
  var sb = 0;
  try {
    sb = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--safe-bottom")) || 0;
  } catch (e) {}
  var dockH = dock ? dock.offsetHeight : 0;
  if (sb > 0) dockH = Math.max(dockH, Math.round(40 + sb));
  document.documentElement.style.setProperty("--dock-h", view === "month" ? dockH + "px" : "0px");
  if (view !== "month") { g._laying = false; return; }
  g.style.height = "";
  g.style.minHeight = "0";
  g.style.maxHeight = "";
  if (dock) void dock.offsetHeight;
  var top = g.getBoundingClientRect().top;
  var dockTop = dock ? dock.getBoundingClientRect().top : (window.innerHeight - dockH);
  var room = Math.floor(dockTop - top);
  if (room < 1) room = Math.floor(g.clientHeight);
  if (room < 0) room = 0;
  var rows = g.querySelectorAll(".month-row");
  if (!rows.length) { g._laying = false; return; }
  var rh = Math.floor(room / rows.length);
  for (var i = 0; i < rows.length; i++) {
    rows[i].style.flex = "1 1 0";
    rows[i].style.height = rh + "px";
    rows[i].style.minHeight = "0";
    rows[i].style.maxHeight = rh + "px";
  }
  var cells = g.querySelectorAll(".day-cell");
  for (var j = 0; j < cells.length; j++) {
    cells[j].style.minHeight = "0";
    cells[j].style.height = "100%";
  }
  g._laying = false;
}

/* Calendars sheet — opt-in Add/Remove (not pre-selected hide toggles) */
function renderCalChips() {
  const box = document.getElementById("calChips");
  if (!box) return;

  if (isNative()) {
    const all = (state.calendars || []).filter(c => c.visible !== false);
    const mine = all.filter(c => selectedCals.has(String(c.id)));
    const avail = all.filter(c => !selectedCals.has(String(c.id)));
    // Google / Exchange first in Available so they're easy to find
    avail.sort((a, b) => {
      const ag = (a.account && String(a.account).toUpperCase() !== "LOCAL") ? 0 : 1;
      const bg = (b.account && String(b.account).toUpperCase() !== "LOCAL") ? 0 : 1;
      return ag - bg || String(a.name).localeCompare(String(b.name));
    });

    function row(c, act) {
      const color = cssHex(c.color || 0xff2e97);
      const name = c.name + (c.account && c.account !== c.name ? " · " + c.account : "");
      const label = act === "add" ? "Show" : "Hide";
      const cls = act === "add" ? "cal-act" : "cal-act remove";
      return `<div class="cal-row" data-id="${c.id}" data-act="${act}" style="--cc:${color}"><i></i><span class="cal-name">${escapeHtml(name)}</span><button type="button" class="${cls}">${label}</button></div>`;
    }

    let html = "";
    if (!all.length) {
      html = `<div class="cal-empty">No calendars on this phone yet. Tap Add a Google account below, then come back.</div>`;
    } else {
      html += `<div class="cal-sec">Showing</div>`;
      html += mine.length
        ? mine.map(c => row(c, "remove")).join("")
        : `<div class="cal-empty">Nothing showing yet. Tap Show on a calendar below.</div>`;
      html += `<div class="cal-sec">Not showing</div>`;
      html += avail.length
        ? avail.map(c => row(c, "add")).join("")
        : `<div class="cal-empty">Every calendar on this phone is showing.</div>`;
    }
    box.innerHTML = html;
    fillCalAccountSelect();
    return;
  }

  // Browser / demo mode: category list with simple on/off
  const items = state.cats.map(c => ({ id: c.id, name: c.name, color: c.color }));
  box.innerHTML = `<div class="cal-sec">Categories</div>` + items.map(i => {
    const off = hiddenCals.has(i.id);
    return `<div class="cal-row" data-id="${i.id}" data-act="toggle" style="--cc:${i.color}"><i></i><span class="cal-name">${escapeHtml(i.name)}${off ? " (hidden)" : ""}</span><button type="button" class="cal-act">${off ? "Show" : "Hide"}</button></div>`;
  }).join("");
  fillCalAccountSelect();
}

function toggleHiddenCal(id) {
  if (hiddenCals.has(id)) hiddenCals.delete(id); else hiddenCals.add(id);
  rerender();
}

function addSelectedCal(id) {
  selectedCals.add(String(id));
  saveSelectedCals();
  renderCalChips();
  rerender();
  toast("Calendar showing");
}
function removeSelectedCal(id) {
  selectedCals.delete(String(id));
  saveSelectedCals();
  renderCalChips();
  rerender();
  toast("Calendar hidden");
}

function weekNumber(d) {
  const t = new Date(d); t.setHours(0,0,0,0);
  t.setDate(t.getDate() + 3 - ((t.getDay() + 6) % 7));
  const w1 = new Date(t.getFullYear(), 0, 4);
  return 1 + Math.round(((t - w1) / 86400000 - 3 + ((w1.getDay() + 6) % 7)) / 7);
}

/* ---------- rendering: week ---------- */
function paintWeekNowLine(sc, weekStart, dayIdx) {
  sc.querySelectorAll(".now-line").forEach(n => n.remove());
  const now = new Date();
  const todayKey = fmtDayKey(now);
  const col = dayIdx.findIndex(i => fmtDayKey(addDays(weekStart, i)) === todayKey);
  if (col < 0) return 0;
  const row = sc.querySelector(".hour-row");
  const grid = sc.querySelector(".week-col-grid");
  const rowH = row ? row.offsetHeight : HOUR_PX;
  const gridH = grid ? grid.offsetHeight : HOUR_PX;
  const mins = now.getHours() * 60 + now.getMinutes();
  const hours = Math.floor(mins / 60);
  const frac = (mins % 60) / 60;
  const top = hours * (rowH + gridH) + rowH + frac * gridH;
  const cols = dayIdx.length;
  const line = document.createElement("div");
  line.className = "now-line";
  line.style.top = top + "px";
  line.style.left = "calc(34px + (100% - 34px) * " + col + " / " + cols + ")";
  line.style.width = "calc((100% - 34px) / " + cols + ")";
  sc.appendChild(line);
  return top;
}
function renderWeek() {
  // hide-weekend (BC2) forces a Mon–Fri week regardless of week-start setting
  const useWs = state.settings.showWeekend ? state.settings.weekStart : 1;
  const dow = (cursor.getDay() - useWs + 7) % 7;
  const weekStart = addDays(startOfDay(cursor), -dow);
  const today = new Date();
  const dayIdx = state.settings.showWeekend ? [0, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5];
  const cols = "34px repeat(" + dayIdx.length + ", 1fr)";

  const head = document.getElementById("weekHead");
  head.style.gridTemplateColumns = cols;
  let hh = `<div></div>`;
  for (const i of dayIdx) {
    const d = addDays(weekStart, i);
    const isToday = sameDay(d, today);
    hh += `<div class="day-h ${isToday ? "today" : ""}" data-key="${fmtDayKey(d)}">
      <div class="dow">${DOW[d.getDay()]}</div><div class="dnum">${d.getDate()}</div></div>`;
  }
  head.innerHTML = hh;

  // all-day row
  const adr = document.getElementById("allDayRow");
  adr.style.gridTemplateColumns = cols;
  let adHtml = `<div style="font-size:9px;color:var(--label);padding:6px 2px">All day</div>`;
  for (const i of dayIdx) {
    const d = addDays(weekStart, i);
    const evs = expandEvents(d, d).filter(e => e.allDay);
    let c = "";
    for (const ev of evs) c += `<div class="ev-bar" style="background:${evColor(ev)}" data-id="${ev._seriesId}" data-inst="${fmtDayKey(ev._instDate)}">${escapeHtml(ev.title)}</div>`;
    adHtml += `<div class="all-day-cell" data-key="${fmtDayKey(d)}">${c}</div>`;
  }
  adr.innerHTML = adHtml;

  const sc = document.getElementById("weekScroll");
  let html = "";
  for (let h = 0; h < 24; h++) {
    html += `<div class="hour-row"><span class="hour-label">${fmtTimeCompact(h * 60)}</span></div>`;
    html += `<div class="week-col-grid" style="grid-template-columns:${cols}">`;
    for (const i of dayIdx) {
      const d = addDays(weekStart, i);
      const dayKey = fmtDayKey(d);
      const evs = expandEvents(d, d).filter(e => !e.allDay);
      let cellHtml = "";
      for (const ev of evs) {
        const s = ev.start || 0;
        if (Math.floor(s / 60) !== h) continue;
        const e2 = (ev.end !== null && ev.end !== undefined) ? ev.end : s + 60;
        const top = ((s % 60) / 60) * HOUR_PX;
        const height = Math.max(((e2 - s) / 60) * HOUR_PX - 1, 18);
        cellHtml += `<div class="week-ev" style="top:${top}px;height:${height}px;background:${evColor(ev)}" data-id="${ev._seriesId}" data-inst="${fmtDayKey(ev._instDate)}"><b>${fmtTimeCompact(ev.start)}</b> ${escapeHtml(ev.title)}</div>`;
      }
      html += `<div class="week-cell${sameDay(d, today) ? " today" : ""}" data-key="${dayKey}" data-hour="${h}">${cellHtml}</div>`;
    }
    html += `</div>`;
  }
  sc.innerHTML = html;
  requestAnimationFrame(() => {
    const top = paintWeekNowLine(sc, weekStart, dayIdx);
    const row = sc.querySelector(".hour-row");
    const grid = sc.querySelector(".week-col-grid");
    const h = (row ? row.offsetHeight : HOUR_PX) + (grid ? grid.offsetHeight : HOUR_PX);
    sc.scrollTop = top > 0 ? Math.max(0, top - 120) : (8 * h - 4);
  });
  const wkEnd = addDays(weekStart, dayIdx.length - 1);
  document.getElementById("topTitle").textContent =
    MONTHS_SHORT[weekStart.getMonth()] + " " + weekStart.getDate() + " – " +
    MONTHS_SHORT[wkEnd.getMonth()] + " " + wkEnd.getDate() + " · Week " + weekNumber(weekStart);
}

/* ---------- rendering: day ---------- */
function renderDay() {
  // Captain, 2026-11-24: the hour-by-hour grid is gone for good ("never want to see something like
  // this again"). The Day view is the same calm list as the day sheet, with arrows to step days.
  document.getElementById("dayHeader").textContent = DOW[cursor.getDay()] + ", " + MONTHS[cursor.getMonth()] + " " + cursor.getDate();
  document.getElementById("topTitle").textContent = MONTHS[cursor.getMonth()] + " " + cursor.getFullYear();
  const sc = document.getElementById("dayScroll");
  const evs = eventsOnDay(cursor);
  listedHits.day = evs;
  sc.innerHTML = '<div class="day-sheet-list">' + dayRowsHtml(evs) + '</div>';
  sc.scrollTop = 0;
}

/* ---------- rendering: agenda ---------- */
function renderAgenda() {
  const start = startOfDay(new Date());
  const end = addDays(start, 180);
  const evs = expandEvents(start, end);
  listedHits.agenda = evs;
  let html = "";
  let lastKey = null;
  let any = false;
  for (let i = 0; i < evs.length; i++) {
    const ev = evs[i];
    const d = ev._instDate;
    const key = fmtDayKey(d);
    const timeLabel = ev.allDay ? "All day" : (fmtTime(ev.start) + (ev.end != null ? " – " + fmtTime(ev.end) : ""));
    if (key !== lastKey) {
      html += `<div class="ag-date"><span class="ag-dow">${DOW_LONG[d.getDay()].toUpperCase()}</span><span class="ag-full">${MONTHS[d.getMonth()].toUpperCase()} ${d.getDate()}, ${d.getFullYear()}</span></div>`;
      lastKey = key;
    }
    html += `<button type="button" class="ag-item" data-hit="${i}" data-id="${ev._seriesId || ev.id}" data-inst="${key}" data-begin="${ev._beginMs || ""}">
      <span class="ag-bar" style="background:${evColor(ev)}"></span>
      <span class="ag-time">${timeLabel}</span>
      <span class="ag-title">${escapeHtml(ev.title)}</span></button>`;
    any = true;
  }
  if (!any) html = `<div class="empty">Nothing scheduled in view.</div>`;
  document.getElementById("agendaList").innerHTML = html;
  const yr = cursor.getFullYear();
  document.getElementById("topTitle").textContent = "Agenda · " + yr;
}

/* ---------- rendering: year ---------- */
function renderYear() {
  const y = cursor.getFullYear();
  const today = new Date();
  const grid = document.getElementById("yearGrid");
  let html = "";
  const hasMap = {};
  const evs = expandEvents(new Date(y, 0, 1), new Date(y, 11, 31));
  for (const ev of evs) {
    const k = fmtDayKey(ev._instDate);
    hasMap[k] = (hasMap[k] || 0) + 1;
  }
  for (let m = 0; m < 12; m++) {
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const firstDow = new Date(y, m, 1).getDay();
    let cells = "";
    for (let i = 0; i < firstDow; i++) cells += `<span></span>`;
    for (let dd = 1; dd <= daysInMonth; dd++) {
      const d = new Date(y, m, dd);
      const key = fmtDayKey(d);
      const n = hasMap[key] || 0;
      const cls = sameDay(d, today) ? "ym-today" : (n >= 4 ? "ym-busy3" : n >= 2 ? "ym-busy2" : n >= 1 ? "ym-busy1" : "");
      cells += `<span class="${cls}">${dd}</span>`;
    }
    const now = (y === today.getFullYear() && m === today.getMonth()) ? " ym-now" : "";
    html += `<div class="year-month${now}" data-y="${y}" data-m="${m}"><div class="ym-title">${MONTHS_SHORT[m]}</div><div class="ym-grid">${cells}</div></div>`;
  }
  grid.innerHTML = html;
  // stretch year blocks to fill the viewport (deterministic across WebViews)
  requestAnimationFrame(function () {
    var g = document.getElementById("yearGrid");
    var blocks = g ? g.querySelectorAll(".year-month") : [];
    if (blocks.length && g.clientHeight > 0) {
      var cs = getComputedStyle(g);
      var pt = parseFloat(cs.paddingTop) || 0;
      var pb = parseFloat(cs.paddingBottom) || 0;
      var avail = g.clientHeight - pt - pb;
      var rows = Math.ceil(blocks.length / 3);
      var bh = Math.floor((avail - 10 * (rows - 1)) / rows);
      if (bh > 0) { for (var i = 0; i < blocks.length; i++) blocks[i].style.height = bh + "px"; }
    }
  });
  document.getElementById("topTitle").textContent = y;
}

/* ---------- rendering: tasks ---------- */
function renderTasks() {
  const list = document.getElementById("taskList");
  let tasks = state.tasks.slice().sort((a, b) => (a.done - b.done) || ((a.due || "9999") < (b.due || "9999") ? -1 : 1));
  if (!state.settings.showDone) tasks = tasks.filter(t => !t.done);
  let html = "";
  const today = new Date();
  for (const t of tasks) {
    let dueLabel = "";
    if (t.due) {
      const d = parseDayKey(t.due);
      const diff = Math.round((startOfDay(d) - startOfDay(today)) / 86400000);
      dueLabel = diff === 0 ? "Today" : diff === 1 ? "Tomorrow" : diff === -1 ? "Yesterday" : MONTHS_SHORT[d.getMonth()] + " " + d.getDate();
    }
    html += `<div class="task-item ${t.done ? "done" : ""}" data-id="${t.id}">
      <div class="task-check" data-act="toggle">${t.done ? "✓" : ""}</div>
      <span class="task-cat" style="background:${catColor(t.category)}"></span>
      <span class="task-title">${escapeHtml(t.title)}</span>
      <span class="task-due">${dueLabel}</span></div>`;
  }
  if (!tasks.length) html = `<div class="empty">No tasks.<br>Tap + to add one.</div>`;
  list.innerHTML = html;
  document.getElementById("topTitle").textContent = "Tasks";
}

/* ---------- search ---------- */
function renderSearch(q) {
  const box = document.getElementById("searchResults");
  q = (q || "").toLowerCase().trim();
  let html = "";
  if (!q) { box.innerHTML = `<div class="empty">Type to search events & tasks.</div>`; return; }
  const from = addDays(startOfDay(new Date()), -120);
  const to = addDays(startOfDay(new Date()), 400);
  const evHits = expandEvents(from, to).filter(e => (e.title + " " + (e.notes || "")).toLowerCase().includes(q));
  listedHits.search = evHits;
  const tkHits = state.tasks.filter(t => t.title.toLowerCase().includes(q));
  if (evHits.length) {
    html += `<div class="ag-date">Events</div>`;
    for (let i = 0; i < evHits.length; i++) {
      const ev = evHits[i];
      const d = ev._instDate || parseDayKey(ev.date);
      html += `<button type="button" class="ag-item" data-hit="${i}" data-id="${ev._seriesId || ev.id}" data-inst="${fmtDayKey(d)}" data-begin="${ev._beginMs || ""}">
        <span class="ag-time">${MONTHS_SHORT[d.getMonth()]} ${d.getDate()}${ev.start != null ? " · " + fmtTime(ev.start) : ""}</span>
        <span class="ag-dot" style="background:${evColor(ev)}"></span>
        <span class="ag-title">${escapeHtml(ev.title)}</span></button>`;
    }
  }
  if (tkHits.length) {
    html += `<div class="ag-date">Tasks</div>`;
    for (const t of tkHits) {
      html += `<div class="task-item ${t.done ? "done" : ""}" data-id="${t.id}" style="border:none">
        <div class="task-check" data-act="toggle">${t.done ? "✓" : ""}</div>
        <span class="task-cat" style="background:${catColor(t.category)}"></span>
        <span class="task-title">${escapeHtml(t.title)}</span></div>`;
    }
  }
  if (!html) html = `<div class="empty">No matches for “${escapeHtml(q)}”.</div>`;
  box.innerHTML = html;
}

/* ---------- view switching ---------- */
function switchView(v) {
  hideDayPopup();
  view = v;
  if (v === "month" && sameDay(selectedDate, new Date())) cursor = monthViewCursor(new Date());
  if (v !== "month") document.documentElement.style.setProperty("--dock-h", "0px");
  document.querySelectorAll("#tabs button").forEach(b => b.classList.toggle("active", b.dataset.view === v));
  document.querySelectorAll(".view").forEach(el => el.classList.remove("active"));
  const el = document.getElementById("view-" + v);
  if (el) { el.classList.add("active"); el.classList.remove("anim-fade"); void el.offsetWidth; el.classList.add("anim-fade"); }
  const renderers = { month: renderMonth, week: renderWeek, day: renderDay, agenda: renderAgenda, year: renderYear, tasks: renderTasks, search: () => renderSearch(document.getElementById("searchInput").value) };
  (renderers[v] || renderMonth)();
  closeDrawer();
  if (window.AdManager) AdManager.track(v); // ads plumbing: evaluate this view
  if (window.RiahMixpanel) RiahMixpanel.screen(v);
}

/* ---------- paid remove-ads drawer item ---------- */
function updateAdsItem() {
  const el = document.getElementById("removeAds");
  if (!el || !window.BillingManager) return;
  const label = document.getElementById("removeAdsLabel") || el;
  const s = BillingManager.state;
  if (!s.checked) { el.style.display = "none"; return; }
  if (s.owned) {
    label.textContent = "Ads removed. Thank you!";
    el.style.display = "flex";
    el.style.opacity = "0.55";
    el.style.pointerEvents = "none";
  } else if (s.available) {
    label.textContent = "Remove ads";
    el.style.display = "flex";
    el.style.opacity = "1";
    el.style.pointerEvents = "auto";
  } else {
    el.style.display = "none";
  }
}

/* ---------- event sheet ---------- */
const REMINDER_OPTS = [
  [-1, "None"],
  [0, "At time of event"],
  [5, "5 minutes before"],
  [10, "10 minutes before"],
  [15, "15 minutes before"],
  [20, "20 minutes before"],
  [30, "30 minutes before"],
  [45, "45 minutes before"],
  [60, "1 hour before"],
  [90, "1.5 hours before"],
  [120, "2 hours before"],
  [180, "3 hours before"],
  [360, "6 hours before"],
  [720, "12 hours before"],
  [1440, "1 day before"],
  [2880, "2 days before"],
  [10080, "1 week before"],
];
const CUSTOM_UNIT_MUL = { minutes: 1, hours: 60, days: 1440, weeks: 10080 };
let sheetReminders = [];

function splitCustomMinutes(minutes) {
  const n = Math.max(0, Number(minutes) || 0);
  if (n && n % 10080 === 0) return { amount: n / 10080, unit: "weeks" };
  if (n && n % 1440 === 0) return { amount: n / 1440, unit: "days" };
  if (n && n % 60 === 0) return { amount: n / 60, unit: "hours" };
  return { amount: n || 15, unit: "minutes" };
}
function joinCustomMinutes(amount, unit) {
  const mul = CUSTOM_UNIT_MUL[unit] || 1;
  const n = Math.round(Number(amount));
  if (!Number.isFinite(n) || n < 1) return mul;
  return Math.min(99, n) * mul;
}
function formatCustomWhen(minutes) {
  const { amount, unit } = splitCustomMinutes(minutes);
  const one = { minutes: "minute", hours: "hour", days: "day", weeks: "week" };
  const noun = amount === 1 ? (one[unit] || unit) : unit;
  return amount + " " + noun + " before";
}
function isPresetWhen(minutes) {
  return REMINDER_OPTS.some(p => p[0] === Number(minutes));
}
function fillDefRemPicker() {
  const mins = Number(state.settings.defRem) || 0;
  const sel = document.getElementById("setDefRem");
  const row = document.getElementById("setDefRemCustom");
  const preset = [...sel.options].some(o => o.value !== "custom" && Number(o.value) === mins);
  if (preset) {
    sel.value = String(mins);
    row.style.display = "none";
    return;
  }
  sel.value = "custom";
  row.style.display = "";
  const split = splitCustomMinutes(mins > 0 ? mins : 15);
  document.getElementById("setDefRemAmt").value = String(split.amount);
  document.getElementById("setDefRemUnit").value = split.unit;
}
function readDefRemPicker() {
  const sel = document.getElementById("setDefRem");
  if (sel.value !== "custom") return Number(sel.value) || 0;
  return joinCustomMinutes(document.getElementById("setDefRemAmt").value, document.getElementById("setDefRemUnit").value);
}

function defaultReminder() {
  const mins = Number(state.settings.defRem);
  if (!mins || mins < 0) return { minutes: -1, method: "alert" };
  return { minutes: mins, method: "alert" };
}

function remLabel(x) {
  const r = asReminder(x);
  if (r.minutes < 0) return "None";
  const o = REMINDER_OPTS.find(p => p[0] === r.minutes);
  const when = o ? o[1] : formatCustomWhen(r.minutes);
  return r.method === "email" ? when + " · Email" : when;
}
function repeatLabel(r, every, unit) {
  if (r === "custom") {
    const n = Math.max(1, Number(every) || 1);
    const u = unit || "weeks";
    const one = { days: "day", weeks: "week", months: "month", years: "year" };
    return n === 1 ? ("Every " + (one[u] || u)) : ("Every " + n + " " + u);
  }
  return {
    none: "One-time event",
    daily: "Every day",
    weekdays: "Every weekday",
    sunday: "Every Sunday",
    monday: "Every Monday",
    tuesday: "Every Tuesday",
    wednesday: "Every Wednesday",
    thursday: "Every Thursday",
    friday: "Every Friday",
    saturday: "Every Saturday",
    weekly: "Every week",
    monthly: "Every month",
    yearly: "Every year",
  }[r] || "One-time event";
}
function repeatDetail(ev) {
  let lab = repeatLabel(ev.repeat, ev.repeatEvery, ev.repeatUnit);
  if (ev.count) lab += " · " + ev.count + " times";
  else if (ev.until) {
    const d = parseDayKey(ev.until);
    lab += " · until " + MONTHS[d.getMonth()] + " " + d.getDate();
  }
  return lab;
}

function renderReminderRows() {
  const box = document.getElementById("evReminders");
  box.innerHTML = sheetReminders.map((raw, i) => {
    const r = asReminder(raw);
    const custom = !!r.custom || (r.minutes >= 0 && !isPresetWhen(r.minutes));
    const opts = REMINDER_OPTS.map(([v, l]) => `<option value="${v}" ${!custom && v === r.minutes ? "selected" : ""}>${l}</option>`).join("")
      + `<option value="custom" ${custom ? "selected" : ""}>Custom…</option>`;
    const emailSel = r.method === "email" ? "selected" : "";
    const alertSel = r.method !== "email" ? "selected" : "";
    const split = splitCustomMinutes(r.minutes > 0 ? r.minutes : 15);
    const customRow = `<div class="rem-custom" ${custom ? "" : "hidden"}><input type="number" class="rem-amt" data-ridx="${i}" min="1" max="99" value="${split.amount}" inputmode="numeric"><select class="rem-unit" data-ridx="${i}"><option value="minutes" ${split.unit === "minutes" ? "selected" : ""}>minutes</option><option value="hours" ${split.unit === "hours" ? "selected" : ""}>hours</option><option value="days" ${split.unit === "days" ? "selected" : ""}>days</option><option value="weeks" ${split.unit === "weeks" ? "selected" : ""}>weeks</option></select><span class="rem-before">before</span></div>`;
    // "None" needs no method picker, and a lone None row needs no delete button.
    const off = !custom && r.minutes < 0;
    const how = off ? "" : `<select class="rem-how" data-ridx="${i}"><option value="alert" ${alertSel}>Reminder</option><option value="email" ${emailSel}>Email</option></select>`;
    const del = off && sheetReminders.length === 1 ? "" : `<button class="rem-del" data-ridx="${i}">✕</button>`;
    return `<div class="rem-row"><select class="rem-when" data-ridx="${i}">${opts}</select>${how}${del}${customRow}</div>`;
  }).join("");
}

function populateCalendarPicker(ev) {
  const field = document.getElementById("evCalendarField");
  const sel = document.getElementById("evCalendar");
  // With real device calendars, the picker replaces the local category chips.
  const native = isNative() && state.calendars.length > 0;
  document.getElementById("evCatField").style.display = native ? "none" : "";
  document.getElementById("evCats").style.display = native ? "none" : "";
  if (!native) { field.style.display = "none"; return; }
  field.style.display = "block";
  const writable = state.calendars.filter(c => c.canWrite !== false);
  const synced = writable.filter(c => c.account && String(c.account).toUpperCase() !== "LOCAL");
  const all = synced.length ? synced : (writable.length ? writable : state.calendars);
  // Only offer calendars that are showing (plus the event's own), so a saved event never lands somewhere hidden.
  const shown = all.filter(c => isCalActive(c.id) || (ev && String(c.id) === String(ev.calendarId)));
  const list = shown.length ? shown : all;
  // Only name the account when there is more than one and it isn't already the name.
  const multi = new Set(list.map(c => c.account || "")).size > 1;
  const label = c => (multi && c.account && c.account !== c.name) ? c.name + " · " + c.account : c.name;
  sel.innerHTML = list.map(c => `<option value="${c.id}">${escapeHtml(label(c))}</option>`).join("");
  if (ev && ev.calendarId && list.some(c => String(c.id) === String(ev.calendarId))) sel.value = ev.calendarId;
  else if (state.defaultCalendarId && list.some(c => String(c.id) === String(state.defaultCalendarId))) sel.value = state.defaultCalendarId;
  else if (list.length) sel.value = list[0].id;
}

function occurrenceMs(ev, dayKey) {
  if (ev && ev._beginMs) return ev._beginMs;
  const key = dayKey || (ev && ev._instDate ? fmtDayKey(ev._instDate) : (ev && ev.date));
  if (!key || !ev) return 0;
  return wallMs(key, ev.allDay ? 0 : (ev.start || 0), !!ev.allDay);
}
function syncRepeatCustomUI() {
  const sel = document.getElementById("evRepeat");
  const row = document.getElementById("evRepeatCustom");
  const untilField = document.getElementById("evRepeatUntilField");
  const untilDateField = document.getElementById("evRepeatUntilDateField");
  const countField = document.getElementById("evRepeatCountField");
  const mode = document.getElementById("evRepeatUntilMode");
  const date = document.getElementById("evUntil");
  const count = document.getElementById("evCount");
  if (!sel) return;
  if (row) row.style.display = sel.value === "custom" ? "" : "none";
  const repeating = sel.value && sel.value !== "none";
  if (untilField) untilField.style.display = repeating ? "" : "none";
  if (!repeating) {
    if (untilDateField) untilDateField.style.display = "none";
    if (countField) countField.style.display = "none";
    return;
  }
  if (mode && mode.value === "on") {
    if (date && !date.value) {
      const start = document.getElementById("evDate") && document.getElementById("evDate").value;
      const d = start ? parseDayKey(start) : selectedDate;
      date.value = fmtDayKey(addMonthKeepDay(d, 3));
    }
    if (untilDateField) untilDateField.style.display = "";
    if (countField) countField.style.display = "none";
  } else if (mode && mode.value === "after") {
    if (count && !count.value) count.value = "10";
    if (countField) countField.style.display = "";
    if (untilDateField) untilDateField.style.display = "none";
  } else {
    if (untilDateField) untilDateField.style.display = "none";
    if (countField) countField.style.display = "none";
  }
}
function fillUntilUI(untilKey, count) {
  const mode = document.getElementById("evRepeatUntilMode");
  const date = document.getElementById("evUntil");
  const n = document.getElementById("evCount");
  if (!mode) return;
  if (count) {
    mode.value = "after";
    if (n) n.value = String(count);
    if (date) date.value = "";
  } else if (untilKey) {
    mode.value = "on";
    if (date) date.value = untilKey;
    if (n) n.value = "10";
  } else {
    mode.value = "never";
    if (date) date.value = "";
    if (n) n.value = "10";
  }
}
function readUntilFromSheet(repeat) {
  if (!repeat || repeat === "none") return "";
  const mode = document.getElementById("evRepeatUntilMode");
  const date = document.getElementById("evUntil");
  if (!mode || mode.value !== "on") return "";
  return (date && date.value) || "";
}
function readCountFromSheet(repeat) {
  if (!repeat || repeat === "none") return 0;
  const mode = document.getElementById("evRepeatUntilMode");
  const input = document.getElementById("evCount");
  if (!mode || mode.value !== "after") return 0;
  const n = Math.max(0, Math.min(999, Number(input && input.value) || 0));
  return n;
}
function readRepeatFromSheet() {
  const rep = document.getElementById("evRepeat").value;
  if (rep !== "custom") return { repeat: rep };
  return {
    repeat: "custom",
    repeatEvery: Math.max(1, Math.min(99, Number(document.getElementById("evRepeatAmt").value) || 1)),
    repeatUnit: document.getElementById("evRepeatUnit").value || "weeks",
  };
}
function finishScope(val) {
  const r = scopeWait;
  scopeWait = null;
  ["scopeSheet", "confirmSheet"].forEach((id) => {
    const sheet = document.getElementById(id);
    if (sheet) sheet.classList.remove("show");
  });
  if (!document.querySelector(".sheet.show")) {
    const ov = document.getElementById("overlay");
    if (ov) ov.classList.remove("show");
  }
  if (r) r(val);
}
function keepSeriesStartForAll(ev, scope) {
  if (scope !== "all" || !editingSeriesDate || !editingInstKey) return;
  if (editingSeriesDate === editingInstKey) return;
  if (ev.date !== editingInstKey) return;
  const span = daysBetween(parseDayKey(editingInstKey), parseDayKey(ev.endDate || editingInstKey));
  ev.date = editingSeriesDate;
  ev.endDate = fmtDayKey(addDays(parseDayKey(editingSeriesDate), span));
}
function askRepeatScope(title) {
  const t = document.getElementById("scopeTitle");
  if (t) t.textContent = title || "This repeating event";
  return new Promise((resolve) => {
    scopeWait = resolve;
    showSheet("scopeSheet");
  });
}
/* Ask before deleting (Captain, 2026-11-20: "it should ask if I want to delete it, to double-check").
   Shares scopeWait with the repeat sheet, so Back, the overlay and Cancel all keep the event. */
function askConfirmDelete(ev, dayKey) {
  const what = document.getElementById("confirmWhat");
  if (what) {
    let line = (ev && ev.title) ? ev.title : "This event";
    const d = dayKey ? parseDayKey(dayKey) : null;
    if (d && !isNaN(d)) line += " \u00b7 " + DOW[d.getDay()] + " " + MONTHS[d.getMonth()] + " " + d.getDate();
    what.textContent = line;
  }
  return new Promise((resolve) => {
    scopeWait = resolve;
    showSheet("confirmSheet");
  });
}
async function eventIsRepeating(ev) {
  if (ev && ev.repeat && ev.repeat !== "none") return true;
  if (ev && ev.native && bridge()) {
    try {
      const extra = await bridge().getEvent({ id: String(ev.id).slice(1) });
      if (extra && extra.rrule && parseRepeat(extra.rrule) !== "none") return true;
    } catch (e) {}
  }
  return false;
}
function applyLocalSave(orig, ev, scope, instKey) {
  if (!orig || !orig.repeat || orig.repeat === "none" || scope === "all" || (scope === "future" && instKey === orig.date)) {
    const i = state.events.findIndex(e => e.id === orig.id);
    if (i >= 0) state.events[i] = ev;
    return;
  }
  if (scope === "this") {
    orig.exdates = (orig.exdates || []).concat(instKey).filter((v, i, a) => a.indexOf(v) === i);
    const one = Object.assign({}, ev, { id: uid(), repeat: "none" });
    delete one.repeatEvery;
    delete one.repeatUnit;
    delete one.until;
    delete one.count;
    state.events.push(one);
    return;
  }
  orig.until = fmtDayKey(addDays(parseDayKey(instKey), -1));
  delete orig.count;
  state.events.push(Object.assign({}, ev, { id: uid() }));
}
function applyLocalDelete(orig, scope, instKey) {
  if (scope === "this" && instKey && orig.repeat && orig.repeat !== "none") {
    orig.exdates = (orig.exdates || []).concat(instKey).filter((v, i, a) => a.indexOf(v) === i);
    return;
  }
  if (scope === "future" && instKey && instKey !== orig.date) {
    orig.until = fmtDayKey(addDays(parseDayKey(instKey), -1));
    delete orig.count;
    return;
  }
  state.events = state.events.filter(e => e.id !== orig.id);
}

async function openEventSheet(ev, opts) {
  editingEventId = ev ? ev.id : null;
  editingInstKey = ev ? (ev._instDate ? fmtDayKey(ev._instDate) : ev.date) : "";
  editingSeriesDate = ev ? ev.date : "";
  editingInstMs = ev ? occurrenceMs(ev, editingInstKey) : 0;
  editingWasRepeat = !!(ev && ev.repeat && ev.repeat !== "none");
  document.getElementById("eventSheetTitle").textContent = ev ? "Edit event" : "New event";
  document.getElementById("eventDelete").style.display = ev ? "inline-flex" : "none";
  document.getElementById("evTitle").value = ev ? ev.title : "";
  fitTitleBox();
  document.getElementById("evLocation").value = ev ? (ev.location || "") : "";
  document.getElementById("evNotes").value = ev ? (ev.notes || "") : "";
  const d = ev ? parseDayKey(ev._instDate ? fmtDayKey(ev._instDate) : ev.date) : selectedDate;
  document.getElementById("evDate").value = fmtDayKey(d);
  const startMin = ev && ev.start != null ? ev.start
    : (opts && opts.startMin != null ? opts.startMin
    : (state.settings.defStart != null ? state.settings.defStart : 18 * 60));
  const endMin = ev && ev.end != null ? ev.end : (startMin + (state.settings.defDur || 60));
  document.getElementById("evTime").value = minToTimeStr(startMin);
  let endDateVal = fmtDayKey(d);
  if (ev && ev._instDate) endDateVal = fmtDayKey(addDays(d, eventSpanLen(ev)));
  else if (ev && ev.endDate) endDateVal = ev.endDate;
  document.getElementById("evEndDate").value = endDateVal;
  document.getElementById("evEndTime").value = minToTimeStr(endMin);
  document.getElementById("evAllDay").checked = !!(ev && ev.allDay);
  let repeatVal = ev ? (ev.repeat || "none") : "none";
  let repeatEvery = ev && ev.repeatEvery ? ev.repeatEvery : 2;
  let repeatUnit = ev && ev.repeatUnit ? ev.repeatUnit : "weeks";
  let untilVal = ev && ev.until ? ev.until : "";
  let countVal = ev && ev.count ? ev.count : 0;
  let rems = ev && ev.reminders && ev.reminders.length
    ? ev.reminders.map(asReminder)
    : (ev && ev.reminder != null ? [asReminder(ev.reminder)] : [defaultReminder()]);
  if (ev && ev.native && bridge()) {
    try {
      const extra = await bridge().getEvent({ id: String(ev.id).slice(1) });
      if (extra) {
        if (extra.rrule) {
          repeatVal = parseRepeat(extra.rrule);
          editingWasRepeat = repeatVal !== "none";
          repeatEvery = parseRepeatInterval(extra.rrule);
          repeatUnit = parseRepeatUnit(extra.rrule);
          untilVal = untilFromRrule(extra.rrule) || untilVal;
          countVal = countFromRrule(extra.rrule) || countVal;
        }
        if (extra.dtstart) {
          const master = new Date(extra.allDay ? extra.dtstart + new Date(extra.dtstart).getTimezoneOffset() * 60000 : extra.dtstart);
          editingSeriesDate = fmtDayKey(master);
        }
        if (extra.reminders && extra.reminders.length) rems = extra.reminders.map(asReminder);
      }
    } catch (e) {}
  }
  document.getElementById("evRepeat").value = repeatVal;
  document.getElementById("evRepeatAmt").value = String(repeatEvery || 2);
  document.getElementById("evRepeatUnit").value = repeatUnit || "weeks";
  fillUntilUI(untilVal, countVal);
  syncRepeatCustomUI();
  sheetReminders = rems;
  renderReminderRows();
  document.getElementById("evAvailability").value = ev && ev.availability != null ? String(ev.availability) : "0";
  document.getElementById("evPrivacy").value = ev && ev.privacy != null ? String(ev.privacy) : "0";
  document.getElementById("evAttendees").value = ev ? (ev.attendees || "") : "";
  const catRow = document.getElementById("evCats");
  let html = "";
  for (const c of state.cats) {
    const active = (ev && ev.category === c.id) || (!ev && c.id === "c1");
    html += `<div class="cat-pill ${active ? "active" : ""}" data-cat="${c.id}"><span class="cdot" style="background:${c.color}"></span>${escapeHtml(c.name)}</div>`;
  }
  catRow.innerHTML = html;
  populateCalendarPicker(ev);
  syncAllDayUI();
  showSheet("eventSheet");
  requestAnimationFrame(fitTitleBox);
}

/* The name box is a two-line textarea that grows with long names; Enter just closes the keyboard (names stay one line). */
function fitTitleBox() {
  const t = document.getElementById("evTitle");
  if (!t) return;
  t.style.height = "auto";
  t.style.height = Math.max(t.scrollHeight, 76) + "px";
}
function bindTitleBox() {
  const t = document.getElementById("evTitle");
  if (!t) return;
  t.addEventListener("input", () => {
    if (/\n/.test(t.value)) t.value = t.value.replace(/\s*\n\s*/g, " ");
    fitTitleBox();
  });
  t.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); t.blur(); } });
}

function syncAllDayUI() {
  const allDay = document.getElementById("evAllDay").checked;
  document.getElementById("evTime").disabled = allDay;
  document.getElementById("evEndTime").disabled = allDay;
  if (allDay) { document.getElementById("evTime").value = "00:00"; document.getElementById("evEndTime").value = "00:00"; }
  refreshDtText();
}

/* BC2-style text over the date/time pickers: "Thu, November 5" and the app's clock format. */
// Moving the start moves the end by the same amount, so the event keeps its length (like Business Calendar).
const dtPrev = {};
function shiftEndWithStart() {
  const sD = document.getElementById("evDate"), sT = document.getElementById("evTime");
  const eD = document.getElementById("evEndDate"), eT = document.getElementById("evEndTime");
  if (!dtPrev.evDate || !sD.value || !eD.value) return;
  const allDay = document.getElementById("evAllDay").checked;
  const at = (d, t) => { const x = parseDayKey(d); if (!allDay && t) x.setMinutes(parseTimeToMin(t)); return x; };
  const was = at(dtPrev.evDate, dtPrev.evTime), now = at(sD.value, sT.value);
  if (+was === +now) return;
  const end = at(eD.value, eT.value);
  if (allDay) { eD.value = fmtDayKey(addDays(end, daysBetween(was, now))); return; }
  end.setMinutes(end.getMinutes() + Math.round((now - was) / 60000));
  eD.value = fmtDayKey(end);
  if (eT.value) eT.value = minToTimeStr(end.getHours() * 60 + end.getMinutes());
}
function refreshDtText() {
  for (const id of ["evDate", "evTime", "evEndDate", "evEndTime"]) dtPrev[id] = document.getElementById(id).value;
  const thisYear = new Date().getFullYear();
  for (const id of ["evDate", "evEndDate"]) {
    const inp = document.getElementById(id), out = document.getElementById(id + "Text");
    if (!inp || !out) continue;
    if (!inp.value) { out.textContent = ""; continue; }
    const d = parseDayKey(inp.value);
    const o = { weekday: "short", month: "long", day: "numeric" };
    if (d.getFullYear() !== thisYear) o.year = "numeric";
    out.textContent = d.toLocaleDateString("en-US", o);
  }
  for (const id of ["evTime", "evEndTime"]) {
    const inp = document.getElementById(id), out = document.getElementById(id + "Text");
    if (!inp || !out) continue;
    out.textContent = inp.value && !inp.disabled ? fmtTime(parseTimeToMin(inp.value)) : "";
  }
}

async function saveEventSheet() {
  const title = document.getElementById("evTitle").value.replace(/\s*\n\s*/g, " ").trim();
  if (!title) { toast("Give the event a title"); return; }
  const activeCat = document.querySelector("#evCats .cat-pill.active");
  const category = activeCat ? activeCat.dataset.cat : "c1";
  const allDay = document.getElementById("evAllDay").checked;
  const reminders = sheetReminders.map(asReminder).filter(r => r.minutes >= 0);
  const rep = readRepeatFromSheet();
  const ev = {
    id: editingEventId || uid(),
    title,
    category,
    date: document.getElementById("evDate").value,
    start: allDay ? 0 : parseTimeToMin(document.getElementById("evTime").value),
    end: allDay ? 0 : parseTimeToMin(document.getElementById("evEndTime").value),
    endDate: document.getElementById("evEndDate").value,
    repeat: rep.repeat,
    reminders,
    notes: document.getElementById("evNotes").value.trim(),
    location: document.getElementById("evLocation").value.trim(),
    attendees: document.getElementById("evAttendees").value.trim(),
    availability: Number(document.getElementById("evAvailability").value),
    privacy: Number(document.getElementById("evPrivacy").value),
    allDay,
  };
  if (rep.repeat === "custom") {
    ev.repeatEvery = rep.repeatEvery;
    ev.repeatUnit = rep.repeatUnit;
  }
  const untilKey = readUntilFromSheet(rep.repeat);
  const countVal = readCountFromSheet(rep.repeat);
  if (rep.repeat !== "none") {
    const mode = document.getElementById("evRepeatUntilMode");
    if (mode && mode.value === "on" && !untilKey) { toast("Pick an end date"); return; }
    if (mode && mode.value === "after" && !countVal) { toast("Pick how many times"); return; }
    if (untilKey && untilKey < ev.date) { toast("End date is before the first day"); return; }
    if (untilKey) ev.until = untilKey;
    else if (countVal) ev.count = countVal;
  }
  if (!allDay && ev.end < ev.start) ev.end += 24 * 60;

  let scope = "all";
  if (editingEventId && editingWasRepeat) {
    scope = await askRepeatScope();
    if (!scope) return;
  }
  keepSeriesStartForAll(ev, scope);

  // native: write through to the device calendar provider
  if (isNative() && bridge()) {
    try {
      const calSel = document.getElementById("evCalendar");
      ev.calendarId = (calSel && calSel.value) || state.defaultCalendarId || (state.calendars[0] || {}).id || null;
      if (!ev.calendarId || !(state.calendars || []).length) {
        // No calendar chosen (or none loaded): refresh once, then take the first writable one.
        await nativeLoadEvents();
        ev.calendarId = (calSel && calSel.value) || state.defaultCalendarId || ((state.calendars || []).find(c => c.canWrite !== false) || {}).id || null;
      }
      if (!ev.calendarId) {
        throw new Error("There is no calendar to save into. Open Calendars, add one, then save again.");
      }
      ev.color = null;
      ev.native = true;
      const n = localToNative(ev);
      const origEv = state.events.find(e => e.id === ev.id);
      if (origEv && !eventWritable(origEv)) {
        throw new Error("This event is on a read-only calendar, so the edit was not saved. Pick a calendar you can write to.");
      }
      if (ev.id && state.events.some(e => e.id === ev.id)) {
        n.scope = scope;
        n.instanceStartMs = editingInstMs;
        const r = await bridge().updateEvent(n);
        if (r && (r.rows === 0 || r.rows === "0")) {
          throw new Error("That calendar is read-only, so the edit was not saved.");
        }
      } else {
        const res = await bridge().insertEvent(n);
        ev.id = res.id ? "n" + res.id : ev.id;
      }
      await nativeLoadEvents();
      const afterSave = state.events.find(e => e.id === ev.id);
      if (afterSave && String(afterSave.title) !== String(ev.title)) {
        throw new Error("The calendar kept the old title - the edit did not stick.");
      }
      hideSheet("eventSheet");
      rerender();
      toast("Saved to calendar");
      return;
    } catch (e) {
      console.error(e);
      // The calendar refused it. Keep the event so it isn't silently gone, and say where it is.
      ev.localOnly = true;
      if (editingEventId) {
        const orig = state.events.find(x => x.id === editingEventId);
        if (orig) applyLocalSave(orig, ev, scope, editingInstKey);
        else state.events.push(ev);
      } else {
        state.events.push(ev);
      }
      save();
      hideSheet("eventSheet");
      rerender();
      toast("Not saved to your calendar. Kept on this phone: tap Retry at the top. " + (e.message || ""), 5000);
      return;
    }
  }

  if (editingEventId) {
    const orig = state.events.find(e => e.id === editingEventId);
    if (orig) applyLocalSave(orig, ev, scope, editingInstKey);
    else state.events.push(ev);
  } else {
    state.events.push(ev);
  }
  save();
  hideSheet("eventSheet");
  rerender();
  toast("Saved");
}

/* ---------- event details (BC2 style: tap event → details) ---------- */
let detailEvent = null;


/* A calendar can be present and still refuse writes - holiday feeds, shared Google calendars, work
   accounts without write access. The provider answers 0 rows, so say it up front instead of toasting
   "Saved" over nothing. */
function calFor(ev) {
  return (state.calendars || []).find(c => String(c.id) === String(ev && ev.calendarId)) || null;
}
function eventWritable(ev) {
  if (!ev) return true;
  if (ev.readOnly) return false;
  const c = calFor(ev);
  if (c && c.canWrite === false) return false;
  return true;
}

function openEventDetails(ev) {
  detailEvent = ev;
  const d = parseDayKey(ev._instDate || ev.date); // recurring instances show the tapped day, not the series start
  const calName = (ev.calendarId && state.calendars.length)
    ? ((state.calendars.find(c => String(c.id) === String(ev.calendarId)) || {}).name || "Calendar")
    : ((catById(ev.category) || {}).name || "Calendar");
  const timeLabel = ev.allDay ? "All day" : (fmtTime(ev.start) + " – " + fmtTime((ev.end != null && ev.end !== undefined) ? ev.end : ev.start + 60));
  let html = `<div class="detail-body">
    <div class="detail-main">${escapeHtml(ev.title)}</div>
    <div class="detail-time">${timeLabel}</div>
    <div class="detail-date">${DOW[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}${ev.endDate && ev.endDate !== ev.date ? " – " + ev.endDate : ""}</div>
    <div class="detail-cal"><i style="background:${evColor(ev)}"></i>${escapeHtml(calName)}</div>`;
  if (ev.location) html += `<div class="detail-line"><span class="k">Location</span><span>${escapeHtml(ev.location)}</span></div>`;
  if (ev.notes) html += `<div class="detail-line"><span class="k">Description</span><span>${escapeHtml(ev.notes)}</span></div>`;
  if (ev.repeat && ev.repeat !== "none") html += `<div class="detail-line"><span class="k">Repeat</span><span>${repeatDetail(ev)}</span></div>`;
  const rems = (ev.reminders || (ev.reminder != null ? [ev.reminder] : [])).map(asReminder).filter(r => r.minutes >= 0);
  if (rems.length) html += `<div class="detail-line"><span class="k">Reminder</span><span>${rems.map(remLabel).join(", ")}</span></div>`;
  if (ev.attendees) html += `<div class="detail-line"><span class="k">Attendees</span><span>${escapeHtml(ev.attendees)}</span></div>`;
  if (ev.localOnly) html += `<div class="detail-line"><span class="k">Status</span><span>Not saved to your calendar yet. Use Retry at the top of the main screen.</span></div>`;
  html += `</div>`;
  if (!eventWritable(ev)) {
    html += '<div class="detail-line"><span class="k">Calendar</span><span>Read-only - this event cannot be edited here.</span></div>';
    document.getElementById("detailBody").innerHTML = html;
    const ed = document.getElementById("detailEdit");
    if (ed) ed.style.display = "none";
    showSheet("detailSheet");
    return;
  }
  const edBtn = document.getElementById("detailEdit");
  if (edBtn) edBtn.style.display = "";
  document.getElementById("detailBody").innerHTML = html;
  showSheet("detailSheet");
}

/* ---------- task sheet ---------- */
function openTaskSheet(t) {
  editingTaskId = t ? t.id : null;
  document.getElementById("taskSheetTitle").textContent = t ? "Edit task" : "New task";
  document.getElementById("taskDelete").style.display = t ? "inline-flex" : "none";
  document.getElementById("tkTitle").value = t ? t.title : "";
  document.getElementById("tkDue").value = t && t.due ? t.due : "";
  const sel = document.getElementById("tkCat");
  sel.innerHTML = state.cats.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("");
  sel.value = t ? (t.category || "c1") : "c1";
  showSheet("taskSheet");
}

function saveTaskSheet() {
  const title = document.getElementById("tkTitle").value.trim();
  if (!title) { toast("Give the task a title"); return; }
  const t = {
    id: editingTaskId || uid(),
    title,
    due: document.getElementById("tkDue").value || "",
    category: document.getElementById("tkCat").value,
    done: editingTaskId ? (state.tasks.find(x => x.id === editingTaskId) || {}).done || false : false,
  };
  if (editingTaskId) {
    const i = state.tasks.findIndex(x => x.id === editingTaskId);
    if (i >= 0) state.tasks[i] = t;
  } else {
    state.tasks.push(t);
  }
  save();
  hideSheet("taskSheet");
  rerender();
  toast("Saved");
}

/* ---------- categories manager ---------- */
function renderCatManager() {
  const box = document.getElementById("catManage");
  let html = "";
  for (const c of state.cats) {
    html += `<div class="cm-row">
      <input type="color" value="${c.color}" data-id="${c.id}" data-field="color">
      <input type="text" value="${escapeHtml(c.name)}" data-id="${c.id}" data-field="name">
      <button class="cm-del" data-id="${c.id}" ${state.cats.length <= 1 ? "disabled style='opacity:.3'" : ""}>✕</button></div>`;
  }
  box.innerHTML = html;
}

/* ---------- sheets ---------- */
function showSheet(id) { closeDrawer(); document.getElementById(id).classList.add("show"); document.getElementById("overlay").classList.add("show"); }
function hideSheet(id) { document.getElementById(id).classList.remove("show"); if (!document.querySelector(".sheet.show")) document.getElementById("overlay").classList.remove("show"); }
function closeAllSheets() { hideDayPopup(); document.querySelectorAll(".sheet").forEach(s => s.classList.remove("show")); document.getElementById("overlay").classList.remove("show"); }

/* ---------- drawer ---------- */
function openDrawer() { closeAllSheets(); document.getElementById("drawer").classList.add("open"); document.getElementById("overlay").classList.add("show"); }
function closeDrawer() { document.getElementById("drawer").classList.remove("open"); if (!document.querySelector(".sheet.show")) document.getElementById("overlay").classList.remove("show"); }

/* ---------- toast ---------- */
let toastTimer = null;
function toast(msg, ms) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), ms || 1800);
}

/* ---------- misc ---------- */
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
/* Events a failed calendar write left on the phone: say so on the main screen with a Retry button,
   so nothing is lost silently (Captain, 2026-11-18: "It didn't even save as an upcoming event"). */
function unsavedEvents() { return (state.events || []).filter(ev => ev && ev.localOnly); }
function updateUnsavedBar() {
  const bar = document.getElementById("unsavedBar");
  if (!bar) return;
  const n = unsavedEvents().length;
  bar.hidden = !n || !isNative();
  const txt = document.getElementById("unsavedText");
  if (txt) txt.textContent = n === 1 ? "1 event is not saved to your calendar yet" : n + " events are not saved to your calendar yet";
}
let retryBusy = false;
async function retryUnsavedEvents() {
  if (retryBusy || !isNative() || !bridge()) return;
  const held = unsavedEvents();
  if (!held.length) { updateUnsavedBar(); return; }
  retryBusy = true;
  let ok = 0, failed = 0, lastErr = "";
  try {
    for (const ev of held) {
      try {
        if (!ev.calendarId) {
          await nativeLoadEvents();
          ev.calendarId = state.defaultCalendarId || ((state.calendars || []).find(c => c.canWrite !== false) || {}).id || null;
        }
        if (!ev.calendarId) throw new Error("There is no calendar to save into.");
        const wasNativeId = /^n\d+$/.test(String(ev.id));
        const n = localToNative(ev);
        if (wasNativeId) {
          n.scope = "all";
          const r = await bridge().updateEvent(n);
          if (r && (r.rows === 0 || r.rows === "0")) throw new Error("That calendar is read-only.");
        } else {
          await bridge().insertEvent(n);
        }
        state.events = state.events.filter(x => x !== ev);
        ok++;
      } catch (e) {
        console.error(e);
        failed++;
        lastErr = (e && e.message) || "error";
      }
    }
    save();
    await nativeLoadEvents();
    save();
  } finally { retryBusy = false; }
  rerender();
  toast(failed ? ("Still not saved: " + lastErr) : (ok === 1 ? "Saved to calendar" : ok + " events saved to calendar"));
}

function rerender() {
  updateUnsavedBar();
  const renderers = { month: renderMonth, week: renderWeek, day: renderDay, agenda: renderAgenda, year: renderYear, tasks: renderTasks, search: () => renderSearch(document.getElementById("searchInput").value) };
  (renderers[view] || renderMonth)();
}
async function deleteEventById(id, hintEv) {
  const ev = hintEv || state.events.find(e => e.id === id) || detailEvent;
  const instKey = (ev && ev._instDate) ? fmtDayKey(ev._instDate) : ((ev && ev.date) || editingInstKey);
  const instMs = (ev && ev._beginMs) || editingInstMs || occurrenceMs(ev, instKey);
  let scope = "all";
  if (await eventIsRepeating(ev)) {
    scope = await askRepeatScope("Delete which events?");
    if (!scope) return false;
  } else if (!(await askConfirmDelete(ev, instKey))) {
    return false;
  }
  if (isNative() && bridge()) {
    try {
      if (ev && ev.native) {
        const n = localToNative(ev);
        if (n.id) await bridge().deleteEvent({ id: n.id, scope, instanceStartMs: instMs });
        await nativeLoadEvents();
        rerender();
        toast("Event deleted");
        return true;
      }
    } catch (e) {
      console.error(e);
        toast("Delete failed: " + (e.message || "error"));
        return false;
    }
  }
  const orig = state.events.find(e => e.id === id);
  if (orig) applyLocalDelete(orig, scope, instKey);
  else state.events = state.events.filter(e => e.id !== id);
  save(); rerender(); toast("Event deleted");
  return true;
}

/* ---------- events ---------- */
function bindEvents() {
  // tabs
  document.querySelectorAll("#tabs button").forEach(b => b.addEventListener("click", () => switchView(b.dataset.view)));
  // top bar
  document.getElementById("menuBtn").addEventListener("click", openDrawer);
  document.getElementById("todayBtn").addEventListener("click", toggleTheme);
  document.getElementById("topTitle").addEventListener("click", () => { hideDayPopup(); goToToday(); rerender(); });
  // BC2-style prev/next navigation (steps by view unit)
  const navStep = (dir) => {
    hideDayPopup();
    const vv = document.querySelector(".view.active");
    if (vv) { vv.classList.remove("anim-r", "anim-l"); void vv.offsetWidth; vv.classList.add(dir < 0 ? "anim-l" : "anim-r"); }
    if (view === "month") cursor = stepMonth(dir);
    else if (view === "week") cursor = addDays(cursor, dir * 7);
    else if (view === "day") cursor = addDays(cursor, dir);
    else if (view === "agenda") cursor = addDays(cursor, dir * 7);
    else if (view === "year") cursor = new Date(cursor.getFullYear() + dir, 0, 1);
    else return;
    selectedDate = new Date(cursor);
    rerender();
  };
  document.getElementById("prevBtn").addEventListener("click", () => navStep(-1));
  document.getElementById("nextBtn").addEventListener("click", () => navStep(1));
  document.getElementById("searchBtn").addEventListener("click", () => switchView("search"));
  // FAB
  document.getElementById("fab").addEventListener("click", () => {
    if (view === "tasks") openTaskSheet(null);
    else openEventSheet(null);
  });
  const unsavedRetry = document.getElementById("unsavedRetry");
  if (unsavedRetry) unsavedRetry.addEventListener("click", retryUnsavedEvents);
  const monthDock = document.getElementById("monthDock");
  if (monthDock) monthDock.addEventListener("click", (e) => {
    e.stopPropagation();
    if (isDayPopOpen()) { hideDayPopup(); rerender(); return; }
    openDayPopup(selectedDate || new Date());
    rerender();
  });
  // month grid clicks — Business Calendar: compact card on the cell; double-tap → day view
  document.getElementById("monthGrid").addEventListener("click", (e) => {
    const d = dayFromMonthClick(e);
    if (!d) return;
    // Captain's order (2026-11-17): month tap shows that day's events as a dropdown first.
    // Tapping one of those events opens the day list screen (openDayFromPopup).
    // Captain, 2026-11-28: tapping the SAME day again closes the listing and gives the
    // full calendar back. Any other day switches the popup to that day.
    const tappedSame = dayPopDate && fmtDayKey(dayPopDate) === fmtDayKey(d) && isDayPopOpen();
    lastDayTap = { key: fmtDayKey(d), t: Date.now() };
    if (tappedSame) {
      hideDayPopup();
    } else {
      openDayPopup(d);
    }
    rerender();
  });
  // Captain, 2026-11-19: the X is gone. The header and the grab handle at the top are the way out —
  // tap anywhere up there and the sheet closes. The plus keeps its own tap.
  const daySheetEl = document.getElementById("daySheet");
  const daySheetClose = (e) => {
    if (e && e.target && e.target.closest("button")) return;
    hideSheet("daySheet");
    rerender();
  };
  if (daySheetEl) {
    const head = daySheetEl.querySelector(".sheet-title");
    const grab = daySheetEl.querySelector(".grab");
    if (head) head.addEventListener("click", daySheetClose);
    if (grab) grab.addEventListener("click", daySheetClose);
  }
  const daySheetAddBtn = document.getElementById("daySheetAdd");
  if (daySheetAddBtn) daySheetAddBtn.addEventListener("click", () => {
    const d = daySheetDate || selectedDate;
    selectedDate = new Date(d);
    hideSheet("daySheet");
    openEventSheet(null);
  });
  document.getElementById("dayPopList").addEventListener("click", (e) => {
    e.stopPropagation();
    if (!dayPopDate) return;
    if (!e.target.closest("[data-id]") && !e.target.closest("[data-open-day]")) return;
    openDayFromPopup();
  });
  document.addEventListener("click", (e) => {
    if (!isDayPopOpen()) return;
    if (Date.now() - lastDayTap.t < 80) return;
    if (e.target.closest("#dayPop")) return;
    if (e.target.closest("#monthGrid")) return;
    hideDayPopup();
    if (view === "month") rerender();
  });
  // calendar chips (Calendars sheet — toggle visibility)
  // add-new-calendar (native only): toggle form, create via bridge
  const addToggle = document.getElementById("calAddToggle");
  const addRow = document.getElementById("calAddRow");
  const addGoogle = document.getElementById("calAddGoogle");
  if (addToggle) addToggle.addEventListener("click", () => {
    addRow.style.display = addRow.style.display === "none" ? "flex" : "none";
    if (addRow.style.display === "flex") fillCalAccountSelect();
  });
  if (addGoogle) addGoogle.addEventListener("click", async () => {
    if (!bridge()) { toast("Open this on the phone"); return; }
    try {
      const before = googleCalKeys();
      await bridge().addGoogleAccount();
      await nativeLoadEvents();
      if (googleCalKeys() !== before) {
        toast("When the account is on the phone, its calendars show up here");
      }
      renderCalChips();
      rerender();
    } catch (e) {
      toast("Couldn't open Google accounts");
    }
  });
  const addBtn = document.getElementById("calAddBtn");
  if (addBtn) addBtn.addEventListener("click", async () => {
    const name = (document.getElementById("calAddName").value || "").trim();
    if (!name) { toast("Give the calendar a name"); return; }
    const color = parseInt(document.getElementById("calAddColor").value.slice(1), 16) | 0;
    try {
      const created = await bridge().createCalendar({ name, color, ...readNewCalAccount() });
      addRow.style.display = "none";
      document.getElementById("calAddName").value = "";
      await nativeLoadEvents();
      // auto-add the new calendar so it shows up immediately
      const newId = (created && (created.id || created.calendarId)) ||
        (state.calendars.find(c => c.name === name) || {}).id;
      if (newId != null) { selectedCals.add(String(newId)); saveSelectedCals(); }
      renderCalChips();
      rerender();
      toast("Calendar created");
    } catch (e) {
      toast("Couldn't create that calendar");
    }
  });
  document.getElementById("calChips").addEventListener("click", (e) => {
    const row = e.target.closest(".cal-row"); if (!row) return;
    const id = row.dataset.id;
    const act = row.dataset.act;
    if (act === "add") addSelectedCal(id);
    else if (act === "remove") removeSelectedCal(id);
    else if (act === "toggle") { toggleHiddenCal(id); renderCalChips(); }
  });
  document.getElementById("openCalendars").addEventListener("click", () => {
    closeDrawer();
    renderCalChips();
    showSheet("calSheet");
  });
  document.getElementById("calClose").addEventListener("click", () => hideSheet("calSheet"));
  // week head / cells
  document.getElementById("weekHead").addEventListener("click", (e) => {
    const h = e.target.closest(".day-h"); if (!h) return;
    cursor = parseDayKey(h.dataset.key); selectedDate = new Date(cursor);
    switchView("day");
  });
  // week all-day row: tap an all-day bar to open details (parity with day view)
  document.getElementById("allDayRow").addEventListener("click", (e) => {
    const bar = e.target.closest(".ev-bar"); if (!bar) return;
    openWeekDayList(bar);
  });
  document.getElementById("weekScroll").addEventListener("click", (e) => {
    const ev = e.target.closest(".week-ev");
    if (ev) {
      // Business Calendar: tapping an event shows that day's list first.
      openWeekDayList(ev);
      return;
    }
    const cell = e.target.closest(".week-cell"); if (!cell) return;
    selectedDate = parseDayKey(cell.dataset.key); cursor = new Date(selectedDate);
    const hour = Number(cell.dataset.hour);
    openEventSheet(null, { startMin: Number.isFinite(hour) ? hour * 60 : undefined });
  });
  // day view: the list. A row opens that event's details over it.
  document.getElementById("dayScroll").addEventListener("click", (e) => {
    const row = e.target.closest(".day-sheet-row");
    if (!row) return;
    const ev = listedHits.day[Number(row.getAttribute("data-hit"))];
    if (ev) openEventDetails(ev);
  });
  // agenda / search items
  document.getElementById("agendaList").addEventListener("click", (e) => {
    const item = e.target.closest(".ag-item"); if (!item) return;
    e.stopPropagation();
    openListedEvent(item, "agenda");
  });
  document.getElementById("agendaList").addEventListener("pointerup", (e) => {
    const item = e.target.closest(".ag-item"); if (!item) return;
    e.preventDefault();
    e.stopPropagation();
    openListedEvent(item, "agenda");
  }, { passive: false });
  document.getElementById("searchResults").addEventListener("click", (e) => {
    const item = e.target.closest(".ag-item");
    if (item) {
      e.stopPropagation();
      openListedEvent(item, "search");
      return;
    }
    const tgl = e.target.closest("[data-act=toggle]");
    if (tgl) {
      const item2 = tgl.closest(".task-item");
      const t = state.tasks.find(x => x.id === item2.dataset.id);
      if (t) { t.done = !t.done; save(); renderSearch(document.getElementById("searchInput").value); }
    }
  });
  document.getElementById("searchResults").addEventListener("pointerup", (e) => {
    const item = e.target.closest(".ag-item");
    if (!item) return;
    e.preventDefault();
    e.stopPropagation();
    openListedEvent(item, "search");
  }, { passive: false });
  // year grid
  document.getElementById("yearGrid").addEventListener("click", (e) => {
    const ym = e.target.closest(".year-month"); if (!ym) return;
    cursor = new Date(Number(ym.dataset.y), Number(ym.dataset.m), 1);
    selectedDate = new Date(cursor);
    switchView("month");
  });
  // tasks list
  document.getElementById("taskList").addEventListener("click", (e) => {
    const tgl = e.target.closest("[data-act=toggle]");
    const item = e.target.closest(".task-item");
    if (!item) return;
    const t = state.tasks.find(x => x.id === item.dataset.id);
    if (!t) return;
    if (tgl) { t.done = !t.done; save(); renderTasks(); return; }
    openTaskSheet(t);
  });
  // event sheet
  document.getElementById("evCats").addEventListener("click", (e) => {
    const pill = e.target.closest(".cat-pill"); if (!pill) return;
    document.querySelectorAll("#evCats .cat-pill").forEach(p => p.classList.remove("active"));
    pill.classList.add("active");
  });
  document.getElementById("evAllDay").addEventListener("change", syncAllDayUI);
  ["evDate", "evTime", "evEndDate", "evEndTime"].forEach(id => {
    const el = document.getElementById(id);
    const onPick = () => setTimeout(() => {
      if (id === "evDate" || id === "evTime") shiftEndWithStart();
      refreshDtText();
    });
    el.addEventListener("input", onPick);
    el.addEventListener("change", onPick);
  });
  document.getElementById("eventCancel").addEventListener("click", () => { if (scopeWait) finishScope(null); hideSheet("eventSheet"); });
  document.getElementById("eventSave").addEventListener("click", saveEventSheet);
  document.getElementById("eventDelete").addEventListener("click", async () => {
    if (editingEventId && await deleteEventById(editingEventId)) hideSheet("eventSheet");
  });
  document.getElementById("evRepeat").addEventListener("change", syncRepeatCustomUI);
  const untilMode = document.getElementById("evRepeatUntilMode");
  if (untilMode) untilMode.addEventListener("change", syncRepeatCustomUI);
  const scopeSheet = document.getElementById("scopeSheet");
  if (scopeSheet) scopeSheet.addEventListener("click", (e) => {
    const opt = e.target.closest("[data-scope]");
    if (opt) finishScope(opt.dataset.scope);
  });
  const scopeCancel = document.getElementById("scopeCancel");
  if (scopeCancel) scopeCancel.addEventListener("click", () => finishScope(null));
  const confirmOk = document.getElementById("confirmOk");
  if (confirmOk) confirmOk.addEventListener("click", () => finishScope(true));
  const confirmCancel = document.getElementById("confirmCancel");
  if (confirmCancel) confirmCancel.addEventListener("click", () => finishScope(null));
  // reminder rows (multi-reminder, BC2 style)
  document.getElementById("evReminders").addEventListener("change", (e) => {
    const sel = e.target.closest("select[data-ridx]"); if (!sel) return;
    const i = Number(sel.dataset.ridx);
    const cur = asReminder(sheetReminders[i]);
    const row = sel.closest(".rem-row");
    if (sel.classList.contains("rem-how")) {
      cur.method = sel.value === "email" ? "email" : "alert";
      sheetReminders[i] = cur;
      return;
    }
    if (sel.classList.contains("rem-unit")) {
      const amt = row && row.querySelector(".rem-amt");
      cur.minutes = joinCustomMinutes(amt && amt.value, sel.value);
      sheetReminders[i] = cur;
      return;
    }
    if (sel.value === "custom") {
      cur.custom = true;
      if (!(cur.minutes > 0)) cur.minutes = 15;
      sheetReminders[i] = cur;
      renderReminderRows();
      return;
    }
    cur.custom = false;
    cur.minutes = Number(sel.value);
    sheetReminders[i] = cur;
    renderReminderRows();
  });
  document.getElementById("evReminders").addEventListener("input", (e) => {
    const amt = e.target.closest(".rem-amt"); if (!amt || amt.value === "") return;
    const i = Number(amt.dataset.ridx);
    const row = amt.closest(".rem-row");
    const unit = row && row.querySelector(".rem-unit");
    const cur = asReminder(sheetReminders[i]);
    cur.minutes = joinCustomMinutes(amt.value, unit && unit.value);
    sheetReminders[i] = cur;
  });
  document.getElementById("evReminders").addEventListener("click", (e) => {
    const btn = e.target.closest(".rem-del"); if (!btn) return;
    sheetReminders.splice(Number(btn.dataset.ridx), 1);
    if (!sheetReminders.length) sheetReminders = [defaultReminder()];
    renderReminderRows();
  });
  document.getElementById("evAddReminder").addEventListener("click", () => {
    const last = asReminder(sheetReminders[sheetReminders.length - 1] || defaultReminder());
    sheetReminders.push(last.minutes < 0 ? { minutes: 15, method: last.method || "alert" } : Object.assign({}, last));
    renderReminderRows();
  });
  // event details sheet
  document.getElementById("detailEdit").addEventListener("click", () => {
    hideSheet("detailSheet");
    if (detailEvent) openEventSheet(detailEvent);
  });
  document.getElementById("detailDelete").addEventListener("click", async () => {
    if (!detailEvent) return;
    if (await deleteEventById(detailEvent.id, detailEvent)) hideSheet("detailSheet");
  });
  document.getElementById("detailShare").addEventListener("click", async () => {
    if (!detailEvent) return;
    const ev = detailEvent;
    const d = parseDayKey(ev.date);
    const txt = `${ev.title} — ${ev.allDay ? "All day" : fmtTime(ev.start) + " – " + fmtTime(ev.end != null ? ev.end : ev.start + 60)}, ${DOW[d.getDay()]} ${MONTHS[d.getMonth()]} ${d.getDate()}${ev.location ? ", " + ev.location : ""}`;
    try {
      if (navigator.share) await navigator.share({ text: txt });
      else if (navigator.clipboard) { await navigator.clipboard.writeText(txt); toast("Copied"); }
      else toast("Share not supported");
    } catch (e) { /* user cancelled */ }
  });
  document.getElementById("detailClose").addEventListener("click", () => hideSheet("detailSheet"));
  // go-to-date
  document.getElementById("goToDate").addEventListener("click", () => {
    closeDrawer();
    document.getElementById("goDate").value = fmtDayKey(cursor);
    showSheet("goSheet");
  });
  document.getElementById("goDone").addEventListener("click", () => {
    const v = document.getElementById("goDate").value;
    if (v) { landOnDate(parseDayKey(v)); rerender(); }
    hideSheet("goSheet");
  });
  document.getElementById("goCancel").addEventListener("click", () => hideSheet("goSheet"));
  document.getElementById("goClose").addEventListener("click", () => hideSheet("goSheet"));
  // sync now
  document.getElementById("syncNow").addEventListener("click", async () => {
    closeDrawer();
    if (isNative() && bridge()) {
      const ok = await nativeLoadEvents();
      rerender();
      toast(ok ? "Synced" : "Couldn't read the phone calendars");
    }
    else toast("Offline — nothing to sync");
  });
  // buy me a coffee (opens real browser via _system on native, new tab on web)
  document.getElementById("buyCoffee").addEventListener("click", () => {
    closeDrawer();
    window.open(BMC_URL, "_system");
  });
  document.getElementById("removeAds").addEventListener("click", () => {
    closeDrawer();
    if (!window.BillingManager) { toast("Available in the Play Store version"); return; }
    BillingManager.purchase(r => {
      if (r && r.purchased) { toast("Ads removed — thank you!"); updateAdsItem(); }
      else if (r && r.available === false) toast("Available in the Play Store version");
      else if (r && r.launched === false) toast("Purchase not available right now");
    });
  });
  // task sheet
  document.getElementById("taskCancel").addEventListener("click", () => hideSheet("taskSheet"));
  document.getElementById("taskSave").addEventListener("click", saveTaskSheet);
  document.getElementById("taskDelete").addEventListener("click", () => {
    if (editingTaskId) {
      state.tasks = state.tasks.filter(t => t.id !== editingTaskId);
      save(); hideSheet("taskSheet"); rerender(); toast("Task deleted");
    }
  });
  // categories sheet
  document.getElementById("manageCats").addEventListener("click", () => { renderCatManager(); showSheet("catsSheet"); });
  document.getElementById("catsClose").addEventListener("click", () => hideSheet("catsSheet"));
  document.getElementById("catDone").addEventListener("click", () => { save(); hideSheet("catsSheet"); rerender(); });
  document.getElementById("catAdd").addEventListener("click", () => {
    state.cats.push({ id: uid(), name: "New", color: "#1a73e8" });
    renderCatManager();
  });
  document.getElementById("catManage").addEventListener("input", (e) => {
    const el = e.target; const c = state.cats.find(x => x.id === el.dataset.id); if (!c) return;
    if (el.dataset.field === "color") c.color = el.value;
    if (el.dataset.field === "name") c.name = el.value;
  });
  document.getElementById("catManage").addEventListener("click", (e) => {
    const btn = e.target.closest(".cm-del"); if (!btn) return;
    if (state.cats.length <= 1) return;
    const id = btn.dataset.id;
    state.cats = state.cats.filter(c => c.id !== id);
    const fallback = state.cats[0].id;
    state.events.forEach(ev => { if (ev.category === id) ev.category = fallback; });
    state.tasks.forEach(t => { if (t.category === id) t.category = fallback; });
    renderCatManager();
  });
  // settings
  document.getElementById("openSettings").addEventListener("click", () => {
    document.getElementById("setStartView").value = state.settings.startView;
    document.getElementById("setWeekStart").value = String(state.settings.weekStart);
    document.getElementById("setWeekNums").classList.toggle("on", state.settings.weekNums);
    document.getElementById("setTime24").classList.toggle("on", state.settings.time24);
    document.getElementById("setShowWeekend").classList.toggle("on", state.settings.showWeekend);
    document.getElementById("setCompact").classList.toggle("on", state.settings.compact);
    document.getElementById("setDefStart").value = String(state.settings.defStart != null ? state.settings.defStart : 1080);
    document.getElementById("setDefDur").value = String(state.settings.defDur);
    fillDefRemPicker();
    document.getElementById("setDark").classList.toggle("on", state.settings.dark);
    document.getElementById("setLook").value = state.settings.look === "boring" ? "boring" : "riah";
    document.getElementById("setShowDone").classList.toggle("on", state.settings.showDone);
    showSheet("settingsSheet");
  });
  document.getElementById("settingsClose").addEventListener("click", () => hideSheet("settingsSheet"));
  document.getElementById("settingsDone").addEventListener("click", () => {
    const newView = document.getElementById("setStartView").value;
    const viewChanged = newView !== state.settings.startView || newView !== view;
    state.settings.startView = newView;
    state.settings.weekStart = Number(document.getElementById("setWeekStart").value);
    state.settings.defStart = Number(document.getElementById("setDefStart").value);
    state.settings.defDur = Number(document.getElementById("setDefDur").value);
    state.settings.defRem = readDefRemPicker();
    applyTheme();
    if (view === "month" && sameDay(selectedDate, new Date())) cursor = monthViewCursor(new Date());
    save(); hideSheet("settingsSheet");
    if (viewChanged) switchView(newView); else rerender();
  });
  document.getElementById("setWeekNums").addEventListener("click", () => { state.settings.weekNums = !state.settings.weekNums; document.getElementById("setWeekNums").classList.toggle("on", state.settings.weekNums); });
  document.getElementById("setTime24").addEventListener("click", () => { state.settings.time24 = !state.settings.time24; document.getElementById("setTime24").classList.toggle("on", state.settings.time24); });
  document.getElementById("setShowWeekend").addEventListener("click", () => { state.settings.showWeekend = !state.settings.showWeekend; document.getElementById("setShowWeekend").classList.toggle("on", state.settings.showWeekend); });
  document.getElementById("setCompact").addEventListener("click", () => { state.settings.compact = !state.settings.compact; document.getElementById("setCompact").classList.toggle("on", state.settings.compact); applyTheme(); });
  document.getElementById("setDark").addEventListener("click", () => { state.settings.dark = !state.settings.dark; document.getElementById("setDark").classList.toggle("on", state.settings.dark); applyTheme(); });
  document.getElementById("setLook").addEventListener("change", e => { state.settings.look = e.target.value === "boring" ? "boring" : "riah"; applyTheme(); save(); });
  document.getElementById("setShowDone").addEventListener("click", () => { state.settings.showDone = !state.settings.showDone; document.getElementById("setShowDone").classList.toggle("on", state.settings.showDone); });
  document.getElementById("setDefRem").addEventListener("change", () => {
    const custom = document.getElementById("setDefRem").value === "custom";
    document.getElementById("setDefRemCustom").style.display = custom ? "" : "none";
  });
  // drawer
  document.querySelectorAll(".drawer .d-item[data-go]").forEach(el => el.addEventListener("click", () => switchView(el.dataset.go)));
  // overlay closes everything (sheets AND drawer)
  document.getElementById("overlay").addEventListener("click", () => {
    if (Date.now() - listedOpenAt < 600) return;
    if (scopeWait) { finishScope(null); return; }
    closeAllSheets(); closeDrawer();
  });
  // search
  document.getElementById("searchInput").addEventListener("input", (e) => renderSearch(e.target.value));
  document.getElementById("searchClose").addEventListener("click", () => switchView("month"));
  // swipe navigation on month grid (left/right = next/prev month)
  let touchX = null;
  const monthGrid = document.getElementById("monthGrid");
  monthGrid.addEventListener("touchstart", (e) => { touchX = e.touches[0].clientX; }, { passive: true });
  monthGrid.addEventListener("touchend", (e) => {
    if (touchX === null) return;
    const dx = e.changedTouches[0].clientX - touchX;
    if (Math.abs(dx) > 60) {
      hideDayPopup();
      cursor = stepMonth(dx < 0 ? 1 : -1);
      selectedDate = new Date(cursor);
      renderMonth();
    }
    touchX = null;
  }, { passive: true });
}

/* ---------- init ---------- */
function bootMixpanel(app, screenName) {
  function go() {
    if (!window.RiahMixpanel) return;
    window.RiahMixpanel.init(app);
    if (screenName) window.RiahMixpanel.screen(screenName);
  }
  if (window.RiahMixpanel) { go(); return; }
  var s = document.createElement("script");
  s.src = "mixpanel-client.js";
  s.onload = go;
  document.head.appendChild(s);
}
/* ---------- keypad time picker, like Business Calendar (no round clock) ---------- */
const tp = { input: null, d: ["0", "9", "0", "0"], pm: false, slot: 0 };
function tpIs24() { return !!state.settings.time24; }
function tpSet(hh, mm) {
  tp.pm = hh >= 12;
  const shown = tpIs24() ? hh : (hh % 12 || 12);
  tp.d = (String(shown).padStart(2, "0") + String(mm).padStart(2, "0")).split("");
}
function tpValue() {
  let hh = Number(tp.d[0] + tp.d[1]);
  const mm = Math.min(59, Number(tp.d[2] + tp.d[3]));
  if (tpIs24()) hh = Math.min(23, hh);
  else hh = (Math.min(12, Math.max(1, hh)) % 12) + (tp.pm ? 12 : 0);
  return { hh, mm };
}
function tpRender() {
  const s = i => `<button type="button" class="tp-slot${tp.slot === i ? " cur" : ""}" data-s="${i}">${tp.d[i]}</button>`;
  document.getElementById("tpDisp").innerHTML = s(0) + s(1) + '<span class="tp-colon">:</span>' + s(2) + s(3)
    + (tpIs24() ? "" : `<button type="button" class="tp-ampm" data-ampm="1">${tp.pm ? "PM" : "AM"}</button>`);
}
function tpDigit(key) {
  const n = Number(key), d = tp.d, is24 = tpIs24();
  if (tp.slot === 0) {
    if (n > (is24 ? 2 : 1)) { d[0] = "0"; d[1] = key; tp.slot = 2; }
    else {
      d[0] = key; tp.slot = 1;
      const hh = Number(d[0] + d[1]);
      if (is24 ? hh > 23 : (hh > 12 || hh === 0)) d[1] = is24 || key === "1" ? "0" : "1";
    }
  } else if (tp.slot === 1) {
    const hh = Number(d[0] + key);
    if (is24 ? hh > 23 : (hh > 12 || hh === 0)) return;
    d[1] = key; tp.slot = 2;
  } else if (tp.slot === 2) {
    if (n > 5) { d[2] = "0"; d[3] = key; tp.slot = 0; }
    else { d[2] = key; tp.slot = 3; }
  } else { d[3] = key; tp.slot = 0; }
  tpRender();
}
function tpIsOpen() { return document.getElementById("tpWrap").classList.contains("show"); }
function openTimePicker(input) {
  if (!input || input.disabled) return;
  tp.input = input;
  const parts = String(input.value || "18:00").split(":").map(Number);
  tpSet(parts[0] || 0, parts[1] || 0);
  tp.slot = 0;
  document.getElementById("tpTitle").textContent = input.id === "evEndTime" ? "End time" : "Start time";
  tpRender();
  document.getElementById("tpWrap").classList.add("show");
}
function closeTimePicker(apply) {
  const input = tp.input;
  document.getElementById("tpWrap").classList.remove("show");
  tp.input = null;
  if (!apply || !input) return;
  const { hh, mm } = tpValue();
  input.value = String(hh).padStart(2, "0") + ":" + String(mm).padStart(2, "0");
  input.dispatchEvent(new Event("change", { bubbles: true }));
}
function bindTimePicker() {
  ["evTime", "evEndTime"].forEach(id => {
    const input = document.getElementById(id);
    if (input && input.parentElement) input.parentElement.addEventListener("click", () => openTimePicker(input));
  });
  document.getElementById("tpKeys").addEventListener("click", e => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.k != null) return tpDigit(b.dataset.k);
    if (b.dataset.q != null) { const m = b.dataset.q.padStart(2, "0"); tp.d[2] = m[0]; tp.d[3] = m[1]; tp.slot = 0; return tpRender(); }
    if (b.dataset.h != null) { const v = tpValue(); tpSet((v.hh + Number(b.dataset.h) + 24) % 24, v.mm); tp.slot = 0; return tpRender(); }
  });
  document.getElementById("tpDisp").addEventListener("click", e => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.ampm) tp.pm = !tp.pm;
    else if (b.dataset.s != null) tp.slot = Number(b.dataset.s);
    tpRender();
  });
  document.getElementById("tpOk").addEventListener("click", () => closeTimePicker(true));
  document.getElementById("tpCancel").addEventListener("click", () => closeTimePicker(false));
  document.getElementById("tpWrap").addEventListener("click", e => { if (e.target.id === "tpWrap") closeTimePicker(false); });
}

async function init() {
  load();
  applyTheme();
  bindEvents();
  bindTimePicker();
  bindTitleBox();
  window.__hermesBack = function () {
    if (tpIsOpen()) { closeTimePicker(false); return "handled"; }
    if (isDayPopOpen()) { hideDayPopup(); if (view === "month") rerender(); return "handled"; }
    if (scopeWait) { finishScope(null); return "handled"; }
    if (document.querySelector(".sheet.show")) { closeAllSheets(); return "handled"; }
    if (document.getElementById("drawer").classList.contains("open")) { closeDrawer(); return "handled"; }
    if (view !== "month") { switchView("month"); return "handled"; }
    return "none";
  };
  if (window.Capacitor && Capacitor.Plugins && Capacitor.Plugins.App) {
    Capacitor.Plugins.App.addListener("backButton", () => {
      if (tpIsOpen()) closeTimePicker(false);
      else if (isDayPopOpen()) { hideDayPopup(); if (view === "month") rerender(); }
      else if (scopeWait) finishScope(null);
      else if (document.getElementById("drawer").classList.contains("open")) closeDrawer();
      else if (document.querySelector(".sheet.show")) closeAllSheets();
      else if (view !== "month") switchView("month");
      else Capacitor.Plugins.App.exitApp();
    });
  }
  if (window.AdManager) { AdManager.init(); } // ads plumbing (no-op on web)
  if (window.BillingManager) { BillingManager.init(updateAdsItem); } // paid remove-ads (no-op on web / sideload)
  if (isNative() && bridge()) {
    // Android: pull events from the device calendar accounts (Gmail etc.)
    await nativeLoadEvents();
    if (state.calendars.length) {
      // Prefer a writable, SYNCED calendar (Google/Exchange) for new events so
      // they back up to the account and survive a phone switch. Device-local
      // calendars (account "LOCAL") are only the fallback.
      const pick = pickDefaultCalendar();
      state.defaultCalendarId = pick ? pick.id : (state.calendars[0] || {}).id;
    }
  }
  const startView = state.settings.startView || "month";
  if (startView === "month") { cursor = monthViewCursor(new Date()); renderMonth(); }
  else switchView(startView);
  bootMixpanel("riah-calendar", startView);
  if (!isNative() && "serviceWorker" in navigator && location.protocol.startsWith("http")) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
}
// pin real safe-area insets (some Android WebViews skip env() in edge-to-edge)
(function(){
  var d = document.createElement("div");
  d.style.cssText = "position:fixed;top:0;left:0;width:1px;height:env(safe-area-inset-top,0px);pointer-events:none";
  document.documentElement.appendChild(d);
  var t = d.getBoundingClientRect().height;
  var vv = window.visualViewport ? window.visualViewport.offsetTop : 0;
  d.style.top = "auto"; d.style.bottom = "0"; d.style.height = "env(safe-area-inset-bottom,0px)";
  var b = d.getBoundingClientRect().height;
  d.remove();
  // Trust env() when it reports; visualViewport.offsetTop only as a fallback —
  // on Android 15/16 forced edge-to-edge it can report garbage far larger than
  // any real inset. Cap at 32 CSS px: no sane status inset exceeds that.
  var top = t > 0 ? t : vv;
  if (top > 32) top = 32;
  if (top > 0) document.documentElement.style.setProperty("--safe-top", top + "px");
  if (b > 0) document.documentElement.style.setProperty("--safe-bottom", b + "px");
  if (typeof layoutMonthGrid === "function") layoutMonthGrid();
})();
document.addEventListener("DOMContentLoaded", init);
window.addEventListener("resize", function () {
  if (typeof layoutMonthGrid === "function") layoutMonthGrid();
});
window.addEventListener("orientationchange", function () {
  setTimeout(function () { if (typeof layoutMonthGrid === "function") layoutMonthGrid(); }, 200);
});
