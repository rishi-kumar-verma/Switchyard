/** What went wrong between two lists of tools. Stopping something from the panel passes through "stopping" first, so it does not count. */
export function newProblems(before, after) {
  const old = new Map(before.map((i) => [i.id, i]));
  return after.flatMap((item) => {
    const was = old.get(item.id);
    if (!was || item.kind === 'group' || item.kind === 'app') return [];
    const say = (text) => [{ id: item.id, name: item.name, text }];
    if (item.state === 'failed' && ['running', 'starting'].includes(was.state)) return say(item.detail ?? 'Stopped with an error');
    if (was.state !== 'running') return [];
    if (item.kind === 'service' && item.state === 'stopped') return say('Stopped outside the panel');
    if (item.kind === 'container' && item.state === 'starting') return say('Ended and is being restarted by its engine');
    if (item.health === 'unhealthy' && was.health !== 'unhealthy') return say('Its health check is failing');
    return [];
  });
}
