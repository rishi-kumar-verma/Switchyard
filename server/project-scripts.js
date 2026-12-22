import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

const LOCK_FILES = [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lockb', 'bun'], ['bun.lock', 'bun']];
const USUAL = ['dev', 'start', 'serve'];
const KINDS = [
  ['Node.js', /^package\.json$/i], ['Laravel', /^artisan$/i], ['Django', /^manage\.py$/i], ['Python', /^(pyproject\.toml|requirements\.txt|setup\.py)$/i],
  ['Go', /^go\.mod$/i], ['Rust', /^cargo\.toml$/i], ['.NET', /\.(csproj|fsproj|sln|slnx)$/i], ['Java', /^(pom\.xml|build\.gradle(\.kts)?)$/i],
  ['PHP', /^composer\.json$/i], ['Ruby', /^gemfile$/i], ['Flutter', /^pubspec\.yaml$/i], ['Containers', /^(docker-)?compose\.ya?ml$/i],
];

/** What a folder holds, judged by its file names, or null if it is no project. */
export const projectKind = (names) => KINDS.find(([, file]) => names.some((name) => file.test(name)))?.[0] ?? null;

const read = (path) => { try { return readFileSync(path, 'utf8'); } catch { return ''; } };

function nodeCommands(folder) {
  let scripts;
  try {
    scripts = JSON.parse(read(join(folder, 'package.json')).replace(/^\uFEFF/, '')).scripts;
  } catch {
    return [];
  }
  const manager = LOCK_FILES.find(([file]) => existsSync(join(folder, file)))?.[1] ?? 'npm';
  const names = Object.keys(scripts ?? {}).filter((name) => /^[\w.:-]+$/.test(name));
  const rank = (name) => (USUAL.includes(name) ? USUAL.indexOf(name) : USUAL.length);
  return names.sort((a, b) => rank(a) - rank(b)).map((name) => `${manager} run ${name}`);
}

/** Commands to offer for a folder, read from what is in it. */
export function suggestCommands(folder) {
  if (typeof folder !== 'string' || !isAbsolute(folder)) return [];
  let names;
  try { names = readdirSync(folder); } catch { return []; }
  const has = (name) => names.some((n) => n.toLowerCase() === name);
  const commands = [];
  const python = ['.venv', 'venv'].find((v) => existsSync(join(folder, v, 'Scripts', 'python.exe')));
  const py = python ? `${python}\\Scripts\\python.exe` : 'python';
  if (has('artisan')) commands.push('php artisan serve');
  if (has('manage.py')) commands.push(`${py} manage.py runserver`);
  commands.push(...nodeCommands(folder));
  if (!has('manage.py')) {
    const main = ['main.py', 'app.py'].find(has);
    const needs = read(join(folder, 'requirements.txt')) + read(join(folder, 'pyproject.toml'));
    if (main && /fastapi/i.test(needs)) commands.push(`${py} -m uvicorn ${main.slice(0, -3)}:app --reload`);
    else if (main && /streamlit/i.test(needs)) commands.push(`${py} -m streamlit run ${main}`);
    else if (main) commands.push(`${py} ${main}`);
  }
  if (has('go.mod') && has('main.go')) commands.push('go run .');
  if (has('cargo.toml')) commands.push('cargo run');
  if (names.some((n) => /\.(csproj|fsproj)$/i.test(n))) commands.push('dotnet run');
  if (/spring-boot/.test(read(join(folder, 'pom.xml')))) commands.push(has('mvnw.cmd') ? 'mvnw.cmd spring-boot:run' : 'mvn spring-boot:run');
  if (/springframework\.boot/.test(read(join(folder, 'build.gradle')) + read(join(folder, 'build.gradle.kts')))) commands.push(has('gradlew.bat') ? 'gradlew.bat bootRun' : 'gradle bootRun');
  if (has('gemfile') && existsSync(join(folder, 'bin', 'rails'))) commands.push('ruby bin/rails server');
  return commands;
}
