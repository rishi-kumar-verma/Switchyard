# Dev control panel: design

Date: 2026-12-21
Status: approved and built

## Purpose

One local web page that starts, stops and shows logs for all the development
software on this Windows 11 PC: databases, WAMP, Docker, project dev servers
and desktop apps.

### Success looks like

- Every tool shows its real state within 3 seconds of a change, including
  changes made outside the panel.
- Services start and stop without an admin prompt after the one-time setup.
- Stopping a dev server leaves none of its child processes behind.
- When something fails to start, the panel shows why, next to its latest logs.

### Not in the first version

Tray icon, access from other devices, database settings editor, starting the
panel with Windows, and changing which services start with Windows. PostgreSQL
and MongoDB keep starting automatically, as they do now.

## Tools managed

| Id | Kind | Target | Port | Log source |
|---|---|---|---|---|
| postgres | service | `postgresql-x64-15` | 5432 | newest `postgresql-*.log` in `C:\Program Files\PostgreSQL\15\data\log` |
| pgagent | service | `pgagent-pg15` | none | panel events only |
| mongodb | service | `MongoDB` | 27017 | `C:\Program Files\MongoDB\Server\7.0\log\mongod.log` |
| apache | service | `wampapache64` | 80 | `C:\wamp64\logs\apache_error.log` |
| mysql | service | `wampmysqld64` | 3306 | `C:\wamp64\logs\mysql.log` |
| mariadb | service | `wampmariadb64` | 3307 | `C:\wamp64\logs\mariadb.log` |
| docker | docker | Docker Desktop | none | panel events only |
| (each container) | container | found through `docker ps -a` | as published | `docker logs` |
| (each project) | project | command entered by the user | optional | captured output |
| vscode | app | `%LOCALAPPDATA%\Programs\Microsoft VS Code\Code.exe` | none | panel events only |
| android-studio | app | `C:\Program Files\Android\Android Studio\bin\studio64.exe` | none | panel events only |
| postman | app | `%LOCALAPPDATA%\Postman\Postman.exe` | none | panel events only |
| pgadmin | app | `C:\Program Files\pgAdmin 4\runtime\pgAdmin4.exe` | none | panel events only |
| compass | app | `%LOCALAPPDATA%\MongoDBCompass\MongoDBCompass.exe` | none | panel events only |

"Panel events" are lines the panel writes itself, such as "Started" or
"Stop failed: access denied".

Two copies of pgAdmin are installed. The panel uses the standalone one, not the
one bundled with PostgreSQL 15.

## Architecture

A Node.js 22 program with no npm dependencies serves a plain HTML, CSS and
JavaScript page at `http://localhost:4600`. There is no build step.

```
browser page  <-- fetch and streamed updates -->  HTTP server
                                                      |
                                                   manager
                                                      |
                     +------------+-----------+-------+------+
                  services      docker     projects        apps
```

| Unit | Job | Depends on |
|---|---|---|
| `server/index.js` | Starts everything, handles shutdown | all units |
| `server/http.js` | Routes, static files, streaming | security, manager |
| `server/security.js` | Decides whether a request is allowed | nothing |
| `server/config.js` | Loads, validates and saves settings | file system |
| `server/manager.js` | State, ordering, Start all, Stop all | adapters |
| `server/adapters/service.js` | Windows services through `sc.exe` | command runner |
| `server/adapters/docker.js` | Docker Desktop and containers | command runner |
| `server/adapters/project.js` | Dev server processes | process spawning |
| `server/adapters/app.js` | Desktop apps | command runner, program list |
| `server/program-list.js` | Names of running programs | PowerShell helper |
| `server/logs/buffer.js` | Last 2,000 lines per tool, with subscribers | nothing |
| `server/logs/tail.js` | Follows a log file | file system |
| `public/` | The page | HTTP API |

Each adapter offers the same four functions: `status`, `start`, `stop` and
`logs` (the last one only where the tool has output of its own). The app adapter
adds `forceStop`. The command runner is passed in, so adapters can be tested without
touching real services.

### States

`stopped`, `starting`, `running`, `stopping`, `failed`, `unavailable`.
`unavailable` means the tool is not installed, or its parent is not running
(for example, a container while Docker is stopped).

State is polled every 2 seconds while a page is open, and not otherwise.
Polling uses `sc.exe query`, `docker ps` and one small PowerShell helper that stays
open and lists running programs. Measured on this PC, the helper answers in about
20 ms. `tasklist` takes 1,200 ms, too slow to meet the 3-second target. Docker gets
2.5 seconds to answer. If it does not, its last known state is kept.

## Behaviour

### Services

- Start and stop use `sc.exe`, then wait up to 30 seconds for the new state.
- Windows records no dependency between pgAgent and PostgreSQL, so the panel
  enforces it: starting pgAgent starts PostgreSQL first, and stopping PostgreSQL
  stops pgAgent first.
- "Access denied" shows a message pointing to the one-time setup.

### Docker

- `docker desktop start` and `docker desktop stop` control Docker Desktop.
- Containers are listed only while Docker is running. Each has Start, Stop and
  Restart.
- Stopping Docker Desktop also stops every container, and the button says so.

### Project dev servers

- The form takes a name, folder, command and optional port. If the folder has a
  `package.json`, its scripts are offered as suggestions.
- The command runs through `cmd.exe` in the project folder, because `npm` and
  `pnpm` are command scripts on Windows.
- If the port is already in use, the panel names the program using it and does
  not start. It never stops that program.
- Stop ends the whole process tree with `taskkill /T /F`. Windows has no
  dependable gentle stop for a console program without its own window.
- Output is kept in memory and saved to `data/logs/<id>.log`. The file rotates at
  5 MB, keeping one previous file.
- Running process ids and their start times are saved. If the panel crashes, the
  next launch matches both values, shows survivors as running, and lets the user
  stop them. Their earlier output comes from the saved log file.

### Desktop apps

- An app is running when a process with its executable name exists.
- Stop asks the app to close normally, so unsaved-work prompts still appear.
- If it is still open after 10 seconds, the panel says it is waiting for the app
  and offers **Force stop**, which needs a confirmation.

### Start all and Stop all

- Each tool has an "include in Start all / Stop all" tick box.
- Ticked by default: PostgreSQL, pgAgent, MongoDB and newly added projects.
- Start order: services, Docker, projects, apps. Stop order is the reverse.
- One failure does not stop the rest. The panel lists what failed at the end.

### Logs

- Opening a tool shows its last 500 lines, then follows new ones.
- Search filters lines. Pause stops scrolling without losing lines. Clear empties
  the view only and never touches a log file.
- File following handles truncation, and switches to the newest PostgreSQL file
  when a new one appears.
- Log text is always inserted as plain text, never as HTML. Colour codes are
  removed.

### Opening and closing the panel

- `start-devpanel.cmd` starts the server and opens the browser. If the panel is
  already running, it only opens the browser.
- Closing the browser tab changes nothing.
- **Shut down panel** stops the project dev servers, then exits. Services, Docker
  and apps keep running.

## Security

The panel can run commands, so other websites and devices must not reach it.

- It listens on `127.0.0.1` only.
- Requests whose `Host` is not `localhost:4600` or `127.0.0.1:4600` are refused.
  This blocks DNS rebinding.
- Every API call needs a random token created at each launch and embedded in the
  page. Other sites cannot read it, because the server sends no CORS headers.
  Cookies are not used: browsers share them between all `localhost` ports, so
  other dev servers would receive them.
- Requests that change something must also have a matching `Origin`.
- Tool ids are looked up in the known list. Text from a request is never placed
  in a command line. The one exception is the project command the user enters,
  which is a command by design.

### One-time permission setup

`setup-permissions.cmd` runs `scripts/setup-permissions.ps1`. The user runs it, and
it shows one admin prompt. With `-Preview` it only shows what would change.
For the six services only, it:

1. Saves the current permissions to `data/service-permissions-backup.json`. An
   existing backup is never overwritten.
2. Adds one entry giving the user's own account the right to start and stop.
   Existing entries stay as they are.
3. Reads the permissions back and reports the result for each service.

It gives no right to change a service's settings or program path.

`scripts/undo-permissions.ps1` removes exactly the entry that setup added and
leaves the rest alone. It does not apply the backup file: that file can be edited
without admin rights, so an admin script must not trust it. The backup is there
for reference and manual recovery.

Trade-off, accepted in chat: any program running as the user can then also start
or stop these six services.

## Settings

Defaults live in `config.default.json`. The user's settings live in
`data/config.json`, which git ignores. Saving writes a temporary file and then
renames it, so a crash cannot leave a half-written file. If the settings file is
invalid, the panel shows the error and leaves the file alone.

## API

| Method and path | Purpose |
|---|---|
| `GET /api/state` | All tools and their states |
| `GET /api/events` | Streamed state changes |
| `GET /api/items/:id/logs` | Recent lines, then streamed new ones |
| `POST /api/items/:id/start`, `/stop`, `/restart`, `/force-stop` | Control one tool |
| `PUT /api/items/:id/include` | Set the Start all tick box |
| `POST /api/start-all`, `/api/stop-all` | Control all ticked tools |
| `POST /api/projects`, `PUT` and `DELETE /api/projects/:id` | Manage projects |
| `POST /api/project-scripts` | Suggest commands from a folder's `package.json` |
| `POST /api/shutdown` | Shut down the panel |
| `GET /api/ping` | Lets a second launch recognise a running panel. Needs no token and reveals nothing else |

Deleting a project removes it from the panel only. Its folder is untouched.

## Testing

Automated tests use Node's built-in test runner:

- **Unit:** settings, security rules, log buffer, file following, ordering, and
  each adapter against recorded command output.
- **Integration:** a small test server that launches a child process, to prove
  output capture, port conflict detection and full process tree shutdown.
- **HTTP:** wrong host, missing token and wrong origin are all refused.

Then a check in a real browser of the page, live logs and the project form.

Live checks on real services start with MariaDB, which is currently stopped. The
user is asked before any test that stops a running database, and VS Code is not
closed during testing.
