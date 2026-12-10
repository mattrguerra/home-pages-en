export const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function toIsoDate(date: Date): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")
  ].join("-");
}

export function todayIso(): string {
  return toIsoDate(new Date());
}

export function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function parseIsoDate(iso: string): Date | null {
  const match = iso.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const [, y, m, d] = match;
  const date = new Date(Number(y), Number(m) - 1, Number(d));
  return Number.isNaN(date.getTime()) ? null : date;
}

export function isIsoDate(value: unknown): value is string {
  return typeof value === "string" && parseIsoDate(value) !== null;
}

/** target - today in whole days. Positive = future, negative = past. */
export function daysBetweenToday(targetIso: string): number {
  const target = parseIsoDate(targetIso);
  if (!target) return NaN;
  const today = startOfLocalDay(new Date()).getTime();
  return Math.round((target.getTime() - today) / 86400000);
}

export function buildRecentDays(count: number): string[] {
  const days: string[] = [];
  const today = startOfLocalDay(new Date());
  for (let offset = count - 1; offset >= 0; offset--) {
    days.push(toIsoDate(new Date(today.getTime() - offset * 86400000)));
  }
  return days;
}

export function dayOfYear(date = new Date()): number {
  const start = new Date(date.getFullYear(), 0, 0).getTime();
  return Math.floor((startOfLocalDay(date).getTime() - start) / 86400000);
}

export function greetingForHour(hour: number): string {
  if (hour < 5) return "Up late";
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  if (hour < 23) return "Good evening";
  return "Up late";
}

export function greetingIcon(greeting: string): string {
  if (greeting.includes("morning")) return "sunrise";
  if (greeting.includes("evening")) return "sunset";
  if (greeting.includes("late")) return "moon";
  return "sun";
}

/** US style: "Wed, Dec 9, 2026". */
export function dateLabel(date: Date): string {
  return `${WEEKDAY_LABELS[date.getDay()]}, ${MONTH_LABELS[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
}

/** US style for a stored YYYY-MM-DD: "Jan 1, 2027" (or "Dec 9" when withYear is false). Invalid input comes back unchanged. */
export function usDate(iso: string, withYear = true): string {
  const date = parseIsoDate(iso);
  if (!date) return iso;
  return `${MONTH_LABELS[date.getMonth()]} ${date.getDate()}${withYear ? `, ${date.getFullYear()}` : ""}`;
}

/** "h:mm" plus "AM"/"PM" (12-hour, the default), or "HH:mm" with an empty suffix (24-hour). */
export function clockParts(date: Date, hour24 = false): { time: string; suffix: string } {
  const minutes = String(date.getMinutes()).padStart(2, "0");
  if (hour24) return { time: `${String(date.getHours()).padStart(2, "0")}:${minutes}`, suffix: "" };
  const hour = date.getHours() % 12 || 12;
  return { time: `${hour}:${minutes}`, suffix: date.getHours() < 12 ? "AM" : "PM" };
}

export function clockLabel(date: Date, hour24 = false): string {
  const { time, suffix } = clockParts(date, hour24);
  return suffix ? `${time} ${suffix}` : time;
}

export function formatRelativeTime(time: number): string {
  const diff = Math.max(0, Date.now() - time);
  const minute = 60_000;
  if (diff < minute) return "just now";
  if (diff < 60 * minute) return `${Math.round(diff / minute)} min ago`;
  if (diff < 24 * 60 * minute) return `${Math.round(diff / (60 * minute))} h ago`;
  const days = Math.round(diff / (24 * 60 * minute));
  if (days < 30) return `${days} d ago`;
  const date = new Date(time);
  return `${MONTH_LABELS[date.getMonth()]} ${date.getDate()}`;
}

/** Extract YYYY-MM-DD from any value (frontmatter date, timestamp, Date, Dataview date object). */
export function firstIsoDateString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (value === null || value === undefined || value === "") continue;
    if (typeof value === "number" && Number.isFinite(value)) return toIsoDate(new Date(value));
    if (value instanceof Date) return toIsoDate(value);
    if (typeof value === "object" && value !== null && "ts" in value && typeof (value as { ts?: unknown }).ts === "number") {
      return toIsoDate(new Date((value as { ts: number }).ts));
    }
    const text = String(value).trim();
    const match = text.match(/\d{4}-\d{2}-\d{2}/);
    if (match) return match[0];
    const parsed = Date.parse(text);
    if (Number.isFinite(parsed)) return toIsoDate(new Date(parsed));
  }
  return undefined;
}
