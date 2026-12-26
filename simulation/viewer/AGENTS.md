# AGENTS.md — `viewer/`: browser UI and local server

`bun sim view [--port 5173] [--host ...]` (or `make view` from the repo root) starts
`server.ts`: a `Bun.serve` app. Pages are `.html` files imported into the server and bundled by
Bun (each `.html` pulls its `.ts` and `.css`); no separate build step, no framework — plain TS + DOM
+ 2D canvas. Page scripts may import browser-safe modules from `../src/` (e.g. `src/field/spec.ts`,
`src/field/hive.ts`, `src/replay/format.ts` types) — keep those free of Node/Bun APIs.

## Pages

| URL | Files | What |
|---|---|---|
| `/` | `home.*` | Cards for each simulation from `/api/sims` (`sims/registry.ts`). |
| `/autos` | `autos.*` | Per bot: each auto's code versions, scores on `train`, Score / Details / run a version. |
| `/match` | `index.html`, `app.ts`, `camera-view.ts`, `style.css` | Replay viewer (top/3D view, camera panel, telemetry, events, charts) + Bot → Auto → Past run / Simulate bar. `?replay=<file>&t=&cam=big&zoom=&at=`. |
| `/teleop` | `teleops.*` | The TELEOP OpModes (chosen bot's first), each with Practice → / Match → links to the field page, and the recent sessions (from `/api/replays`). Old `/teleop?replay=` links go to `/teleop/field`. |
| `/teleop/field` | `teleop.html`, `teleop.ts` (+ `app.ts`, `style.css`) | One TELEOP on one bot (`?opmode=&robot=&mode=practice\|match`, or `?replay=`): mode switch (practice: alone, no clock or score, `body.practice` hides the match-only controls; match: 2:00, scored), start, partner/opponent levels and bots, NECTAR entry, seed; keyboard / Gamepad API → `gamepad1/2` over a WebSocket, live field from `app.ts` (`viewer.liveBegin/liveAppend/liveFinish`: a replay that grows), this TELEOP's past sessions. `app.ts` skips the match run bar and its playback keys when `body.teleop`. |
| `/dashboard` | `dashboard.*` | Optimization: progress, leaderboard with diffs, per-scenario runs. |
| `/launcher` | `launchers.*` | Every launcher design with its latest reliability report. |
| `/launcher/design?design=` | `launcher.*` | One launcher: studies (report, sweep, angles), saved runs, parts. |

## APIs

Route modules per simulation, merged in `server.ts`:

- `server.ts` itself: `/api/sims`, `/api/tags` (tag36h11 images), `/api/sets`, `/api/leaderboard`,
  `/api/progress`, `/api/variant/:name`, `/api/batch/:id/runs`, `/api/replays`, `/api/replays/*`.
- `sims/match-api.ts`: `/api/match/options`, `POST /api/match/run` (runs a match in-process,
  writes the replay to `runs/`, records `match_runs`).
- `sims/autos-api.ts`: `/api/autos/*` (options, list, runs, diff, source, score jobs).
- `sims/launcher-api.ts`: `/api/launcher/*` (designs, starts, runs, report/sweep/angles jobs).
- `sims/teleop-api.ts`: `/api/teleop/options`, and the WebSocket `/api/teleop/live` (upgraded in the
  server's `fetch`): one live match per connection, run in a worker (`src/cli/teleop-worker.ts`);
  the page's pad state goes to the worker through a SharedArrayBuffer (`src/cli/teleop-live.ts`).

Long-running work (scoring a version, launcher studies) runs as in-memory **jobs**; pages poll
`.../jobs`. Data comes from `runs/results.sqlite` (via `src/batch/*`) and files in `runs/`.
Each route module's header comment lists its endpoints — keep it current.

## Adding a page or simulation

Write `<page>.html/.ts/.css`, import the HTML in `server.ts` and add its route; put its API in
`sims/<id>-api.ts` and spread its routes into the server; add/extend the entry in
`sims/registry.ts` so the home page links it. Document user-facing behaviour in `../README.md`.

On `/teleop/field`, `app.ts` shows a practice replay (`meta.teleop.mode` "practice") with an elapsed clock and no score or scoreboard; for a match, `renderScoreboard(t)` fills `#scoreboard` at the current time: the
breakdown from `score[].detail`, penalties from `foul` events, and "points awarded" derived from
consecutive samples (`pointLog`).

`app.ts` draws every robot of a replay (scene objects of type `robot`: the first is ours, the
others in their alliance colour with their label), on ours the elements it holds (`drawHeld`, AUTO and
TELEOP) and in TELEOP its mechanisms' state (`drawMechanisms`), and each FLOWER's contents from `replay.flowers`.

`bot-status.ts` (no DOM) reads what our robot holds and does at a time from the replay: `heldAt`
(channels `held.*`, or events in older replays) and `statusAt` (`intake`, `gateOpen.*`, `ramp`,
`flywheel*`, `power.*` with `SceneObject.mechanisms`). `teleop.ts` `renderStatus` shows it in the strip
above the field, with key hints from `/api/teleop/options` `controls`; `renderKeys` lists the keys under
Driving, Intake and Shooting (`keyGroup`), the rest folded under Other keys.

Tests: `tests/teleop-controls.test.ts`, `tests/match-api.test.ts`, `tests/autos.test.ts`, `tests/camera-view.test.ts`, `tests/teleop.test.ts` (API/data
level; there are no browser tests — check pages by running `bun sim view`).
