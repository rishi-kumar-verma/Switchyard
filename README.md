# Switchyard

One local page that starts, stops and shows logs for the development tools on your PC.
It works on any Windows 10 or 11 PC and finds the tools by itself, whatever their
version or folder: databases, web servers, WAMP, XAMPP, Laragon, Podman and Docker
with their containers, code editors and other developer apps.

## Use it

You need [Node.js](https://nodejs.org) 22 or newer. There is nothing else to install.

1. Copy this folder to the PC, for example with Git. Leave out `data/`: it holds the
   settings of one PC.
2. Double-click `start-switchyard.cmd`. The page opens at <http://localhost:4600>.
   `create-shortcut.cmd` puts a shortcut on your desktop.
3. **Once:** choose **Allow control** on the page and approve the Windows prompt. This
   lets your account start and stop the database and web server services that were
   found. Without it, everything else works. `setup-permissions.cmd` does the same.

A small window named "Switchyard" stays open while the panel runs. Closing it, or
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
- It works with any Podman machine and with Docker Desktop.
- **Details** of a container shows how to connect to it, its settings, storage, networks
  and restarts. Passwords and other secrets are hidden before they reach the page. That
  goes by name and shape, so an unusual one may still show.

## The other pages

- **Projects:** choose the folder where you keep your projects. The page lists them with
  their Git branch, uncommitted changes and last commit, and opens them in your editor,
  a terminal or File Explorer. **Add** lets you start and stop one from the panel.
- **Ports:** which program holds each port, and which of the usual ones are free. **Stop**
  ends a program of yours that blocks one. Windows' own programs and services are kept.
- **System:** processor, memory and disk use, and the versions of your tools. **Copy as
  text** is handy for bug reports.
  - **Update** installs a newer version with winget, npm or pip. It is only offered for the
    copy you really use. Database servers are left out, because a new major version may not
    read your old data. Opening the page asks winget, npm and pip what is new.
  - **Use this one** puts another copy of a tool first on PATH. **Folders on PATH** adds and
    removes folders on your own list. The last change can be undone.
  - **Manage** shows what each process of a program runs and what started it. Close the
    program, or end a single process, to free memory.
- **The bell** lists tools that crashed or stopped unexpectedly while the page was open,
  and can show a Windows notification for each.

## Tools it did not find

**Add tool** lists every app in the Start menu and every service that is not part of
Windows. You can also give the path of a program. **Hide** takes a tool off the page.

## Good to know

- **Start all** and **Stop all** act on ticked tools only. Tick a container group to
  include it.
- Keep the panel open in one or two browser tabs at most. Each tab holds two live
  connections, and browsers allow six.
- Stopping a project ends it and everything it launched, at once.
- Apps are asked to close normally, so they can still ask about unsaved work. Some
  only close their window and stay in the background; the panel says so and offers **Force stop**.
- Services that start with Windows still do so.
- Your projects and ticks are saved in `data/config.json`, and project output in
  `data/logs/`.

## What the permission setup changes

It adds one entry to the permissions of each service the panel lists. The entry lets
your account start and stop it. It cannot change its settings. Any program running as you
can then start or stop it too. After installing another database, allow control again.

- See what it would do, without changing anything: `.\setup-permissions.cmd -Preview`
- Reverse it: double-click `undo-permissions.cmd`

## Change it

- The services, apps and version checks it knows are in `server/catalog.json`. One line
  adds a tool.
- Another port: set `SWITCHYARD_PORT` before starting.
- Run the tests: `npm test`
- Design: `docs/superpowers/specs/2026-12-21-dev-control-panel-design.md` and
  `docs/superpowers/specs/2026-12-22-containers-and-page-design.md`, and
  `docs/superpowers/specs/2026-12-22-any-windows-pc-design.md`
