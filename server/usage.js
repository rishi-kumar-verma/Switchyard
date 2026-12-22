const LONGEST_GAP = 15000;
const SHORTEST_GAP = 1500; // the engines refresh their counters about once a second

/**
 * Turns the counters of running containers into points for the graphs. A point is
 * [processor %, memory bytes, bytes received per second, bytes sent per second].
 * 100 % is one processor core, the same as in `docker stats` and `podman stats`.
 */
export function createUsage({ read, now = Date.now, keepMs = 5 * 60 * 1000 }) {
  let previous = { t: -Infinity, readings: new Map() };
  let samples = [];
  let reading = false;

  function point(id, current, t) {
    const seconds = (t - previous.t) / 1000;
    const before = seconds * 1000 <= LONGEST_GAP ? previous.readings.get(id) : null;
    // Counters start again from zero when a container restarts.
    if (!before || current.cpuNs < before.cpuNs || current.rx < before.rx || current.tx < before.tx) return [null, current.memory, null, null];
    const rate = (key) => Math.round((current[key] - before[key]) / seconds);
    return [Math.round((current.cpuNs - before.cpuNs) / seconds / 1e5) / 100, current.memory, rate('rx'), rate('tx')];
  }

  return {
    history: () => samples,
    /** Takes one sample. Returns null if the one before is still being read, or is too recent. */
    async sample() {
      if (reading || now() - previous.t < SHORTEST_GAP) return null;
      reading = true;
      try {
        const readings = await read();
        const t = now();
        const points = Object.fromEntries([...readings].map(([id, current]) => [id, point(id, current, t)]));
        previous = { t, readings };
        samples = [...samples.filter((s) => s.t > t - keepMs), { t, points }];
        return samples.at(-1);
      } finally {
        reading = false;
      }
    },
  };
}
