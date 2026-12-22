# Any Windows PC, and more help for developers

The panel listed the exact services and folders of one PC. It now finds them.

## Finding tools

- `server/catalog.json` says what to look for: service name patterns, usual places of
  apps with `*` for versions, and command-line tools. `server/detect.js` does the looking.
- Services come from Windows. Port and log are read from each server's own settings
  (postgresql.conf, mongod.cfg, my.ini, httpd.conf), with the usual port as a fallback.
- Apps are looked for in the usual places, then on PATH, then in the Start menu. The Start
  menu can take seconds, so the page opens before that is done.
- Services the catalog does not know are not shown, but can be added by hand.
- Tools the user added, hidden tools and the projects folder are in `data/config.json`.
- Text that Windows translates is never matched. States and ports are read by position.

## Permission setup

- `scripts/list-services.js` gives the setup the same list as the page. The names are
  checked against plain characters before they go to the part that runs as administrator.
- The page shows which services still need it, and opens the setup. The user approves it.

## Safety of the new actions

- A port's program is ended only if it is the user's own, still holds the port, and has
  the start time the page showed. Windows, services, WSL and containers are refused.
- Folders are opened only if they are in the projects folder or a project of the panel.
  They are passed as the folder to start in, not as part of a command.
- Git is only read, without locks and without a repository's own monitor program.
- Secrets of containers are hidden in `server/details.js`, before they leave the server.
