# Dev control panel implementation plan

> **For agentic workers:** use superpowers:executing-plans to work through this
> task by task. Steps use checkbox syntax for tracking.

**Goal:** a local web page that starts, stops and shows logs for every
development tool on this PC.

**Architecture:** a Node.js HTTP server on `127.0.0.1:4600` serves a plain page
and a small JSON API. A manager holds state and ordering, and hands work to one
adapter per kind of tool. Live updates are newline-delimited JSON over `fetch`.

**Tech stack:** Node.js 22 built-ins only, `node:test`, plain HTML, CSS and JS.

**Spec:** `docs/superpowers/specs/2026-12-21-dev-control-panel-design.md`

**About this plan:** it is executed by its author in one session, so it fixes
interfaces, behaviour and test cases, and leaves the code itself to the
repository instead of repeating it here.

## Global constraints

- No npm dependencies and no build step.
- Listen on `127.0.0.1` only. Port 4600, or `DEVPANEL_PORT` for tests.
- User data goes in `data/`, or `DEVPANEL_DATA` for tests. Git ignores it.
- Never launch PowerShell on each poll. One helper stays open to list programs.
- Request text never reaches a command line, except the project command.
- Log text is shown with `textContent`, never as HTML.
- Never stop a program the user did not ask to stop.
- Every task: failing test first, watch it fail, implement, watch it pass, commit.

## Shared shapes

```
Item     { id, kind: 'service'|'docker'|'project'|'app', name, group, port?,
           include, requires?: string[], ...kind-specific fields }
Status   { state: 'stopped'|'starting'|'running'|'stopping'|'failed'|'unavailable',
           detail?: string }
Line     { n, t, stream: 'out'|'err'|'panel', text }
run(file, args, { timeoutMs }) -> Promise<{ code, stdout, stderr }>   never rejects
adapter  { status(items) -> Map<id, Status>, start(item), stop(item) }
           start and stop reject with a message fit to show the user
```

## Task 1: foundations

Files: `package.json`, `config.default.json`, `server/run.js`,
`server/config.js`, `server/security.js`, `server/logs/buffer.js`,
`server/logs/tail.js`, `server/logs/rotate.js`, matching files in `test/`.

- [x] `LogBuffer(limit=2000)`: `push(text, stream)`, `recent(n)`, `subscribe(fn)`,
      `clear()`. Tests: keeps the newest lines at the limit, removes colour codes,
      splits multi-line text, unsubscribes.
- [x] `Tail({ resolvePath, onLines })`: `start()`, `stop()`. Tests: reads the end of
      a large file from a whole line, follows appends, joins a line written in two
      parts, handles truncation, switches to a newer file, resumes where it left off,
      copes with a missing file.
- [x] `RotatingFile(path, maxBytes)`: `write(text)`. Test: rotates, keeps one old file.
- [x] `createConfig({ defaultsPath, userPath })`: `items()`, `setInclude`,
      `addProject`, `updateProject`, `removeProject`, `error`. Tests: defaults on
      first run, saved values survive a reload, invalid file is reported and not
      overwritten, unique ids, rejects a missing folder, empty command, bad port.
- [x] `checkRequest({ method, headers, token, port })` returns `null` or a refusal.
      Tests: wrong host, missing token, wrong token, wrong origin, missing origin on
      a change, and the accepted cases.

## Task 2: adapters

Files: `server/adapters/{service,docker,project,app}.js`, `server/ports.js`,
`server/env.js`, `test/fixtures/dev-server.js`.

- [x] Service: tests use output recorded from this PC. State parsing, unknown
      service is `unavailable`, access denied points to the setup script, start waits
      for `RUNNING`, a service that stops straight away is reported, already running
      is not an error.
- [x] App: running by executable name, not installed is `unavailable`, stop never
      passes `/F`, `forceStop` does, stop reports when the app is still open.
- [x] Docker: engine off is `stopped`, no `docker.exe` is `unavailable`, parses
      containers, containers use the id from Docker and not from the request.
- [x] Project: real processes, no mocks. Captures output, saves it, reports a
      failing command, refuses a busy port and names its owner, stops the whole
      process tree, finds survivors after a crash and ignores reused process ids.

## Task 3: manager

Files: `server/manager.js`.

- [x] Tests: pgAgent starts PostgreSQL first, stopping PostgreSQL stops pgAgent
      first, Start all order and Stop all reverse, only ticked tools, one failure
      does not stop the rest, a second identical request joins the first, an
      opposite request is refused, a failed start shows `failed` with the reason,
      log following runs only while someone is watching.

## Task 4: web server

Files: `server/http.js`, `server/index.js`, `server/project-scripts.js`.

- [x] Tests over real HTTP: refusals from the security rules, page carries the
      token, no CORS headers, path traversal refused, unknown id is 404, oversized
      body is 413, state stream, log stream, project create, edit and delete,
      script suggestions, shutdown stops projects.

## Task 5: page

Files: `public/index.html`, `public/style.css`, `public/app.js`.

- [x] Tool list by group, state lights with text, start, stop and restart.
- [x] Log view with search, pause and clear.
- [x] Project form, confirmations, Start all and Stop all with a failure list.
- [x] Check in a real browser at desktop and narrow widths.

## Task 6: launcher and scripts

Files: `start-devpanel.cmd`, `scripts/setup-permissions.ps1`,
`scripts/undo-permissions.ps1`, `scripts/create-shortcut.ps1`, `README.md`.

- [x] The permission text change lives in one function, tested against the six
      descriptors read from this PC: adds one entry, keeps the rest, running it
      twice changes nothing, undo returns the original text exactly.
- [ ] The user runs the setup. It is never run for them.

## Task 7: verification

- [x] Full test suite.
- [x] Browser check against the real tools, read-only first.
- [ ] Live service check with MariaDB after the user has run the setup.
