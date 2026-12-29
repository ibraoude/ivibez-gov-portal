"use client";

// Accessible timesheet calendar: month grid + week view toggle.
// - Dates are YYYY-MM-DD calendar dates; "today" is passed in (Eastern, from
//   the page). Dates up to 14 days ahead are selectable for PTO/Holiday
//   entries only (badged as such); work hours can never be future-dated.
// - Keyboard: arrows move by day/week, Home/End to week start/end,
//   PageUp/PageDown by month (Shift = year), Enter/Space selects.
//   Moving with the keyboard also selects, so the entry form follows.
// - Status is never color alone: every day shows a symbol + short text
//   label, the full status is in the aria-label, and a legend spells it out.
// - 44px targets; 7 columns of minmax(0,1fr) so nothing overflows at 390px.

import { useEffect, useMemo, useRef, useState } from "react";

export type CalendarEntry = {
  id: string;
  work_date: string;
  hours: number;
  description?: string | null;
  status: string;
  entry_type?: string | null;
};

// ---- Entry types: Work / Holiday / PTO / Sick / Unpaid / Other ----
// Only PTO and Holiday may be entered ahead of time, up to 14 days out.
// Work (and Sick/Unpaid/Other) hours can never be future-dated. The same
// rule is enforced server-side by the timesheets guard trigger (0013).
export const ENTRY_TYPES = ["work", "holiday", "pto", "sick", "unpaid", "other"] as const;
export type EntryType = (typeof ENTRY_TYPES)[number];
export const FUTURE_ENTRY_TYPES: EntryType[] = ["pto", "holiday"];
export const FUTURE_ENTRY_DAYS = 14;

export const ENTRY_TYPE_META: Record<string, { label: string; short: string; symbol: string; badge: string; dot: string }> = {
  work:    { label: "Work",    short: "Work", symbol: "●", badge: "bg-blue-200 text-blue-900",     dot: "bg-blue-600" },
  holiday: { label: "Holiday", short: "Hol.", symbol: "★", badge: "bg-purple-200 text-purple-900", dot: "bg-purple-600" },
  pto:     { label: "PTO",     short: "PTO",  symbol: "✈", badge: "bg-cyan-200 text-cyan-900",     dot: "bg-cyan-600" },
  sick:    { label: "Sick",    short: "Sick", symbol: "+", badge: "bg-rose-200 text-rose-900",     dot: "bg-rose-600" },
  unpaid:  { label: "Unpaid",  short: "Unpd", symbol: "○", badge: "bg-orange-200 text-orange-900", dot: "bg-orange-600" },
  other:   { label: "Other",   short: "Other",symbol: "◆", badge: "bg-slate-200 text-slate-800",   dot: "bg-slate-500" },
};
export const entryTypeMeta = (t?: string | null) =>
  ENTRY_TYPE_META[t ?? "work"] ?? ENTRY_TYPE_META.other;
export const entryTypeOf = (e: { entry_type?: string | null }): EntryType =>
  (ENTRY_TYPES as readonly string[]).includes(e.entry_type ?? "")
    ? (e.entry_type as EntryType)
    : "work";
/** Latest selectable date: today + 14 days (PTO/Holiday only past today). */
export const maxEntryDate = (today: string) => addDays(today, FUTURE_ENTRY_DAYS);
/** Client mirror of the server future-date rule. Returns error or null. */
export function futureEntryError(date: string, type: string, today: string): string | null {
  if (date <= today) return null;
  if (!(FUTURE_ENTRY_TYPES as string[]).includes(type))
    return `Future dates are only for PTO or Holiday — ${entryTypeMeta(type).label} hours can't be entered ahead. Pick today or earlier, or change the type to PTO/Holiday.`;
  if (date > maxEntryDate(today))
    return `PTO/Holiday can be entered up to 2 weeks ahead (through ${fmtDay(maxEntryDate(today))}).`;
  return null;
}

// ---- Eastern-time / calendar-date helpers (shared with the pages) ----

export const ET = "America/New_York";

/** Today's calendar date in ET as YYYY-MM-DD. */
export function todayET(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: ET, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function addDays(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday, for a YYYY-MM-DD calendar date. */
export function dowOf(dateStr: string): number {
  return new Date(`${dateStr}T12:00:00Z`).getUTCDay();
}

export function weekStartOf(dateStr: string): string {
  return addDays(dateStr, -dowOf(dateStr));
}

export const fmtDay = (dateStr: string) =>
  new Date(`${dateStr}T12:00:00Z`).toLocaleDateString("en-US", {
    weekday: "short", month: "short", day: "numeric", timeZone: "UTC",
  });

const fmtLong = (dateStr: string) =>
  new Date(`${dateStr}T12:00:00Z`).toLocaleDateString("en-US", {
    weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC",
  });

function addMonths(dateStr: string, months: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1, 12));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const day = Math.min(d, lastDay);
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), day, 12))
    .toISOString().slice(0, 10);
}

const monthOf = (dateStr: string) => `${dateStr.slice(0, 7)}-01`;
const fmtMonth = (dateStr: string) =>
  new Date(`${dateStr}T12:00:00Z`).toLocaleDateString("en-US", {
    month: "long", year: "numeric", timeZone: "UTC",
  });

/** First/last date shown by the month grid containing dateStr (6 weeks). */
export function monthGridRange(dateStr: string): { start: string; end: string } {
  const start = weekStartOf(monthOf(dateStr));
  return { start, end: addDays(start, 41) };
}

// ---- Status presentation: color + symbol + text, never color alone ----

export const STATUS_META: Record<string, { label: string; short: string; symbol: string; badge: string; dot: string }> = {
  draft:     { label: "Draft",     short: "Draft", symbol: "✎", badge: "bg-slate-200 text-slate-800",     dot: "bg-slate-500" },
  submitted: { label: "Submitted", short: "Sent",  symbol: "➤", badge: "bg-amber-200 text-amber-900",     dot: "bg-amber-500" },
  approved:  { label: "Approved",  short: "Appr.", symbol: "✓", badge: "bg-emerald-200 text-emerald-900", dot: "bg-emerald-600" },
  rejected:  { label: "Rejected",  short: "Rej.",  symbol: "✕", badge: "bg-red-200 text-red-900",         dot: "bg-red-600" },
  paid:      { label: "Paid",      short: "Paid",  symbol: "$", badge: "bg-teal-200 text-teal-900",       dot: "bg-teal-600" },
};
const statusMeta = (s: string) =>
  STATUS_META[s] ?? { label: s, short: s, symbol: "•", badge: "bg-slate-200 text-slate-800", dot: "bg-slate-500" };

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const navBtn =
  "inline-flex min-h-11 min-w-11 items-center justify-center rounded border border-slate-500 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 disabled:cursor-not-allowed disabled:opacity-40";

export default function TimesheetCalendar({
  entries,
  today,
  selectedDate,
  onSelectDate,
  onVisibleRangeChange,
  idPrefix = "ts-cal",
}: {
  entries: CalendarEntry[];
  today: string;
  selectedDate: string;
  onSelectDate: (date: string) => void;
  onVisibleRangeChange?: (start: string, end: string) => void;
  idPrefix?: string;
}) {
  const maxDate = maxEntryDate(today);
  const [view, setView] = useState<"month" | "week">("month");
  const [anchorMonth, setAnchorMonth] = useState(() => monthOf(selectedDate));
  const [visibleWeek, setVisibleWeek] = useState(() => weekStartOf(selectedDate));
  const [focusedDate, setFocusedDate] = useState(selectedDate);
  const gridRef = useRef<HTMLDivElement>(null);

  // Follow external selection jumps (e.g. Edit on an entry in another month).
  useEffect(() => {
    setFocusedDate(selectedDate);
    setAnchorMonth((m) => (monthOf(selectedDate) === m ? m : monthOf(selectedDate)));
    setVisibleWeek((w) => (weekStartOf(selectedDate) === w ? w : weekStartOf(selectedDate)));
  }, [selectedDate]);

  const days = useMemo(() => {
    if (view === "week") return Array.from({ length: 7 }, (_, i) => addDays(visibleWeek, i));
    const { start } = monthGridRange(anchorMonth);
    return Array.from({ length: 42 }, (_, i) => addDays(start, i));
  }, [view, anchorMonth, visibleWeek]);

  const rangeStart = days[0];
  const rangeEnd = days[days.length - 1];
  useEffect(() => {
    onVisibleRangeChange?.(rangeStart, rangeEnd);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeStart, rangeEnd]);

  const byDate = useMemo(() => {
    const map = new Map<string, CalendarEntry[]>();
    for (const e of entries) {
      const list = map.get(e.work_date) ?? [];
      list.push(e);
      map.set(e.work_date, list);
    }
    return map;
  }, [entries]);

  const canGoNext =
    view === "month" ? anchorMonth < monthOf(maxDate) : visibleWeek < weekStartOf(maxDate);

  function goPrev() {
    if (view === "month") setAnchorMonth(addMonths(anchorMonth, -1));
    else setVisibleWeek(addDays(visibleWeek, -7));
  }
  function goNext() {
    if (!canGoNext) return;
    if (view === "month") setAnchorMonth(addMonths(anchorMonth, 1));
    else setVisibleWeek(addDays(visibleWeek, 7));
  }
  function switchView(next: "month" | "week") {
    setView(next);
    // Keep the selected date in sight in the new view.
    setAnchorMonth(monthOf(selectedDate));
    setVisibleWeek(weekStartOf(selectedDate));
  }

  function select(date: string, focus = false) {
    if (date > maxDate) return; // beyond the 2-week PTO/Holiday window
    setFocusedDate(date);
    if (monthOf(date) !== anchorMonth) setAnchorMonth(monthOf(date));
    if (weekStartOf(date) !== visibleWeek) setVisibleWeek(weekStartOf(date));
    onSelectDate(date);
    if (focus) {
      requestAnimationFrame(() => {
        gridRef.current
          ?.querySelector<HTMLButtonElement>(`[data-date="${date}"]`)
          ?.focus();
      });
    }
  }

  function onGridKeyDown(ev: React.KeyboardEvent) {
    const target = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-date]");
    if (!target) return;
    const current = target.dataset.date!;
    let next: string | null = null;
    switch (ev.key) {
      case "ArrowLeft": next = addDays(current, -1); break;
      case "ArrowRight": next = addDays(current, 1); break;
      case "ArrowUp": next = addDays(current, -7); break;
      case "ArrowDown": next = addDays(current, 7); break;
      case "Home": next = weekStartOf(current); break;
      case "End": next = addDays(weekStartOf(current), 6); break;
      case "PageUp": next = addMonths(current, ev.shiftKey ? -12 : -1); break;
      case "PageDown": next = addMonths(current, ev.shiftKey ? 12 : 1); break;
      default: return;
    }
    ev.preventDefault();
    if (next > maxDate) next = maxDate;
    select(next, true);
  }

  // Roving tabindex: the focused day if visible, else the selected day if
  // visible, else the first selectable day shown (after browsing away).
  const tabbable =
    days.includes(focusedDate) && focusedDate <= maxDate ? focusedDate
    : days.includes(selectedDate) ? selectedDate
    : days.find((d) => d <= maxDate);

  const heading =
    view === "month"
      ? fmtMonth(anchorMonth)
      : `Week of ${fmtDay(visibleWeek)} – ${fmtDay(addDays(visibleWeek, 6))}`;
  const rows: string[][] = [];
  for (let i = 0; i < days.length; i += 7) rows.push(days.slice(i, i + 7));

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={`${idPrefix}-heading`} className="min-w-0 text-base font-bold text-[#0a1f44]" aria-live="polite">
          {heading}
        </h3>
        <span className="ml-auto flex flex-wrap gap-1" role="group" aria-label="Calendar view">
          {(["month", "week"] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              onClick={() => switchView(v)}
              className={`${navBtn} capitalize ${view === v ? "border-[#0a1f44] bg-[#0a1f44] font-semibold text-white hover:bg-[#12306b]" : ""}`}
            >
              {v}
            </button>
          ))}
        </span>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1">
        <button type="button" className={navBtn} onClick={goPrev}
          aria-label={view === "month" ? "Previous month" : "Previous week"}>←</button>
        <button type="button" className={navBtn} onClick={() => select(today)}>Today</button>
        <button type="button" className={navBtn} onClick={goNext} disabled={!canGoNext}
          aria-label={view === "month" ? "Next month" : "Next week"}>→</button>
        <p className="ml-1 min-w-0 text-xs text-slate-500">
          Selected: <strong className="text-[#0a1f44]">{fmtDay(selectedDate)}</strong>
          {selectedDate === today ? " (today, ET)" : selectedDate > today ? " (ahead — PTO/Holiday only)" : ""}.
          PTO/Holiday can be entered up to 2 weeks ahead; work hours can&apos;t be future-dated.
        </p>
      </div>

      <div
        ref={gridRef}
        role="grid"
        aria-labelledby={`${idPrefix}-heading`}
        aria-describedby={`${idPrefix}-keys`}
        onKeyDown={onGridKeyDown}
        className="mt-3 min-w-0"
      >
        <div role="row" className="grid grid-cols-7 gap-1">
          {WEEKDAYS.map((d) => (
            <div key={d} role="columnheader" aria-label={d}
              className="min-w-0 truncate pb-1 text-center text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              {d}
            </div>
          ))}
        </div>
        {rows.map((row) => (
          <div key={row[0]} role="row"
            className={view === "week" ? "grid grid-cols-1 gap-1 sm:grid-cols-7" : "grid grid-cols-7 gap-1"}>
            {row.map((date) => {
              const dayEntries = byDate.get(date) ?? [];
              const total = dayEntries.reduce((s, e) => s + Number(e.hours || 0), 0);
              const statuses = [...new Set(dayEntries.map((e) => e.status))];
              const types = [...new Set(dayEntries.map((e) => entryTypeOf(e)))];
              const isFuture = date > today;
              const beyondWindow = date > maxDate;
              const isSelected = date === selectedDate;
              const inMonth = monthOf(date) === anchorMonth;
              const label = [
                fmtLong(date),
                date === today ? "today" : "",
                beyondWindow ? "more than 2 weeks ahead, not selectable"
                  : isFuture ? "future date, PTO or Holiday entries only" : "",
                dayEntries.length
                  ? `${total} hours, ${types.map((t) => entryTypeMeta(t).label).join(", ")}, ${statuses.map((s) => statusMeta(s).label).join(", ")}`
                  : "no entries",
              ].filter(Boolean).join(", ");
              return (
                <div key={date} role="gridcell" aria-selected={isSelected} className="min-w-0">
                  <button
                    type="button"
                    data-date={date}
                    disabled={beyondWindow}
                    tabIndex={!beyondWindow && date === tabbable ? 0 : -1}
                    aria-label={label}
                    aria-current={date === today ? "date" : undefined}
                    onClick={() => select(date)}
                    onFocus={() => setFocusedDate(date)}
                    className={`flex w-full min-w-0 flex-col items-stretch gap-0.5 rounded border p-1 text-left focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-emerald-700 ${
                      view === "week" ? "min-h-11 sm:min-h-24" : "min-h-[52px]"
                    } ${
                      isSelected
                        ? "border-emerald-700 bg-emerald-50 ring-2 ring-emerald-700/50"
                        : "border-slate-200 bg-white hover:border-slate-400"
                    } ${date === today ? "shadow-[inset_0_0_0_1px_#0a1f44]" : ""} ${
                      beyondWindow ? "cursor-not-allowed bg-slate-50 text-slate-400"
                        : isFuture ? "border-dashed bg-cyan-50/50" : ""
                    } ${view === "month" && !inMonth && !beyondWindow ? "text-slate-400" : "text-slate-800"}`}
                  >
                    <span className="flex min-w-0 items-center justify-between gap-1">
                      <span className={`text-xs font-semibold ${date === today ? "text-[#0a1f44] underline" : ""}`}>
                        {view === "week"
                          ? <span className="sm:hidden">{fmtDay(date)}{date === today ? " (today)" : ""}</span>
                          : null}
                        <span className={view === "week" ? "hidden sm:inline" : ""}>
                          {Number(date.slice(8, 10))}
                        </span>
                      </span>
                      {dayEntries.length > 0 && (
                        <span className="shrink-0 rounded-full bg-[#0a1f44] px-1.5 py-px text-[10px] font-bold text-white"
                          aria-hidden="true">
                          {total}h
                        </span>
                      )}
                    </span>
                    {view === "month" && isFuture && dayEntries.length === 0 && (
                      <span className="text-[9px] font-semibold leading-tight text-cyan-800 sm:text-[10px]" aria-hidden="true">
                        PTO/Hol.
                      </span>
                    )}
                    {view === "month" && types.length > 0 && (
                      <span className="flex min-w-0 flex-wrap gap-0.5" aria-hidden="true">
                        {types.map((t) => (
                          <span key={t}
                            className={`inline-flex max-w-full items-center gap-0.5 truncate rounded px-1 py-px text-[9px] font-semibold leading-tight sm:text-[10px] ${entryTypeMeta(t).badge}`}>
                            <span aria-hidden="true">{entryTypeMeta(t).symbol}</span>{entryTypeMeta(t).short}
                          </span>
                        ))}
                      </span>
                    )}
                    {view === "month" && statuses.length > 0 && (
                      <span className="flex min-w-0 flex-wrap gap-0.5" aria-hidden="true">
                        {statuses.map((s) => (
                          <span key={s}
                            className={`inline-flex max-w-full items-center gap-0.5 truncate rounded px-1 py-px text-[9px] font-semibold leading-tight sm:text-[10px] ${statusMeta(s).badge}`}>
                            <span aria-hidden="true">{statusMeta(s).symbol}</span>{statusMeta(s).short}
                          </span>
                        ))}
                      </span>
                    )}
                    {view === "week" && (
                      <span className="min-w-0 space-y-1" aria-hidden="true">
                        {dayEntries.length === 0 ? (
                          <span className="block text-xs text-slate-400">No entry</span>
                        ) : dayEntries.map((e) => (
                          <span key={e.id} className="block min-w-0 text-xs">
                            <span className="font-semibold">{e.hours} hrs</span>{" "}
                            <span className={`inline-flex items-center gap-0.5 rounded px-1 py-px text-[10px] font-semibold ${entryTypeMeta(entryTypeOf(e)).badge}`}>
                              <span aria-hidden="true">{entryTypeMeta(entryTypeOf(e)).symbol}</span>{entryTypeMeta(entryTypeOf(e)).label}
                            </span>{" "}
                            <span className={`inline-flex items-center gap-0.5 rounded px-1 py-px text-[10px] font-semibold ${statusMeta(e.status).badge}`}>
                              <span aria-hidden="true">{statusMeta(e.status).symbol}</span>{statusMeta(e.status).label}
                            </span>
                            {e.description && (
                              <span className="block truncate text-slate-500">{e.description}</span>
                            )}
                          </span>
                        ))}
                      </span>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        ))}
      </div>

      <ul aria-label="Entry type legend" className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600">
        {Object.values(ENTRY_TYPE_META).map((m) => (
          <li key={m.label} className="inline-flex items-center gap-1">
            <span aria-hidden="true" className={`inline-block h-2.5 w-2.5 rounded-full ${m.dot}`} />
            <span aria-hidden="true">{m.symbol}</span> {m.label}
            {m.short !== m.label ? ` (${m.short})` : ""}
          </li>
        ))}
      </ul>
      <ul aria-label="Status legend" className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600">
        {Object.values(STATUS_META).map((m) => (
          <li key={m.label} className="inline-flex items-center gap-1">
            <span aria-hidden="true" className={`inline-block h-2.5 w-2.5 rounded-full ${m.dot}`} />
            <span aria-hidden="true">{m.symbol}</span> {m.label}
            {m.short !== m.label ? ` (${m.short})` : ""}
          </li>
        ))}
      </ul>
      <p id={`${idPrefix}-keys`} className="mt-1 text-xs text-slate-500">
        Keyboard: arrow keys move by day or week, Home/End jump to the week&apos;s
        start/end, Page Up/Down change month.
      </p>
    </div>
  );
}
