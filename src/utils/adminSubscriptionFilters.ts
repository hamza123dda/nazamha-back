export const SUBSCRIPTION_STATUSES = ["active", "trialing", "past_due", "canceled", "incomplete", "revoked", "unpaid", "refunded", "disputed", "pending_verification"] as const;
export function escapeLiteralSearch(value: string): string { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
export function calendarBoundary(day: string, end = false): Date {
  const utc = Date.parse(day + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(utc) || new Date(utc).toISOString().slice(0, 10) !== day) throw new Error("التاريخ غير صالح");
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" });
  const target = end ? new Date(utc + 86400000).toISOString().slice(0, 10) : day;
  let low = utc - 86400000, high = utc + 2 * 86400000;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const parts = fmt.formatToParts(new Date(middle));
    const actual = ["year", "month", "day"].map(key => parts.find(part => part.type === key)!.value).join("-");
    if (actual < target) low = middle + 1; else high = middle;
  }
  return new Date(low - (end ? 1 : 0));
}
export function adminSubscriptionFilters(query: Record<string, unknown>) {
  const integer = (value: unknown, fallback: number, max: number) => {
    const n = Number(value); return Number.isFinite(n) && n >= 1 ? Math.min(max, Math.floor(n)) : fallback;
  };
  const search = typeof query.search === "string" ? query.search.trim().slice(0, 200) : "";
  const status = typeof query.status === "string" ? query.status : "all";
  const source = typeof query.source === "string" ? query.source : "all";
  if (status !== "all" && !SUBSCRIPTION_STATUSES.includes(status as any)) throw new Error("حالة الاشتراك غير صالحة");
  if (!["all", "real", "demo"].includes(source)) throw new Error("مصدر البيانات غير صالح");
  const from = typeof query.from === "string" ? query.from : "", to = typeof query.to === "string" ? query.to : "";
  const createdAt: Record<string, Date> = {};
  if (from) createdAt.$gte = calendarBoundary(from);
  if (to) createdAt.$lte = calendarBoundary(to, true);
  if (from && to && from > to) throw new Error("تاريخ البداية يجب ألا يتجاوز تاريخ النهاية");
  return { page: integer(query.page, 1, 1000000), limit: integer(query.limit, 20, 100), search, status, source, createdAt };
}
