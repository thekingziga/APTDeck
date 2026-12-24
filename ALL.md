# AptDeck — Complete Project Handoff (`ALL.md`)

> **Read this file to pick up immediately where the previous AI agent left off.**
> This is the single self-contained reference covering what the owner asked for, every architectural and implementation decision, the full file map, exact protocols, security invariants, history, open issues, and Windows/GitHub gotchas.
> Also follow `AGENTS.md`: append a dated entry to the **Conversation log** in `CONTEXT.md` at the end of every session.

> ## v0.4.0 (2026-12-24): messaging, questions, internet access, two-factor login
> - **User asked for:** "all the features I would need, like a real thing", agents that connect from outside the local network,
>   the top 30 messaging services, and a Discord bot that asks before a reboot.
> - **`server/channels.js`:** 30 services as a table of `{ name, help, fields, send }`. To add one, add an entry. Secrets are never sent
>   to the browser (`publicChannels`). Telegram buttons use long polling, so no public address is needed.
> - **Questions:** `answersFor` / `answerApproval` in `server/actions.js` are shared by Discord, Telegram and the web (yes, tonight, later, no).
>   `rebootNeedChanged` also asks when a server updated itself, and closes the question (`expired`) after the reboot.
> - **Discord:** set up in Settings (`settings.discord` in the database wins over `DISCORD_*`). `/link CODE` allows a person. `/report` is new.
> - **`server/urls.js`:** PUBLIC_URL is the local address; `settings.remote.url` is the internet one. `blockedFromInternet` lets only agent paths
>   through there unless the panel is opened, and then sign-in needs two-factor login. Requests with `cf-ray` or `tailscale-funnel-request`
>   count as internet unless their host is PUBLIC_URL. **Do not weaken this.**
> - **Agent:** config has `hubs` (sent by the hub as `hub_urls`), tried in order, https first. With several addresses, a plain http hub must
>   prove itself (`/api/agent/proof`, HMAC with the token hash) before the agent sends its secret.
> - **Also:** `server/totp.js` (two-factor, recovery codes), `server/upkeep.js` (report, daily backups, 30-day history), CPU / memory alerts,
>   `public/settings.js` (all settings pages), compose profiles `cloudflare` and `tailscale`, `docs/remote.md`, `docs/notifications.md`.
> - **Tested for real:** 0.3.0 to 0.4.0 upgrade with data, agent moving between networks (Caddy as the internet side), ntfy, Gotify, email, every new page
>   in a browser. **Only tested with fakes (needs accounts):** Discord with a real token, Telegram, the other services, Cloudflare and Tailscale tunnels.
> - **Ideas left:** Prometheus export, saved commands, website / port checks, file manager, Discord roles per person.

> ## v0.3.0 (2026-12-23): Update Center is now AptDeck
> - **Same project, new name.** The local folder is still `PROJECT/Update_Center`. The app in
>   `PROJECT/auto-updater_thing` (Next.js + Go) is a retired prototype: do not continue it.
> - **Roles:** `users.role` = `viewer` / `operator` / `admin` (accounts from before are admins). `route()` in `server/api.js`
>   sets the lowest role: GET defaults to viewer, everything else to admin unless the route names a lower one. Job kinds,
>   hooks and RPC actions are checked again in the handler; the terminal in `server/ui.js`. CSS only hides buttons.
> - **Team:** `/api/users`, Settings -> Team. You cannot change yourself there, so one admin always remains. Role and password
>   changes and removal close live connections (`disconnectUser`, WebSocket code 4001).
> - **Audit:** sign-ins, team, policy, tags, host removal and install commands go to the `events` table with the username.
> - **Recovery:** `server/reset-password.js <username>`.
> - **Old names kept on purpose:** the hub still serves `/agent/uc-agent.py`, and the agent falls back to
>   `/etc/update-center/agent.json`, so pre-0.3.0 agents update themselves. `install.sh` and the `.deb` move them to the new name.
> - **Tested in containers:** fresh install, 0.2.2 agent self-update, both migrations, a real apt security upgrade, the browser
>   terminal, roles. **Not tested:** systemd service on a real machine, real reboot, Discord.

---

## 1. Project Overview & Owner Requirements

- **Owner:** Ziga (`thekingziga` on GitHub).
- **Target Fleet:** Multiple Debian/Ubuntu VPSes, Raspberry Pi 4 (arm64 / armv7 / armhf), home servers — designed to manage *any* Linux distro.
- **Core Goal:** A self-hosted control panel (Hub) + lightweight native Linux agent giving full remote management over outbound WebSocket (no open ports needed on managed servers, works behind NAT):
  - SSH-like browser root web terminal (`htop`, `btop`, `vim`, `journalctl -f`, etc.).
  - Package updates (list all pending, flag security updates, selective updates, holds, autoremove, exclude lists, pre/post hooks).
  - Flexible scheduling: visual day+time picker OR custom 5-field POSIX cron for both auto-updates and standalone recurring reboots; post-update reboot modes (`ask`, `window` maintenance window including overnight spans, `auto`, `never`); one-time scheduled reboots.
  - Full Linux & Docker controls: systemd/OpenRC service manager + `journalctl` logs, Docker container manager + logs + prune, process manager (sort by CPU/MEM + kill), host poweroff.
  - Fleet tools: host tags, dashboard search/tag filtering, bulk multi-host actions (check, update, security-only, clean, agent update, reboot, shell command).
  - Discord notifications (webhook or bot) **and** a slash-command bot with interactive Approve/Deny buttons for reboots and poweroffs.
  - **Automatic agent updates** whenever a newer agent is pushed to the Hub, plus manual update by command (Web UI, Discord, Linux CLI).
- **Non-Negotiable Rules (from owner & `AGENTS.md`):**
  1. **Hub-only Docker:** ONLY the Hub/website runs in Docker (`thekingziga/aptdeck`). Agents must **NOT** run in Docker — they are normal `.deb` packages (Debian/Ubuntu/RPi OS) or native Linux services (`systemd` / `OpenRC` / `cron` on other distros).
  2. **Agent constraints:** `agent/aptdeck-agent.py` must stay a single Python 3 file, **standard library only**, compatible with **Python 3.7+**.
  3. **Hub constraints:** Node.js `>=22.13` ESM, **no build step**, vanilla JS frontend in `public/`.
  4. **Never weaken the security model** (see Section 3.2).
  5. **Save all context to files:** append a dated entry to `CONTEXT.md`'s Conversation log at the end of every session.

---

## 2. Current State & Repository Layout (`v0.4.0`)

- **GitHub Repository:** `https://github.com/thekingziga/aptdeck` (branch `main`)
- **Local Workspace:** `D:\Users\zigav\Documents\PROJECT\Update_Center` (replaced the old Next.js + Go prototype in Session 4; clean git repo tracking `origin/main`)
- **Version:** `0.4.0` (in `package.json` and `agent/aptdeck-agent.py`; tag `v0.4.0`).
- **Dependencies (`package.json`):** `@xterm/addon-fit` (`^0.11.0`), `@xterm/xterm` (`^6.0.0`), `discord.js` (`^14.27.0`), `ws` (`^8.22.0` — patched via `npm audit fix`, **0 vulnerabilities**). Uses built-in `node:sqlite`, `node:crypto`, `node:zlib`, `node:http`, `node:test`.

### Complete File Map

| Path | Purpose |
|---|---|
| `AGENTS.md` / `CLAUDE.md` | Rules for AI agents (`CLAUDE.md` imports `CONTEXT.md` + `AGENTS.md`). |
| `CONTEXT.md` | Project goal, architecture, security model, and chronological session log (Sessions 1–6+). |
| `ALL.md` | This comprehensive standalone handoff document. |
| `README.md` | Public overview, screenshots (`docs/img/*.png`), quick start, docs index, roadmap, MIT license. |
| `LICENSE` | MIT license. |
| `package.json` / `package-lock.json` | Hub metadata (`0.2.2`), `engines.node >=22.13`, scripts: `start`, `test`, `build:deb`. |
| `.env.example` | Environment variable template for Hub & Docker Compose. |
| `.gitattributes` | Enforces LF line endings (`* text=auto eol=lf`), binary markers for `*.png`, `*.ico`, `*.woff`. |
| `.gitignore` / `.dockerignore` | Ignores `node_modules/`, `data/`, `dist/`, `.env`, `.context/transcripts/`, `__pycache__/`, `.DS_Store`. |
| `Dockerfile` | Multi-stage Hub image (`node:22-alpine` for `amd64`/`arm64`/`armv7` RPi support), non-root `USER node`, `VOLUME /data`, `HEALTHCHECK` on `/api/state`, runs `server/index.js` with `--disable-warning=ExperimentalWarning`. |
| `docker-compose.yml` | Hub Compose stack: `hub` (Watchtower-labeled), optional `--profile https` (`caddy:2-alpine`), optional `--profile autoupdate` (`nickfedor/watchtower:latest`, poll 300s). |
| `deploy/Caddyfile` | Auto-HTTPS reverse proxy config using `{$DOMAIN}` → `hub:8080`. |
| `.github/workflows/ci.yml` | CI workflow (**NEEDS MANUAL EDIT on GitHub** — see Section 5). |
| `.github/workflows/docker.yml` | Multi-arch Docker Hub release workflow on `v*` tags (**NEEDS MANUAL EDIT on GitHub** — see Section 5). |
| `.github/ISSUE_TEMPLATE/bug_report.md` | GitHub bug report template. |
| `.claude/settings.json` | Claude Code Stop hook invoking `scripts/save-transcript.py`. |
| **`server/index.js`** | HTTP server, static file serving (explicit `EXTRA` map for `/install.sh`, `/agent/aptdeck-agent.py`, `/vendor/xterm.*`), dynamic `.deb` endpoint `/agent/aptdeck-agent.deb`, security headers/CSP, `HEAD` support & `405` guard, WebSocket upgrade handler (`/ws/agent`, `/ws/ui` with Origin check), startup `failOrphanedJobs()`, graceful `SIGINT`/`SIGTERM` shutdown (Discord, WS, HTTP, SQLite). |
| **`server/db.js`** | Built-in `node:sqlite` (`DatabaseSync`) setup, schema creation + `ALTER TABLE` migration for `hosts.tags`, `DEFAULT_POLICY`, row helpers (`hostRow`, `getHost`, `listHosts`, `findHostByName`, `setHostJson`, `jobRow`, `logEvent`, `closeDb`), `bundledAgent()` (mtime-cached version + 12-char SHA-256 of `agent/aptdeck-agent.py`), `isAgentOutdated()`. |
| **`server/auth.js`** | `scrypt` password hashing with safe format check & `timingSafeEqual`, session CRUD (7-day expiry), safe cookie parsing (`safeDecode` prevents `URIError`), `HttpOnly; SameSite=Strict` (+ `Secure` on HTTPS), IP brute-force limiter (10 fails / 15 min, auto-prunes >1000 entries), constant-time login (runs scrypt even when user doesn't exist). |
| **`server/api.js`** | Full REST API dispatcher, JSON-only CSRF check on all non-GET routes, 64KB body limit, safe `decodeURIComponent`, strict policy/tag validation, host CRUD, jobs, `schedule-reboot`, RPC relay (`POST /api/hosts/:id/rpc`), bulk fleet actions (`POST /api/bulk`), approvals, events, single-use enrollment tokens (`POST /api/enroll-tokens` returning `command`, `deb_url`, `deb_command`), agent enroll (`POST /api/agent/enroll`). |
| **`server/agents.js`** | Active agent WS map, 1-hour 10s-resolution metrics ring buffer (360 pts in memory), `rpcAgent()` promise-based RPC relay with 25s timeout, `timingSafeEqual` Bearer `<hostId>:<secret>` auth, `onHello` (triggers `maybeAutoUpdateAgent` after 1.5s), `onMetrics` + disk alerts (with 5% hysteresis), `onInventory` (new updates + new failed systemd units alerts), `onDisconnect` (grace timers: 2m offline / 10m reboot, suppressed on `powering_off`), 30s WS ping/pong keepalive. |
| **`server/actions.js`** | Domain logic: `JOB_KINDS` (`upgrade`, `autoremove`, `reboot`, `shutdown`, `exec`, `agent_update`), `startJob()` with package-name validation & `sendToAgent` check, streaming output (`MAX_OUTPUT` 512KB), `finishJob()` & `applyRebootPolicy()` (`auto`, `window`, `ask`, `never`), `scheduleOneTimeReboot()` / `cancelScheduledReboot()`, `failRunningJobs()`, `failOrphanedJobs()`, `clearCompletedJobs()`, approvals CRUD (`decideApproval` supports `reboot` & `shutdown`), `refreshHost()`, `maybeAutoUpdateAgent()` (5-min per-SHA cooldown, respects `AUTO_UPDATE_AGENTS=0` and `policy.auto_update_agent`). |
| **`server/cron.js`** | Zero-dependency 5-field POSIX cron parser/matcher (`*`, ranges, steps, lists, `jan`-`dec`, `sun`-`sat`, Sunday `7`→`0`, Vixie DOM/DOW OR semantics, `@yearly`/`@monthly`/`@weekly`/`@daily`/`@midnight`/`@hourly` macros), `recentCronSlot()`, `hhmmToMinutes()`, `inTimeWindow()` (handles overnight spans like `23:00–05:00`). |
| **`server/deb.js`** | Pure Node.js zero-dependency Debian `.deb` builder (`!<arch>\n` ar archive + gzipped `ustar` `control.tar.gz` + `data.tar.gz`, `Architecture: all`, `Depends: python3`). Cached by agent version + SHA-256. Contains `/opt/aptdeck-agent/aptdeck-agent.py` (700), `/usr/local/bin/aptdeck-agent` (755), `/etc/systemd/system/aptdeck-agent.service` (644), and `postinst`/`prerm`/`postrm` scripts. |
| **`server/scheduler.js`** | 30s interval calling `tick(d)` (exported for unit testing). Order per host: (1) one-time `scheduled_reboot_at`, (2) queued `pending_window_reboot` inside maintenance window, (3) `auto_update` (simple or cron, 60m late window), (4) standalone `scheduled_reboot` (simple or cron, optional `reboot_only_if_needed`), (5) `maybeAutoUpdateAgent()`, (6) periodic update check (`check_hours`). Hourly prune of expired `sessions` and `enroll_tokens`. |
| **`server/discord.js`** | Discord webhook notifications + full `discord.js` bot (`DISCORD_ALLOWED_USERS` gated, autocomplete). Slash commands: `/hosts`, `/status`, `/check`, `/update`, `/reboot`, `/schedule-reboot`, `/poweroff`, `/update-agent`, `/approvals`. Approve/Deny buttons for `reboot` & `shutdown` (truncated safely to 2000 chars). Clean `stopDiscordBot()`. |
| **`server/notify.js`** | Single notification fan-out: writes SQLite `events` row, broadcasts over `/ws/ui`, sends to Discord (unless `quiet: true`). |
| **`server/ui.js`** | Browser WS client set, sends `hub_info` (`agent_version`, `agent_sha`) on connect, broadcasts live events, relays terminal sessions (`term_open`, `term_input`, `term_resize`, `term_close`) enforcing single-owner `ws` per `sid`. |
| **`public/index.html`** | App shell, loads `/vendor/xterm.js`, `/vendor/addon-fit.js`, `/vendor/xterm.css`, `/style.css`, `/app.js`. |
| **`public/app.js`** | Vanilla JS SPA, hash router (`#/`, `#/host/:id`, `#/approvals`, `#/activity`, `#/add`, `#/settings`). Includes `uuid()` (`getRandomValues` fallback for HTTP LAN), `copyText()` (`execCommand` fallback for HTTP LAN), fleet stats bar, tag/search filters, bulk action bar, host tabs (`overview`, `updates`, `services`, `docker`, `processes`, `terminal`, `jobs`, `policy`, `activity`), one-time reboot scheduler box, approvals, activity, add-host (installer + `.deb` command + Download `.deb`), settings. |
| **`public/style.css`** | Dark/light theme (`prefers-color-scheme`), responsive grid, cards, stats bar, tabs, badges, tags, meters, sparklines, tables, terminal/log styling, toasts. |
| **`agent/aptdeck-agent.py`** | Python 3.7+ stdlib-only agent (`VERSION = "0.2.2"`). Own RFC 6455 WebSocket client, package managers (`Apt`, `Dnf`/`yum`, `Pacman`, `Zypper`, `Apk`), system info & metrics collector, inventory (updates, holds, reboot-required, failed systemd units, Docker containers), job runners (`upgrade` w/ hooks & excludes & selective pkgs, `autoremove`, `reboot`, `shutdown`, `exec`, `agent_update` w/ `py_compile` & `os.execv`), RPC handlers (services, docker, procs, pkg_hold), PTY terminal, CLI commands (`enroll`, `run`, `update [--force]`, `status`, `version`). |
| **`agent/install.sh`** | Universal native Linux installer. Installs `python3` if missing; downloads & installs `/agent/aptdeck-agent.deb` via `dpkg -i` on Debian/Ubuntu/RPi OS (fallback to direct script copy on other distros); writes `/usr/local/bin/aptdeck-agent`; enrolls; sets up `systemd`, `OpenRC`, or `cron` (`@reboot` + 5-min watchdog); supports `--uninstall` (purges `.deb`). |
| **`agent/build-deb.sh`** | Shell wrapper calling `scripts/build-deb.js` with `DB_PATH=:memory:`. |
| **`scripts/build-deb.js`** | Standalone Node script building `dist/aptdeck-agent_<version>_all.deb`. |
| **`scripts/release-docker.sh`** | Manual multi-arch Hub Docker build & push (`linux/amd64,linux/arm64,linux/arm/v7`) using `docker buildx`. Hub-only. |
| **`scripts/save-transcript.py`** | Helper for `.claude/settings.json` Stop hook (writes local `.context/transcripts/`, gitignored). |
| **`test/hub.test.js`** | `node:test` suite: cron/window helpers, direct `scheduler.tick()` tests (window reboot, cron dedup, one-time reboot, auto agent update + cooldown), full end-to-end HTTP + WS + `.deb` archive inspection + auth/CSRF/Origin + RPC + bulk + selective upgrade + hooks + approvals + clear-jobs test. |
| **`test/test_agent.py`** | Python `unittest` suite (17 tests): validation guards, `/etc/os-release`, all 5 package managers, metrics/monotonic net delta, reboot/poweroff cmd selection, upgrade hooks/excludes/pre-hook abort, RPCs & PID guards, SHA/download staging, WebSocket client handshake/ping-pong. |
| **`docs/*.md`** | Guides: `hub.md`, `agent.md`, `discord.md`, `usage.md`, `security.md`, `development.md`, plus screenshots in `docs/img/`. |

*(Note: `agent/Dockerfile`, `agent/docker-compose.yml`, and `agent/docker-entrypoint.sh` were intentionally deleted in v0.2.2.)*

---

## 3. Architecture & How Everything Is Implemented

### 3.1 SQLite Schema (`data/hub.db`, `server/db.js`)
WAL mode + `PRAGMA foreign_keys = ON`.
- `users`: `id`, `username UNIQUE`, `pass_hash`, `created_at`
- `sessions`: `token_hash PK`, `user_id FK CASCADE`, `expires_at`
- `enroll_tokens`: `token_hash PK`, `label`, `expires_at`, `used_at`
- `hosts`: `id PK`, `name`, `token_hash`, `tags TEXT DEFAULT '[]'`, `info TEXT`, `metrics TEXT`, `inventory TEXT`, `policy TEXT`, `state TEXT`, `last_seen`, `created_at`
- `jobs`: `id PK`, `host_id FK CASCADE`, `kind`, `params`, `source`, `status`, `exit_code`, `output`, `result`, `created_at`, `finished_at`
- `approvals`: `id PK`, `host_id FK CASCADE`, `kind`, `reason`, `status DEFAULT 'pending'`, `created_at`, `decided_at`, `decided_by`
- `events`: `id PK`, `host_id`, `level`, `message`, `created_at`

#### `DEFAULT_POLICY` fields (per host, stored as JSON in `hosts.policy`)
```js
{
  auto_update: false,             // run upgrades on schedule
  auto_update_agent: true,        // auto-update agent when hub's aptdeck-agent.py changes
  schedule_mode: 'simple',        // 'simple' (days + time) | 'cron'
  days: [0, 1, 2, 3, 4, 5, 6],    // 0 = Sunday
  time: '04:00',                  // hub local time (TZ env)
  cron: '0 4 * * *',              // 5-field POSIX cron
  security_only: false,
  autoremove: true,
  exclude_packages: [],           // validated package names skipped during full upgrades
  pre_update_cmd: '',             // shell hook; non-zero exit aborts upgrade
  post_update_cmd: '',            // shell hook after successful upgrade
  reboot: 'ask',                  // 'auto' | 'window' | 'ask' | 'never'
  reboot_window_start: '03:00',
  reboot_window_end: '05:00',
  scheduled_reboot: false,        // standalone recurring reboot
  reboot_schedule_mode: 'simple', // 'simple' | 'cron'
  reboot_days: [0],
  reboot_time: '04:30',
  reboot_cron: '30 4 * * 0',
  reboot_only_if_needed: false,
  check_hours: 6,                 // 1..168
  alert_offline: true,
  alert_disk_pct: 90,             // 0 = off; hysteresis re-arms 5% below
}
```

### 3.2 Security Model & Coding Invariants
The agent runs as **root** on every managed server; Hub compromise = root everywhere. **Never weaken any of these:**
- **Passwords:** `scrypt` (16-byte random salt, 64-byte key), verified via `timingSafeEqual`. Min length 10 chars. Changing password deletes all sessions.
- **Sessions:** random 32-byte base64url token; DB stores only SHA-256 hash. Cookie: `HttpOnly; SameSite=Strict; Max-Age=604800` (+ `Secure` when `baseUrl(req)` starts with `https`).
- **Rate limit:** 10 failed logins per IP per 15 min (`TRUST_PROXY=1` respects first IP in `X-Forwarded-For`).
- **CSRF defense:** ALL non-GET `/api/*` requests require `Content-Type: application/json` (returns HTTP 415 otherwise). Because of this, `public/app.js`'s `api()` helper **always** sends `Content-Type: application/json` on non-GET requests even with no body.
- **WebSocket Origin check:** `/ws/ui` requires `new URL(req.headers.origin).host === req.headers.host`.
- **CSP:** `default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'`. **Never add inline `onclick=` / `<script>` handlers in `public/app.js`** — bind listeners with JS.
- **Agent enrollment & auth:** single-use 24h enrollment token (`UPDATE ... WHERE used_at IS NULL AND expires_at > ?`), agent receives unique `<host_id>:<secret>`, Hub stores only SHA-256 hashes and verifies with `timingSafeEqual`.
- **Input validation on Hub & Agent:**
  - Package names: `/^[A-Za-z0-9][A-Za-z0-9.+_:~-]{0,127}$/` (blocks flags like `-oEvil=1` and shell metacharacters).
  - Systemd/OpenRC units: `/^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,127}$/`.
  - Docker container names/IDs: `/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/`.
  - Tags: up to 16 lowercase tags matching `/^[\w.-]{1,24}$/`.
  - Host names: `/^[\w.-]{1,63}$/`, case-insensitive uniqueness enforced on enroll & rename.
  - `rpc_proc_kill`: refuses PID `<= 1` and `os.getpid()`.
  - All subprocess calls for packages/services/docker/procs use argv arrays with `--` separator (never `shell=True` except intentional `exec` jobs and `pre_cmd`/`post_cmd` hooks).
- **Discord:** Only user IDs in `DISCORD_ALLOWED_USERS` can invoke commands or click approval buttons.

### 3.3 WebSocket & RPC Protocols
- **`/ws/agent` (Agent → Hub):**
  - `hello`: `{ agent_version, agent_sha, info }`
  - `metrics`: `{ metrics: { cpu_pct, mem_total, mem_used, mem_pct, swap_pct, load, uptime, temp, net, disks, top, procs } }` (every 10s)
  - `inventory`: `{ inventory: { pkg_manager, updates, held, reboot_required, reboot_pkgs, docker_available, failed_units, containers } }`
  - `job_output`: `{ job_id, data }`
  - `job_done`: `{ job_id, exit_code, result }`
  - `rpc_res`: `{ id, ok, data?, error? }`
  - `term_output`: `{ sid, data (base64) }` · `term_exit`: `{ sid }`
- **`/ws/agent` (Hub → Agent):**
  - `refresh`: `{}`
  - `job`: `{ job_id, kind, params }`
  - `rpc`: `{ id, action, params }` (actions: `services_list`, `service_action`, `service_logs`, `docker_list`, `docker_action`, `docker_logs`, `procs_list`, `proc_kill`, `pkg_hold`)
  - `term_open`: `{ sid, cols, rows }` · `term_input`: `{ sid, data }` · `term_resize`: `{ sid, cols, rows }` · `term_close`: `{ sid }`
- **`/ws/ui` (Hub → Browser):**
  - `hub_info`: `{ agent_version, agent_sha }` (sent on connect)
  - `host_update`, `host_removed`, `host_metrics`, `job_update`, `job_output`, `approval_update`, `event`, `term_output`, `term_exit`
- **`/ws/ui` (Browser → Hub):**
  - `term_open`, `term_input`, `term_resize`, `term_close` (only the originating WS socket may control a given `sid`).

### 3.4 Agent Auto-Update & CLI Mechanics
- `server/db.js` `bundledAgent()` reads `agent/aptdeck-agent.py` (cached by `mtimeMs`) and extracts `VERSION` + 12-char SHA-256 prefix.
- `agent/aptdeck-agent.py` computes `agent_sha()` on startup and sends `agent_version` + `agent_sha` in `hello`.
- `maybeAutoUpdateAgent(hostId)` runs 1.5s after `onHello` and on every 30s `scheduler.tick`:
  - Skips if `process.env.AUTO_UPDATE_AGENTS === '0'`, `policy.auto_update_agent === false`, host offline, or host has a running non-`exec` job.
  - Compares `agent_sha` (falls back to `agent_version` if older agent didn't report SHA).
  - Enforces 5-minute cooldown per SHA (`last_agent_autoupdate_sha` / `last_agent_autoupdate_at`) to prevent update loops.
  - Dispatches `job` `{ kind: 'agent_update' }`.
- Agent downloads `/agent/aptdeck-agent.py` → verifies `b"def main():"` & runs `python -m py_compile` on temp file → `os.replace()` atomic swap → clears `__pycache__` → reports `job_done` → closes WS → restarts in-place via `os.execv(sys.executable, [sys.executable] + sys.argv)`.
- Manual trigger paths:
  - **Web UI:** dashboard `⬆ Update agents (N)` button, host `Update agent` / `Re-sync agent`, bulk `Update agent`, Policy checkbox.
  - **Discord:** `/update-agent host:<name|all> [force]`.
  - **Server CLI (`/usr/local/bin/aptdeck-agent`):** `sudo aptdeck-agent update [--force]`, `aptdeck-agent status`, `aptdeck-agent version`, `aptdeck-agent enroll`, `aptdeck-agent run`.

### 3.5 Hub Docker & `.deb` Delivery
- **Hub only:** `Dockerfile` builds `thekingziga/aptdeck` (`node:22-alpine`, multi-arch `linux/amd64`, `linux/arm64`, `linux/arm/v7`).
- `docker-compose.yml` supports:
  - Default: `docker compose up -d` (or `--build` from local repo).
  - HTTPS: `docker compose --profile https up -d` (requires `DOMAIN`, `PUBLIC_URL=https://...`, `TRUST_PROXY=1`, `HUB_BIND=127.0.0.1:8080`).
  - Auto-update Hub container: `docker compose --profile autoupdate up -d` (Watchtower polls labeled `hub` every 300s).
- **Native `.deb`:** served dynamically at `GET /agent/aptdeck-agent.deb` (and `HEAD` works). Offline build: `npm run build:deb` (or `./agent/build-deb.sh`) writes `dist/aptdeck-agent_<version>_all.deb`.

---

## 4. Chronological Session & Commit History

| Session / Date | Commit / Tag | Summary |
|---|---|---|
| **Session 1** (2026-10-04) | `31b06de` (`v0.1.0`) | Built MVP: Node hub + SQLite + vanilla JS UI + Python stdlib agent + `install.sh` + Discord bot + context hooks. |
| **Session 2** (2026-10-04) | `9183c47`, `9f1829d` | Added Hub & Agent Docker images (later removed Agent Docker in v0.2.2), Compose + Caddy HTTPS, multi-arch Docker Hub push (`0.1.0`), docs + screenshots, CI & release workflows. |
| **Session 3** (2026-12-06) | `3cdd919` | Compared legacy local Next.js + Go `Update_Center` prototype against GitHub repo. Ported fleet summary bar, clear completed jobs (`DELETE /api/hosts/:id/jobs`), non-HTTPS clipboard fallback, graceful `SIGINT`/`SIGTERM` shutdown, startup `failOrphanedJobs()`, upgrade timeout (`UC_UPGRADE_TIMEOUT`), better `/etc/os-release` & `reboot_cmd()`. Fixed critical bugs: bodyless non-GET missing JSON `Content-Type` (HTTP 415 breaking Check all / Remove / Logout), `crypto.randomUUID()` crashing terminal on HTTP LAN, missing failed-systemd-unit alerts, `parseCookies` URIError, `timingSafeEqual` agent auth, `isOnline` readyState, host delete leak, case-insensitive hostname uniqueness, HTTPS logout `Secure` cookie, hourly DB prune, `Metrics.net()` monotonic clock, accurate upgraded package count, WS socket leaks. Patched `ws` & `undici` (0 vulns). Added `.gitattributes` (LF), `test/hub.test.js`, `test/test_agent.py`. |
| **Session 4** (2026-12-06) | `50752c2` (`v0.2.0`) | Replaced local folder `D:\Users\zigav\Documents\PROJECT\Update_Center` with GitHub repo (removed old Next.js `web/` + Go `agent/`). Added `server/cron.js`, maintenance windows (`reboot: 'window'`), standalone recurring & one-time scheduled reboots, selective package upgrades, hold/unhold, `autoremove`, `exclude_packages`, pre/post hooks, Services tab (systemd/OpenRC + logs), Docker tab (+ prune/logs), Processes tab (+ kill), Poweroff (`shutdown`), Discord `/schedule-reboot` & `/poweroff`, one-click agent self-update, OpenRC/cron support in `install.sh`, host tags, search/tag filter, and bulk fleet actions (`POST /api/bulk`). |
| **Session 5** (2026-12-06) | `84fc95c`, `c399a92` (tag `v0.2.1`) | Implemented SHA-256 + version automatic agent push-updates (`bundledAgent()`, `maybeAutoUpdateAgent()`, `AUTO_UPDATE_AGENTS`, Policy toggle), `/update-agent` Discord command, `/usr/local/bin/uc-agent` CLI (`update`, `status`, `version`), Watchtower `--profile autoupdate` in `docker-compose.yml`, `scripts/release-docker.sh`. Pushed tag `v0.2.1`. User added `DOCKERHUB_USERNAME`/`DOCKERHUB_TOKEN` secrets and re-ran GitHub Actions run `47699181159` — **succeeded** (published `v0.2.1` to Docker Hub). |
| **Session 6** (2026-12-06) | `1ad96e5` (`v0.2.2`) | User requested **Hub-only Docker** and native `.deb`/app agents. Removed `agent/Dockerfile`, `agent/docker-compose.yml`, `agent/docker-entrypoint.sh`, `docker_command`, and `AGENT_IMAGE`. Built pure-Node `.deb` generator (`server/deb.js`, `scripts/build-deb.js`, `agent/build-deb.sh`) served at `/agent/update-center-agent.deb`. Updated `agent/install.sh` to install `.deb` via `dpkg -i` on Debian/Ubuntu/RPi OS and purge on `--uninstall`. Updated Add Host UI with native installer, direct `.deb` install snippet, and **⬇ Download .deb** button. Updated docs & tests. |
| **Session 7** (2026-12-20) | *(this commit)* | Created `ALL.md` standalone full-context handoff document and updated `CONTEXT.md`. |
| **Session 8** (2026-12-23) | tag `v0.3.0` | Renamed to **AptDeck**, team roles, audit log, password recovery, old-agent migration, fixed workflows. See the note at the top. |
| **Session 9** (2026-12-24) | tag `v0.4.0` | 30 messaging services, reboot questions with buttons, internet access for agents, two-factor login, history, reports, backups. See the note at the top. |

---

## 5. Open Issues, Next Steps & Environment Gotchas

### 5.1 Releases
Pushing over **SSH** (`git@github.com:thekingziga/aptdeck.git`) can change workflow files; the old HTTPS token could not.
Both workflows are current. A `v*` tag builds and publishes `thekingziga/aptdeck` (amd64, arm64, armv7).

### 5.2 Local Windows Environment Gotchas
- **PowerShell script policy:** `npm` (`npm.ps1`) is blocked — always use **`npm.cmd`** (e.g., `npm.cmd ci`, `npm.cmd test`, `npm.cmd run build:deb`, `npm.cmd start`).
- **Installed tools:** Node `v24.16.0`, npm `11.13.0`, Python `3.14.8`, Git `2.55.0.windows.3`, Git Bash `sh.exe` at `C:\Program Files\Git\bin\sh.exe`.
- **No Docker / WSL / `gh` CLI** installed on this Windows machine.
- **Line endings:** Always keep **LF** (`\n`, no `\r`). Repo has `.gitattributes` and `core.autocrlf false`.
- **SQLite temp files in tests on Windows:** Do not `rmSync` an open SQLite temp dir inside a test; use `DB_PATH = ':memory:'` for in-process tests (as `test/hub.test.js` scheduler test does) and close the spawned hub process before removing temp dirs.
- **Python tests on Windows:** `test/test_agent.py` stubs `fcntl`, `pty`, `pwd`, `termios` when `sys.platform == "win32"` so `agent/aptdeck-agent.py` can be imported and unit-tested locally.

### 5.3 Not Yet Live-Tested on Real Hardware
- `dpkg -i` of the generated `.deb` on a real Debian/Ubuntu/RPi host (structure verified via JS `ar` + `gunzipSync` inspection in `test/hub.test.js`, should be smoke-tested on Debian/RPi OS once deployed).
- `dnf`/`yum`, `pacman`, `zypper`, `apk` parsers and OpenRC init script (unit-tested with mocks, not run on real distros).
- Discord bot live commands (needs user's `DISCORD_TOKEN` / `DISCORD_CHANNEL_ID` / `DISCORD_ALLOWED_USERS`).
- Actual OS reboot/poweroff and `os.execv` live self-update over WSS.

### 5.4 Verification Commands (PowerShell)
```powershell
npm.cmd run build:deb
Get-ChildItem server\*.js, public\app.js, scripts\*.js, test\*.js | ForEach-Object { node --check $_.FullName }
python -m py_compile agent/aptdeck-agent.py
& "C:\Program Files\Git\bin\sh.exe" -n agent/install.sh agent/build-deb.sh scripts/release-docker.sh
npm.cmd test
python -m unittest discover -s test -v
```
All checks pass as of `v0.2.2` (`1ad96e5`): 3/3 hub tests, 17/17 Python agent tests, 0 npm vulnerabilities, `.deb` builds cleanly (`15136` bytes).

### 5.5 Remaining Roadmap Ideas
- Prometheus `/metrics` export.
- Discord `/run` command (strictly gated) and/or service/docker slash commands.
- `.deb` GPG signing or apt repository hosting if desired.
- Fix the minor `CONTEXT.md` log date/format conventions if continuing past Session 7.

---

## 6. Quick Deploy Cheat Sheet

### Hub (Docker Compose — recommended)
```yaml
services:
  hub:
    image: thekingziga/aptdeck:${APTDECK_VERSION:-latest}
    build: https://github.com/thekingziga/aptdeck.git#main
    container_name: aptdeck
    restart: unless-stopped
    labels:
      com.centurylinklabs.watchtower.enable: "true"
    environment:
      DB_PATH: /data/hub.db
      PUBLIC_URL: ${PUBLIC_URL:-http://localhost:8080}
      TZ: ${TZ:-Europe/Ljubljana}
      TRUST_PROXY: ${TRUST_PROXY:-0}
      AUTO_UPDATE_AGENTS: ${AUTO_UPDATE_AGENTS:-1}
      DISCORD_WEBHOOK_URL: ${DISCORD_WEBHOOK_URL:-}
      DISCORD_TOKEN: ${DISCORD_TOKEN:-}
      DISCORD_CHANNEL_ID: ${DISCORD_CHANNEL_ID:-}
      DISCORD_GUILD_ID: ${DISCORD_GUILD_ID:-}
      DISCORD_ALLOWED_USERS: ${DISCORD_ALLOWED_USERS:-}
    ports:
      - "${HUB_BIND:-8080}:8080"
    volumes:
      - hub-data:/data

  caddy:
    image: caddy:2-alpine
    profiles: [https]
    restart: unless-stopped
    depends_on: [hub]
    command: caddy reverse-proxy --from ${DOMAIN:-localhost} --to hub:8080
    ports: ["80:80", "443:443", "443:443/udp"]
    volumes:
      - caddy-data:/data
      - caddy-config:/config

  watchtower:
    image: nickfedor/watchtower:latest
    profiles: [autoupdate]
    container_name: aptdeck-updater
    restart: unless-stopped
    command: --label-enable --cleanup --interval 300
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock

volumes:
  hub-data:
  caddy-data:
  caddy-config:
```

### Linux Agent (Native — NO Docker)
- **One-liner (auto-installs `.deb` on Debian/Ubuntu/RPi OS; native service elsewhere):**
  ```bash
  curl -fsSL https://YOUR-HUB/install.sh | sudo sh -s -- --hub https://YOUR-HUB --token <ONE_TIME_TOKEN>
  ```
- **Direct `.deb` install:**
  ```bash
  curl -fsSL https://YOUR-HUB/agent/aptdeck-agent.deb -o /tmp/aptdeck-agent.deb
  sudo apt-get install -y /tmp/aptdeck-agent.deb && rm -f /tmp/aptdeck-agent.deb
  sudo aptdeck-agent enroll --hub https://YOUR-HUB --token <ONE_TIME_TOKEN>
  sudo systemctl enable --now aptdeck-agent
  ```
- **CLI helpers:**
  ```bash
  aptdeck-agent status
  sudo aptdeck-agent update            # add --force to re-sync even if SHA matches
  aptdeck-agent version
  ```
- **Uninstall:**
  ```bash
  sudo apt-get purge -y aptdeck-agent
  # or on any distro:
  curl -fsSL https://YOUR-HUB/install.sh | sudo sh -s -- --uninstall
  ```
