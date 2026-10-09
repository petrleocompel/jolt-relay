/**
 * Outcome counts, as the admin UI shows them. Pure and free of server
 * imports, so both the stats queries and the pages can use it.
 */

export type Outcome = "ok" | "unregistered" | "rate_limited" | "transient" | "rejected";

export const OUTCOMES: Array<Outcome> = ["ok", "unregistered", "rate_limited", "transient", "rejected"];

/** Outcomes that count as errors in the error rate. `unregistered` is ordinary churn, `rate_limited` is policy. */
export const ERROR_OUTCOMES: Array<Outcome> = ["transient", "rejected"];

export type OutcomeCounts = Record<Outcome, number>;

export interface SeriesPoint extends OutcomeCounts {
  /** ISO start of the bucket. */
  at: string;
}

export function emptyCounts(): OutcomeCounts {
  return { ok: 0, unregistered: 0, rate_limited: 0, transient: 0, rejected: 0 };
}

export function total(counts: OutcomeCounts): number {
  return OUTCOMES.reduce((sum, outcome) => sum + counts[outcome], 0);
}

export function errorRate(counts: OutcomeCounts): number | null {
  const all = total(counts);
  if (all === 0) return null;
  return ERROR_OUTCOMES.reduce((sum, outcome) => sum + counts[outcome], 0) / all;
}

/** Sums a series into one set of counts. */
export function sumSeries(points: Array<OutcomeCounts>): OutcomeCounts {
  const sum = emptyCounts();
  for (const point of points) for (const outcome of OUTCOMES) sum[outcome] += point[outcome];
  return sum;
}

/**
 * Buckets rows into a gap-free series: every hour (or day) in the window
 * gets a point, so a quiet stretch shows as zero rather than vanishing.
 */
export function fillSeries(
  rows: Array<{ bucket: Date; outcome: Outcome; count: number }>,
  start: Date,
  buckets: number,
  stepMs: number,
): Array<SeriesPoint> {
  const points = Array.from({ length: buckets }, (_, index) => ({
    at: new Date(start.getTime() + index * stepMs).toISOString(),
    ...emptyCounts(),
  }));
  for (const row of rows) {
    const index = Math.floor((row.bucket.getTime() - start.getTime()) / stepMs);
    const point = points[index];
    if (point) point[row.outcome] += row.count;
  }
  return points;
}
