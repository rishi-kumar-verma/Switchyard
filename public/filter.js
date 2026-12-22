export const TABS = [['all', 'All'], ['projects', 'Projects'], ['databases', 'Services'], ['containers', 'Containers'], ['apps', 'Apps']];
const KIND_TAB = { project: 'projects', service: 'databases', docker: 'containers', podman: 'containers', group: 'containers', container: 'containers', app: 'apps' };

export const tabOf = (item) => KIND_TAB[item.kind];
/** Groups are left out of every count, because their containers are counted. */
export const countable = (items) => items.filter((i) => i.kind !== 'group');
export const hasFailed = (item) => item.state === 'failed' || Boolean(item.problem);
const inState = (item, state) => (state === 'failed' ? hasFailed(item) : item.state === state);

export function countStates(items) {
  const all = countable(items);
  const count = (state) => all.filter((i) => inState(i, state)).length;
  return { total: all.length, running: count('running'), stopped: count('stopped'), failed: items.filter(hasFailed).filter((i) => i.kind !== 'group' || i.state !== 'failed').length };
}

export function countTabs(items) {
  return Object.fromEntries(TABS.map(([tab]) => [tab, countable(items).filter((i) => tab === 'all' || tabOf(i) === tab).length]));
}

/** The ids to show. A group appears with its matching containers, and a group that matches by name brings all of them. */
export function visibleIds(items, { tab = 'all', text = '', state = null }) {
  const query = text.trim().toLowerCase();
  const byId = new Map(items.map((i) => [i.id, i]));
  const named = (item) => [item.name, item.image, item.port, ...(item.ports ?? []).map((p) => p.host)].some((v) => String(v ?? '').toLowerCase().includes(query));
  const fits = (item) => (tab === 'all' || tabOf(item) === tab) && (!state || inState(item, state));
  const shown = new Set(items.filter((i) => fits(i) && named(i)).map((i) => i.id));
  for (const group of items.filter((i) => i.kind === 'group')) {
    const members = group.members.map((id) => byId.get(id)).filter(Boolean);
    if (named(group)) for (const m of members) if (fits(m)) shown.add(m.id);
    if (members.some((m) => shown.has(m.id))) shown.add(group.id);
  }
  return shown;
}

/** A container's name without the project's name around it, for use inside its group. */
export function shortName({ name, project }) {
  const inner = project && (name.startsWith(`${project}-`) || name.startsWith(`${project}_`)) ? name.slice(project.length + 1) : name;
  return inner.replace(/[-_]1$/, '') || name;
}

// Ports that speak their own language, so a link in the browser would only show an error.
const NOT_WEB = new Set([1433, 1521, 3306, 5432, 5672, 6379, 9042, 9092, 11211, 27017]);
export const opensInBrowser = ({ inside }) => !NOT_WEB.has(inside);

/** Which ports to list for a search. Windows' own are left out unless asked for or searched. */
export function portsToShow(ports, { text = '', windows = false }) {
  const query = text.trim().toLowerCase();
  if (query) return ports.filter((p) => String(p.port).startsWith(query) || p.program.toLowerCase().includes(query) || p.tool?.name.toLowerCase().includes(query));
  return ports.filter((p) => windows || !p.system);
}
