/**
 * Pure mirror of the SQL inactivity clock (crm_run_account_pool):
 *   clock = greatest(last_activity_at, owner_since, settings.active_since)
 *   warn on    clock + warn_after_months
 *   release on clock + release_after_months
 * Months are calendar months in UTC with Postgres semantics (`ts + make_interval(months => n)`):
 * the day is clamped to the last day of the target month (31 Jan + 1 month = 28/29 Feb).
 */

export type PoolClockInput = {
  lastActivityAt: string | null;
  ownerSince: string | null;
  activeSince: string | null;
};

export type PoolPolicy = { warnAfterMonths: number; releaseAfterMonths: number };

/** `date + n months` in UTC, clamping the day like Postgres. */
export function addMonths(date: Date, months: number): Date {
  const total = date.getUTCFullYear() * 12 + date.getUTCMonth() + months;
  const year = Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const out = new Date(date.getTime());
  out.setUTCFullYear(year, month, Math.min(date.getUTCDate(), lastDay));
  return out;
}

/** The latest of the three timestamps (null when none is set). */
export function inactivityClock(input: PoolClockInput): Date | null {
  const times = [input.lastActivityAt, input.ownerSince, input.activeSince]
    .map((v) => (v ? Date.parse(v) : NaN))
    .filter((n) => Number.isFinite(n));
  return times.length ? new Date(Math.max(...times)) : null;
}

export function warnOn(clock: Date, policy: PoolPolicy): Date {
  return addMonths(clock, policy.warnAfterMonths);
}

export function releaseOn(clock: Date, policy: PoolPolicy): Date {
  return addMonths(clock, policy.releaseAfterMonths);
}

export type PoolClockState = "ok" | "warning" | "release";

/** Where an owned account stands at `now` (warn: clock <= now - warn; release: clock <= now - release). */
export function poolClockState(clock: Date, policy: PoolPolicy, now: Date): PoolClockState {
  if (releaseOn(clock, policy) <= now) return "release";
  if (warnOn(clock, policy) <= now) return "warning";
  return "ok";
}
