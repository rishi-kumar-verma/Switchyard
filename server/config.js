import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { UserError } from './errors.js';

const clean = (value) => (typeof value === 'string' ? value.trim() : '');

export function validateProject(input) {
  const name = clean(input?.name);
  const folder = clean(input?.folder);
  const command = clean(input?.command);
  const given = input?.port;
  const port = given === undefined || given === null || given === '' ? null : Number(given);

  if (!name || name.length > 60) throw new UserError('Enter a name of up to 60 characters.');
  if (!isAbsolute(folder) || !statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    throw new UserError(`Folder not found: ${folder || '(empty)'}. Enter the full path.`);
  }
  if (!command || /[\r\n\0]/.test(command)) throw new UserError('Enter the command on a single line.');
  if (port !== null && !(Number.isInteger(port) && port >= 1 && port <= 65535)) {
    throw new UserError('The port must be a whole number from 1 to 65535.');
  }
  return { name, folder, command, port };
}

function parseUserFile(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { include: {}, projects: [] };
    throw error;
  }
  const data = JSON.parse(text);
  const hasFields = (p) => ['id', 'name', 'folder', 'command'].every((key) => typeof p?.[key] === 'string');
  if (typeof data?.include !== 'object' || data.include === null) throw new Error('"include" is missing');
  if (!Array.isArray(data.projects) || !data.projects.every(hasFields)) throw new Error('"projects" is not valid');
  return data;
}

/** A service or app the user picked, for tools the panel does not find by itself. */
function validateTool(input) {
  const name = clean(input?.name);
  if (!name || name.length > 60) throw new UserError('Enter a name of up to 60 characters.');
  if (input?.kind === 'service') {
    const service = clean(input.service);
    if (!/^[\w.$ -]{1,256}$/.test(service)) throw new UserError('Choose a Windows service.');
    return { kind: 'service', name, service };
  }
  if (input?.kind === 'app') {
    const exe = clean(input.exe).replace(/^"(.*)"$/, '$1');
    if (!isAbsolute(exe) || !/\.exe$/i.test(exe) || !existsSync(exe)) throw new UserError(`Program not found: ${exe || '(empty)'}. Enter the full path of an .exe file.`);
    return { kind: 'app', name, exe };
  }
  throw new UserError('Choose a Windows service or an app.');
}

/** The tools found on this PC, plus the user's own tools, ticks and projects. */
export function createConfig({ tools, userPath }) {
  let user = { include: {}, projects: [] };
  let error = null;
  try {
    user = parseUserFile(userPath);
  } catch (cause) {
    error = `Your settings file could not be read, so changes are not being saved. Fix or delete ${userPath} (config.json), then restart the panel. Reason: ${cause.message}`;
  }

  const own = () => (user.tools ?? []).map((tool) => ({ ...tool, group: tool.kind === 'service' ? 'Other services' : 'Apps', include: false, added: true }));
  const everyTool = () => [...tools(), ...own()];
  const isHidden = (id) => (user.hidden ?? []).includes(id);
  const items = () => [
    ...everyTool().filter((item) => !isHidden(item.id)).map((item) => ({ ...item, include: user.include[item.id] ?? item.include })),
    ...user.projects.map((project) => ({
      ...project, kind: 'project', group: 'Projects', include: user.include[project.id] ?? true,
    })),
  ];

  function save(next) {
    if (error) throw new UserError(error, 409);
    mkdirSync(dirname(userPath), { recursive: true });
    const temporary = `${userPath}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`);
    renameSync(temporary, userPath);
    user = next;
  }

  function requireProject(id) {
    if (!user.projects.some((p) => p.id === id)) throw new UserError('Project not found.', 404);
  }

  function newId(name, kind = 'project') {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app';
    const taken = new Set([...user.projects, ...everyTool()].map((p) => p.id));
    let id = `${kind}-${slug}`;
    for (let n = 2; taken.has(id); n++) id = `${kind}-${slug}-${n}`;
    return id;
  }

  return {
    get error() { return error; },
    items,
    /** Whether the user ticked something found while running, such as a container group. */
    ticked: (id) => user.include[id] === true,
    tickedGroups: () => Object.keys(user.include).filter((id) => id.startsWith('group:') && user.include[id]),
    /** `known` is for groups of containers, which are found while running and not listed here. */
    setInclude(id, include, known = false) {
      if (!known && !items().some((item) => item.id === id)) throw new UserError('Tool not found.', 404);
      save({ ...user, include: { ...user.include, [id]: Boolean(include) } });
    },
    addProject(input) {
      const fields = validateProject(input);
      const project = { id: newId(fields.name), ...fields };
      save({ ...user, projects: [...user.projects, project] });
      return project;
    },
    updateProject(id, input) {
      requireProject(id);
      const fields = validateProject(input);
      save({ ...user, projects: user.projects.map((p) => (p.id === id ? { id, ...fields } : p)) });
    },
    removeProject(id) {
      requireProject(id);
      const { [id]: _, ...include } = user.include;
      save({ ...user, include, projects: user.projects.filter((p) => p.id !== id) });
    },
    addTool(input) {
      const fields = validateTool(input);
      const same = (t) => (fields.service ? t.service?.toLowerCase() === fields.service.toLowerCase() : t.exe?.toLowerCase() === fields.exe.toLowerCase());
      const known = everyTool().find(same);
      if (known && !isHidden(known.id)) throw new UserError(`${known.name} is already in the panel.`, 409);
      if (known) {
        this.show(known.id);
        return known;
      }
      const tool = { id: newId(fields.name, 'own'), ...fields };
      save({ ...user, tools: [...(user.tools ?? []), tool] });
      return tool;
    },
    /** Takes a tool off the page. One the user added is forgotten; one that was found can be shown again. */
    hide(id) {
      if (!everyTool().some((t) => t.id === id)) throw new UserError('Tool not found.', 404);
      if (own().some((t) => t.id === id)) {
        const { [id]: _, ...include } = user.include;
        return save({ ...user, include, tools: user.tools.filter((t) => t.id !== id) });
      }
      const include = { ...user.include, [id]: false }; // so Start all does not touch it unseen
      save({ ...user, include, hidden: [...new Set([...(user.hidden ?? []), id])] });
    },
    show(id) {
      save({ ...user, hidden: (user.hidden ?? []).filter((h) => h !== id) });
    },
    hidden: () => everyTool().filter((t) => isHidden(t.id)).map(({ id, name }) => ({ id, name })),
    /** The folder the user keeps projects in. */
    get projectsFolder() { return user.projectsFolder ?? null; },
    setProjectsFolder(folder) { save({ ...user, projectsFolder: folder }); },
  };
}
