/** Date ranges shared by the tools. All dates are YYYY-MM-DD (UTC calendar days). */

export interface DateRange {
  startDate: string;
  endDate: string;
}

export interface RangeInput {
  days?: number;
  startDate?: string;
  endDate?: string;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 24 * 3600 * 1000;

export function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function parse(day: string): Date {
  if (!ISO.test(day)) throw new Error(`Invalid date "${day}", expected YYYY-MM-DD.`);
  const d = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || isoDay(d) !== day) throw new Error(`Invalid date "${day}".`);
  return d;
}

/**
 * Resolves the requested period. Without explicit dates it covers the last
 * `days` full days, ending `lagDays` before today (Search Console data is
 * usually 2-3 days behind; GA4 is complete up to yesterday).
 */
export function resolveRange(input: RangeInput, opts: { lagDays: number; defaultDays?: number; now?: Date }): DateRange {
  const now = opts.now ?? new Date();
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const end = input.endDate ? parse(input.endDate) : new Date(today.getTime() - opts.lagDays * DAY);
  const days = Math.max(1, Math.min(input.days ?? opts.defaultDays ?? 28, 540));
  const start = input.startDate ? parse(input.startDate) : new Date(end.getTime() - (days - 1) * DAY);
  if (start > end) throw new Error("startDate must not be after endDate.");
  return { startDate: isoDay(start), endDate: isoDay(end) };
}

/** The period of the same length that ends the day before `range` starts. */
export function previousRange(range: DateRange): DateRange {
  const start = parse(range.startDate);
  const end = parse(range.endDate);
  const length = Math.round((end.getTime() - start.getTime()) / DAY) + 1;
  const prevEnd = new Date(start.getTime() - DAY);
  const prevStart = new Date(prevEnd.getTime() - (length - 1) * DAY);
  return { startDate: isoDay(prevStart), endDate: isoDay(prevEnd) };
}
