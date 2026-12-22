# Containers and page update

Status: approved and built on 2026-12-22. Extends `2026-12-21-dev-control-panel-design.md`
and replaces what it says about Docker and the page layout.

## Containers

- One adapter (`server/adapters/engine.js`) serves Docker and Podman. Both answer the
  same HTTP API on a named pipe, used for listing, starting, stopping and logs. Only
  turning the engine on or off runs a program (`docker desktop`, `podman machine`).
- The panel does not run `docker.exe` to read the state. That opens
  `.docker\config.json`, and Docker Desktop fails to start with "Access is denied" if
  the file is open while it replaces it. This is the likely cause of the failed start
  on 2026-12-21; it is not confirmed by a successful start.
- `server/groups.js` groups containers by the compose project label and starts and stops
  them in `depends_on` order, waiting for `service_healthy` and
  `service_completed_successfully` for up to 90 seconds.
- Exit code 0 is "Finished", 130, 137 and 143 are "Stopped", anything else is failed.
- A group is complete when something runs and every other container finished with code 0.
  Start all leaves complete groups alone.
- Groups can be ticked. The tick is saved as `group:<engine>:<project>`.
- Nothing is ever deleted.

## Page

- Counts of running, stopped and failed at the top act as filters. Tabs filter by type,
  and the search looks at name, image and port. Groups are not counted themselves.
- Sections and groups fold, and the choice is remembered in the browser.
- Log lines are marked as warning or error from their text (`public/log-level.js`), with
  filters, wrapping, copy and download.
- Light and dark follow Windows until the button is used.
- Up to 820 px wide, the page shows the list or one tool at a time.

## Usage graphs and logs per container (added the same day)

- While a page is open, the panel reads every running container's counters each 3
  seconds (`/containers/<id>/stats?one-shot=true`) and turns them into rates in
  `server/usage.js`. Five minutes are kept in memory. Nothing is written to disk.
- Usage travels on the existing `/api/events` stream, so it takes no extra connection.
- A restart, a missing answer or a long pause leaves a gap instead of a made-up value.
- Groups and engines open on a table of their containers with bars for processor and
  memory, compared with the busiest one. The graphs above add up the running ones.
- A container shows its own graphs above its own log.
- Docker counts cached files as memory. They are taken off, as `docker stats` does.
