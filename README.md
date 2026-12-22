# Dev panel

One local page that starts, stops and shows logs for your development tools:
PostgreSQL, pgAgent, MongoDB, WAMP, Podman and Docker with their containers, your
projects' dev servers, VS Code, Android Studio, Postman, pgAdmin, MongoDB Compass
and Podman Desktop.

## Use it

1. **Once:** double-click `setup-permissions.cmd` and approve the Windows prompt.
   This lets your account start and stop the six database and WAMP services.
   Without it, everything else works, but those services cannot be controlled.
2. Double-click the **Dev panel** shortcut on your desktop, or `start-devpanel.cmd`.
   The page opens at <http://localhost:4600>.

A small window named "Dev panel" stays open while the panel runs. Closing it, or
choosing **Shut down panel**, stops the projects you started from the panel.
Databases, containers and apps keep running.

## Containers

- Containers of one compose project form a group. Starting a group follows the order
  its compose file asks for: it waits until a database is healthy or a setup step is
  done before starting what needs it.
- **Restart** on a group leaves finished setup containers alone. **Start** on a
  stopped group runs them again.
- Choose a group, or Podman or Docker itself, to see all its containers in one table,
  with graphs of their processor, memory and network use. **Logs** in a row opens that
  container. The **Logs** tab shows them mixed, or one that you choose from the list.
- The graphs cover up to five minutes and are only measured while the page is open.
  100% processor is one core, as in `podman stats`.
- Stopping Podman or Docker Desktop also stops its containers. The panel asks first.
- The panel never deletes containers, images or data.
- It uses the Podman machine `podman-machine-default` and Docker Desktop.

## Good to know

- **Start all** and **Stop all** act on ticked tools only. Tick a container group to
  include it.
- Keep the panel open in one or two browser tabs at most. Each tab holds two live
  connections, and browsers allow six.
- Stopping a project ends it and everything it launched, at once.
- Apps are asked to close normally, so they can still ask about unsaved work.
- PostgreSQL and MongoDB still start with Windows by themselves.
- Your projects and ticks are saved in `data/config.json`, and project output in
  `data/logs/`.

## What the permission setup changes

It adds one entry to the permissions of six services: `postgresql-x64-15`,
`pgagent-pg15`, `MongoDB`, `wampapache64`, `wampmysqld64` and `wampmariadb64`. The
entry lets your account start and stop them. It cannot change their settings. Any
program running as you can then start or stop them too.

- See what it would do, without changing anything: `.\setup-permissions.cmd -Preview`
- Reverse it: double-click `undo-permissions.cmd`

## Change it

- Requires Node.js 22 or newer. There is nothing to install or build.
- The list of built-in tools is in `config.default.json`.
- Run the tests: `npm test`
- Design: `docs/superpowers/specs/2026-12-21-dev-control-panel-design.md` and
  `docs/superpowers/specs/2026-12-22-containers-and-page-design.md`
