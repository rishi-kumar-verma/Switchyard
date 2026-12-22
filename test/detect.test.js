import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createDetector, toolsFromFiles, toolsFromServices } from '../server/detect.js';
import { findFiles, onPath } from '../server/files.js';
import { run } from '../server/run.js';
import { tempDir } from './helpers.js';

const put = (path, text = '') => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); return path; };
const service = (name, path = 'C:\\x\\x.exe', start = 'Auto') => ({ name, path, start });

test('reads the PostgreSQL port and log folder from its own settings, on any drive and version', (t) => {
  const data = join(tempDir(t), 'pg data');
  put(join(data, 'postgresql.conf'), "#port = 1\nport = 5544\t# changed\nlog_directory = 'my logs'\n");
  const [pg, agent] = toolsFromServices([service('pgagent-pg17', 'x.exe', 'Manual'), service('postgresql-x64-17', `"D:\\PG\\bin\\pg_ctl.exe" runservice -N "postgresql-x64-17" -D "${data}" -w`)]);
  assert.deepEqual([pg.name, pg.port, pg.group, pg.include, pg.log], ['PostgreSQL 17', 5544, 'Databases', true, { folder: join(data, 'my logs'), pattern: '\\.log$' }]);
  assert.deepEqual([agent.name, agent.requires, agent.include], ['pgAgent', [pg.id], false]);
});

test('two versions side by side stay apart, and each pgAgent belongs to its own', () => {
  const tools = toolsFromServices(['postgresql-x64-15', 'postgresql-x64-16', 'pgagent-pg16'].map((n) => service(n)));
  assert.deepEqual(tools.map((i) => i.name), ['PostgreSQL 15', 'PostgreSQL 16', 'pgAgent']);
  assert.deepEqual(tools[2].requires, [tools[1].id]);
  assert.equal(tools[0].port, 5432);
});

test('reads MongoDB, MySQL and MariaDB settings', (t) => {
  const dir = tempDir(t);
  const cfg = put(join(dir, 'mongod.cfg'), 'systemLog:\n  destination: file\n  path:  E:\\logs\\mongod.log\nnet:\n  port: 27099\n');
  const ini = put(join(dir, 'my.ini'), '[client]\nport=1\n[mysqld]\r\nport = 3399\r\ndatadir="D:/My Data"\r\nlog-error=server.err\r\n[mysqldump]\nport=2\n');
  const [mongo, maria, mysql] = toolsFromServices([service('MongoDB', `"C:\\m\\mongod.exe" --config "${cfg}" --service`), service('MySQL80', `"C:\\my\\bin\\mysqld.exe" --defaults-file="${ini}" MySQL80`), service('MariaDB', 'C:\\Program Files\\MariaDB 11\\bin\\mysqld.exe MariaDB')]);
  assert.deepEqual([mongo.port, mongo.log], [27099, { file: 'E:\\logs\\mongod.log' }]);
  assert.deepEqual([mysql.name, mysql.port, mysql.log], ['MySQL 8.0', 3399, { file: 'D:\\My Data\\server.err' }]);
  assert.deepEqual([maria.name, maria.port], ['MariaDB', 3306]);
});

test('reads Apache settings with names in them, and groups a WAMP bundle', (t) => {
  const home = join(tempDir(t), 'wamp64', 'bin', 'apache');
  put(join(home, 'conf', 'httpd.conf'), `Define INSTALL_DIR D:/wamp64\nListen 0.0.0.0:8088\nErrorLog "\${INSTALL_DIR}/logs/apache_error.log"\n`);
  const [apache] = toolsFromServices([service('wampapache64', `"${home}\\bin\\httpd.exe" -k runservice`)]);
  assert.deepEqual([apache.name, apache.group, apache.port, apache.log], ['Apache', 'WAMP', 8088, { file: 'D:\\wamp64\\logs\\apache_error.log' }]);
});

test('reads the section WAMP names after the service', (t) => {
  const ini = put(join(tempDir(t), 'my.ini'), '[client]\nport=1\n[wampmariadb64]\nport =3307\nlog_error="c:/wamp64/logs/mariadb.log"\n[mysqldump]\nport=9\n');
  const [maria] = toolsFromServices([service('wampmariadb64', `C:\\wamp64\\bin\\mysqld.exe --defaults-file=${ini} wampmariadb64`)]);
  assert.deepEqual([maria.port, maria.log, maria.group], [3307, { file: 'c:\\wamp64\\logs\\mariadb.log' }, 'WAMP']);
});

test('leaves out services it does not know and copes with a PC that has none', () => {
  assert.deepEqual(toolsFromServices([service('GoogleUpdater'), service('LenovoVantageService')]), []);
  assert.deepEqual(toolsFromServices([]), []);
});

test('names several SQL Servers and web servers', () => {
  assert.deepEqual(toolsFromServices(['MSSQL$SQLEXPRESS', 'MSSQLSERVER', 'Tomcat10', 'nginx', 'RabbitMQ'].map((n) => service(n))).map((i) => i.name),
    ['SQL Server', 'SQL Server SQLEXPRESS', 'nginx', 'Tomcat 10', 'RabbitMQ']);
});

test('finds only the apps that are there: in usual folders, on PATH, or from the Start menu', (t) => {
  const dir = tempDir(t);
  const env = { LOCALAPPDATA: join(dir, 'local'), ProgramFiles: join(dir, 'programs'), Path: join(dir, 'bin') };
  put(join(env.ProgramFiles, 'JetBrains', 'WebStorm 2025.3', 'bin', 'webstorm64.exe'));
  const newest = put(join(env.ProgramFiles, 'JetBrains', 'WebStorm 2026.10', 'bin', 'webstorm64.exe'));
  put(join(env.ProgramFiles, 'JetBrains', 'WebStorm 2026.2', 'bin', 'webstorm64.exe'));
  const podman = put(join(dir, 'bin', 'podman.exe'));
  const postman = put(join(dir, 'odd place', 'Postman.exe'));
  const tools = toolsFromFiles({ env, links: [{ name: 'Postman', exe: postman }, { name: 'Gone', exe: 'C:\\gone\\Insomnia.exe' }] });
  assert.deepEqual(tools.map((i) => [i.id, i.kind, i.exe]), [['podman', 'podman', podman], ['webstorm', 'app', newest], ['postman', 'app', postman]]);
});

test('a missing Windows folder name is not an error', () => {
  assert.deepEqual(findFiles('%NOT_HERE%\\x.exe', {}), []);
  assert.deepEqual(onPath('x.exe', {}), []);
});

test('reads this PC without knowing it, and says so when Windows does not answer', async () => {
  const detector = createDetector({ run });
  await detector.refresh();
  assert.match(detector.account().sid, /^S-1-/);
  assert.deepEqual(detector.problems(), []);
  assert.ok(detector.items().every((i) => i.id && i.name && i.group));
  const broken = createDetector({ run: async () => ({ code: 1, stdout: '', stderr: '' }), env: {} });
  await (await broken.refresh()).rest;
  assert.equal(broken.problems().length, 2);
});
