/** Updates that stay within the same major version. A bigger step is only made one at a time. */
export const easyUpdates = (updates) => updates.filter((u) => u.ready && !u.big);

/** The question asked before updating. */
export function updateText(list, versions) {
  const now = (name) => versions.find((v) => v.name === name)?.version ?? 'now';
  const names = list.map((u) => u.name);
  const engines = names.filter((n) => ['Podman', 'Docker Desktop'].includes(n));
  const lines = list.map((u) => `${u.name}: ${now(u.name)} to ${u.latest}, with ${u.by}`);
  const notes = ['Save your work first: a tool that is open may be closed.',
    engines.length && `Containers of ${engines.join(' and ')} stop.`,
    list.some((u) => u.big) && 'This is a new major version, so a project may need changes to work with it.',
    list.some((u) => u.by === 'winget') && 'Windows may ask for permission. Updating accepts the licence terms of the maker.'];
  return { title: list.length === 1 ? `Update ${names[0]}?` : `Update ${list.length} tools?`, text: `${lines.join('\n')}\n\n${notes.filter(Boolean).join(' ')}`, action: 'Update' };
}
