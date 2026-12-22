const SECRET_NAME = /pass|pwd|secret|token|key|credential|auth|private|salt|cookie|signature|cert/i;
const SECRET_VALUE = /^(eyJ[\w-]+\.|sk-|gh[pousr]_|AKIA|-----BEGIN)/;
export const HIDDEN = '••••••';

/** Hides a setting's value if its name or shape says it is a secret, and passwords inside addresses. */
export function hideSecret(name, value) {
  if (value && (SECRET_NAME.test(name) || SECRET_VALUE.test(value))) return HIDDEN;
  return value
    .replace(/([a-z][\w+.-]*:\/\/[^\s:/@]*):[^\s/]+@/gi, `$1:${HIDDEN}@`)
    .replace(/((?:pass(?:word)?|pwd|secret|token|accountkey|sharedaccesskey)\s*=\s*)[^;&\s]+/gi, `$1${HIDDEN}`);
}

const DATABASES = {
  5432: (e) => ['postgresql', e.POSTGRES_USER ?? 'postgres', e.POSTGRES_DB ?? e.POSTGRES_USER ?? 'postgres'],
  3306: (e) => ['mysql', e.MYSQL_USER ?? e.MARIADB_USER ?? 'root', e.MYSQL_DATABASE ?? e.MARIADB_DATABASE ?? ''],
  27017: (e) => ['mongodb', e.MONGO_INITDB_ROOT_USERNAME ?? '', e.MONGO_INITDB_DATABASE ?? ''],
  6379: () => ['redis', '', ''],
  5672: (e) => ['amqp', e.RABBITMQ_DEFAULT_USER ?? 'guest', ''],
  9042: () => ['cassandra', '', ''],
};

// These speak their own language too, but have no common form of address.
const OTHERS = new Set([1433, 1521, 1883, 3050, 9092, 11211]);

/** The address a program on this PC uses to connect, without its password. */
export function addressOf(inside, host, env = null) {
  const known = DATABASES[inside];
  if (!known) return OTHERS.has(inside) ? `localhost:${host}` : `http://localhost:${host}`;
  const [scheme, user, database] = known(env ?? {});
  // For a database installed on Windows only the port is known, so no user or database is made up.
  return env ? `${scheme}://${user ? `${encodeURIComponent(user)}@` : ''}localhost:${host}/${encodeURIComponent(database)}` : `${scheme}://localhost:${host}`;
}

const RESTART = { always: 'Always', 'unless-stopped': 'Unless you stop it', 'on-failure': 'After an error', no: 'Never', '': 'Never' };
const real = (time) => (time && !time.startsWith('0001-') ? time : null);

/** The useful part of an engine's full answer about one container. Secrets never leave the server. */
export function readContainerDetails(c) {
  const env = (c.Config?.Env ?? []).map((entry) => {
    const at = entry.indexOf('=');
    return at < 0 ? [entry, ''] : [entry.slice(0, at), entry.slice(at + 1)];
  });
  const values = Object.fromEntries(env);
  const ports = Object.entries(c.NetworkSettings?.Ports ?? {}).filter(([name, hosts]) => name.endsWith('/tcp') && hosts?.length)
    .map(([name, hosts]) => [Number.parseInt(name, 10), Number(hosts[0].HostPort)]);
  const state = c.State ?? {};
  const limits = c.HostConfig ?? {};
  return {
    addresses: ports.map(([inside, host]) => addressOf(inside, host, values)),
    settings: env.map(([name, value]) => ({ name, value: hideSecret(name, value) })).sort((a, b) => a.name.localeCompare(b.name)),
    storage: (c.Mounts ?? []).map((m) => ({ from: m.Type === 'volume' ? m.Name : m.Source, to: m.Destination, kind: m.Type, readOnly: m.RW === false })),
    networks: Object.entries(c.NetworkSettings?.Networks ?? {}).map(([name, n]) => ({ name, address: n.IPAddress || null })),
    restarts: c.RestartCount ?? 0, restartPolicy: RESTART[limits.RestartPolicy?.Name ?? ''] ?? limits.RestartPolicy.Name,
    created: real(c.Created), started: real(state.StartedAt), finished: state.Running ? null : real(state.FinishedAt),
    exitCode: state.Running ? null : state.ExitCode ?? null, outOfMemory: Boolean(state.OOMKilled), memoryLimit: limits.Memory || null,
  };
}
