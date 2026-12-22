const KEEP_MS = 5 * 60 * 1000;
export const CPU = 0, MEMORY = 1, RECEIVED = 2, SENT = 3;

let samples = [];

/** Adds samples from the panel. Repeats after a reconnect are skipped. */
export function addUsage(list) {
  const last = samples.at(-1)?.t ?? -Infinity;
  samples.push(...list.filter((s) => s.t > last));
  const end = samples.at(-1)?.t;
  samples = samples.filter((s) => s.t > end - KEEP_MS);
}

/** One measure over time as [time, value], added up over these containers. null where nothing was measured. */
export function seriesOf(ids, measure) {
  return samples.map(({ t, points }) => {
    const values = ids.map((id) => points[id]?.[measure]).filter((v) => typeof v === 'number');
    return [t, values.length ? values.reduce((a, b) => a + b, 0) : null];
  });
}

export const latest = (ids, measure) => seriesOf(ids, measure).at(-1)?.[1] ?? null;
export const latestTime = () => samples.at(-1)?.t ?? null;

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];
export function formatBytes(bytes) {
  let value = bytes;
  let unit = 0;
  while (value >= 999.5 && unit < UNITS.length - 1) { value /= 1024; unit++; }
  return `${unit === 0 || value >= 99.95 ? Math.round(value) : value.toFixed(1)} ${UNITS[unit]}`;
}
export const formatPercent = (value) => `${value >= 99.95 ? Math.round(value) : value.toFixed(1)}%`;
export const formatRate = (value) => `${formatBytes(value)}/s`;

/** The top of the axis: a round number a little above the highest value. */
export function axisTop(highest, { bytes = false, least = 1 } = {}) {
  const value = Math.max(highest, least);
  const base = bytes ? 1024 ** Math.floor(Math.log(value) / Math.log(1024)) : 1;
  const scaled = value / base;
  const power = 10 ** Math.floor(Math.log10(scaled));
  return [1, 2, 2.5, 5, 10].map((step) => step * power).find((step) => step >= scaled * 0.9999) * base;
}
