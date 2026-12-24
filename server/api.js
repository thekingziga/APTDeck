// REST API. All /api routes except setup/login/agent-enroll require a session.
import { randomUUID } from 'node:crypto';
import { db, now, setSetting, getHost, listHosts, setHostJson, jobRow, logEvent, DEFAULT_POLICY, bundledAgent } from './db.js';
import * as auth from './auth.js';
import { publicHost, metricsHistory, disconnectAgent, rpcAgent, hubProof, sendHubUrls } from './agents.js';
import {
  startJob, refreshHost, answerApproval, approvalRow, answersFor, pendingApprovals, clearCompletedJobs,
  scheduleOneTimeReboot, cancelScheduledReboot, JOB_KINDS,
} from './actions.js';
import { broadcast, disconnectUser } from './ui.js';
import { isValidCron } from './cron.js';
import { agentUrls, clientIp, instanceId, isHttps, localUrl, remote, viaInternet } from './urls.js';
import * as totp from './totp.js';
import { SERVICES, LEVELS, publicChannels, getChannel, cleanConfig, message, sendTo, syncTelegram, telegramChats } from './channels.js';
import { discordStatus, newPairingCode, saveDiscord, sendDiscord, startDiscordBot, discordConfig } from './discord.js';
import { RANGES, freshBackup, listBackups, longHistory, reportSettings, reportText } from './upkeep.js';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (msg) => { throw new HttpError(400, msg); };
const need = (user, role) => { if (!auth.hasRole(user, role)) throw new HttpError(403, `your role (${user.role}) does not allow this`); };
/** Adds a line to the activity log, which is also the audit log. */
const audit = (message, hostId = null, level = 'info') => broadcast({ type: 'event', event: logEvent(hostId, level, message) });

const isHHMM = (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const isDays = (v) => Array.isArray(v) && v.every((d) => Number.isInteger(d) && d >= 0 && d <= 6);
const SAFE_PKG_RE = /^[A-Za-z0-9][A-Za-z0-9.+_:~-]{0,127}$/;

function validatePolicy(input, current) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) bad('policy must be an object');
  const p = { ...current };
  for (const [k, v] of Object.entries(input)) {
    if (!(k in DEFAULT_POLICY)) bad(`unknown policy field ${k}`);
    const ok = {
      auto_update: typeof v === 'boolean',
      auto_update_agent: typeof v === 'boolean',
      schedule_mode: ['simple', 'cron'].includes(v),
      days: isDays(v),
      time: isHHMM(v),
      cron: typeof v === 'string' && isValidCron(v),
      security_only: typeof v === 'boolean',
      autoremove: typeof v === 'boolean',
      exclude_packages: Array.isArray(v) && v.length <= 200 && v.every((x) => typeof x === 'string' && SAFE_PKG_RE.test(x)),
      pre_update_cmd: typeof v === 'string' && v.length <= 2000,
      post_update_cmd: typeof v === 'string' && v.length <= 2000,
      reboot: ['auto', 'window', 'ask', 'never'].includes(v),
      reboot_window_start: isHHMM(v),
      reboot_window_end: isHHMM(v),
      scheduled_reboot: typeof v === 'boolean',
      reboot_schedule_mode: ['simple', 'cron'].includes(v),
      reboot_days: isDays(v),
      reboot_time: isHHMM(v),
      reboot_cron: typeof v === 'string' && isValidCron(v),
      reboot_only_if_needed: typeof v === 'boolean',
      check_hours: Number.isInteger(v) && v >= 1 && v <= 168,
      alert_offline: typeof v === 'boolean',
      alert_disk_pct: Number.isInteger(v) && v >= 0 && v <= 100,
      alert_cpu_pct: Number.isInteger(v) && v >= 0 && v <= 100,
      alert_mem_pct: Number.isInteger(v) && v >= 0 && v <= 100,
    }[k];
    if (!ok) bad(`invalid value for ${k}`);
    p[k] = typeof v === 'string' && (k === 'cron' || k === 'reboot_cron') ? v.trim() : v;
  }
  return p;
}

function validateTags(tags) {
  if (!Array.isArray(tags) || tags.length > 16) bad('tags: up to 16 items');
  const clean = [...new Set(tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean))];
  if (!clean.every((t) => /^[\w.-]{1,24}$/.test(t))) bad('tags: 1-24 letters, digits, . _ -');
  return clean;
}

const routes = [];
// Reading needs any account. Everything else is for admins unless the route names a lower role.
const route = (method, path, handler, { public: isPublic = false, role = method === 'GET' ? 'viewer' : 'admin' } = {}) => {
  const keys = [];
  const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler, isPublic, role });
};

const hostOr404 = (id) => getHost(id) || (() => { throw new HttpError(404, 'host not found'); })();

// --- session ---------------------------------------------------------------
route('GET', '/api/state', ({ user }) => {
  const b = bundledAgent();
  return { setup_needed: !auth.hasUsers(), user, agent_version: b.version, agent_sha: b.sha };
}, { public: true });

function validateAccount({ username, password }) {
  if (typeof username !== 'string' || !/^[\w.-]{3,32}$/.test(username)) bad('username: 3-32 letters/digits');
  validatePassword(password);
}
function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 10) bad('password: at least 10 characters');
  if (password.length > 200) bad('password: at most 200 characters');
}

route('POST', '/api/setup', ({ body, req, res }) => {
  if (auth.hasUsers()) throw new HttpError(403, 'already set up');
  validateAccount(body);
  auth.createUser(body.username, body.password, 'admin');
  return loginResponse(req, res, auth.login(body.username, body.password));
}, { public: true });

route('POST', '/api/login', ({ body, req, res }) => {
  const ip = clientIp(req);
  if (!auth.loginAllowed(ip)) throw new HttpError(429, 'too many attempts, try again in 15 minutes');
  const u = typeof body.username === 'string' && typeof body.password === 'string' && auth.login(body.username, body.password);
  if (!u) { auth.loginFailed(ip); throw new HttpError(401, 'wrong username or password'); }
  if (u.totp_secret) {
    if (!body.code) return { need_code: true };
    if (!totp.checkCode(u.id, body.code)) { auth.loginFailed(ip); throw new HttpError(401, 'wrong or already used code'); }
  } else if (viaInternet(req)) throw new HttpError(403, 'from the internet you need two-factor login: turn it on from your own network first');
  auth.loginSucceeded(ip);
  return loginResponse(req, res, u);
}, { public: true });

function loginResponse(req, res, u) {
  res.setHeader('Set-Cookie', auth.sessionCookie(auth.createSession(u.id), isHttps(req)));
  audit(`🔑 ${u.username} signed in.`);
  return { user: { id: u.id, username: u.username, role: u.role, totp: !!u.totp_secret } };
}

route('POST', '/api/logout', ({ req, res }) => {
  auth.destroySession(auth.parseCookies(req.headers.cookie)[auth.COOKIE]);
  res.setHeader('Set-Cookie', auth.sessionCookie('', isHttps(req)));
  return { ok: true };
}, { role: 'viewer' });

route('POST', '/api/password', ({ body, user }) => {
  const row = db.prepare('SELECT pass_hash FROM users WHERE id = ?').get(user.id);
  if (typeof body.old !== 'string' || !auth.verifyPassword(body.old, row.pass_hash)) throw new HttpError(403, 'current password is wrong');
  validatePassword(body.new);
  db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').run(auth.hashPassword(body.new), user.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
  disconnectUser(user.id);
  audit(`🔑 ${user.username} changed their password.`);
  return { ok: true };
}, { role: 'viewer' });

// --- two-factor login ----------------------------------------------------------
route('POST', '/api/2fa/setup', ({ user }) => {
  if (user.totp) throw new HttpError(409, 'two-factor login is already on');
  const secret = totp.newSecret();
  db.prepare('UPDATE users SET totp_pending = ? WHERE id = ?').run(secret, user.id);
  return { secret, uri: `otpauth://totp/AptDeck:${encodeURIComponent(user.username)}?secret=${secret}&issuer=AptDeck` };
}, { role: 'viewer' });

route('POST', '/api/2fa/enable', ({ body, user }) => {
  const { totp_pending: secret } = db.prepare('SELECT totp_pending FROM users WHERE id = ?').get(user.id);
  if (!secret || user.totp) throw new HttpError(409, 'start again');
  const step = totp.matchStep(secret, body.code);
  if (!step) bad('that code is not right, check the clock on your phone');
  const recovery = totp.enable(user.id, secret, step);
  audit(`🔐 ${user.username} turned on two-factor login.`);
  return { recovery };
}, { role: 'viewer' });

route('POST', '/api/2fa/disable', ({ req, body, user }) => {
  if (viaInternet(req)) throw new HttpError(403, 'only from your own network');
  const row = db.prepare('SELECT pass_hash FROM users WHERE id = ?').get(user.id);
  if (typeof body.password !== 'string' || !auth.verifyPassword(body.password, row.pass_hash)) throw new HttpError(403, 'wrong password');
  totp.disable(user.id);
  audit(`🔓 ${user.username} turned off two-factor login.`, null, 'warn');
  return { ok: true };
}, { role: 'viewer' });

// --- team --------------------------------------------------------------------
route('GET', '/api/users', () => db.prepare('SELECT id, username, role, created_at, totp_secret IS NOT NULL AS totp FROM users ORDER BY id').all(), { role: 'admin' });

route('POST', '/api/users', ({ body, user }) => {
  validateAccount(body);
  if (!auth.ROLES.includes(body.role)) bad('unknown role');
  if (db.prepare('SELECT 1 FROM users WHERE lower(username) = lower(?)').get(body.username)) throw new HttpError(409, 'this username is taken');
  auth.createUser(body.username, body.password, body.role);
  audit(`👤 ${user.username} added ${body.username} as ${body.role}.`);
  return { ok: true };
});

// You cannot change yourself here, so there is always at least one admin.
const otherUser = (id, me) => {
  const target = db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(Number(id));
  if (!target) throw new HttpError(404, 'account not found');
  if (target.id === me.id) throw new HttpError(409, 'you cannot change your own account here');
  return target;
};

route('PATCH', '/api/users/:id', ({ params, body, user }) => {
  const target = otherUser(params.id, user);
  if (body.role !== undefined && !auth.ROLES.includes(body.role)) bad('unknown role');
  if (body.password !== undefined) validatePassword(body.password);
  if (body.totp === false) {
    totp.disable(target.id);
    audit(`🔓 ${user.username} turned off two-factor login for ${target.username}.`, null, 'warn');
  }
  if (body.role !== undefined) {
    db.prepare('UPDATE users SET role = ? WHERE id = ?').run(body.role, target.id);
    audit(`👤 ${user.username} made ${target.username} ${body.role}.`);
  }
  if (body.password !== undefined) {
    db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').run(auth.hashPassword(body.password), target.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
    audit(`🔑 ${user.username} set a new password for ${target.username}.`);
  }
  disconnectUser(target.id);
  return { ok: true };
});

route('DELETE', '/api/users/:id', ({ params, user }) => {
  const target = otherUser(params.id, user);
  db.prepare('DELETE FROM users WHERE id = ?').run(target.id);
  disconnectUser(target.id);
  audit(`👤 ${user.username} removed ${target.username}.`);
  return { ok: true };
});

// --- hosts -----------------------------------------------------------------
route('GET', '/api/hosts', () => listHosts().map(publicHost));

route('GET', '/api/hosts/:id', ({ params }) => ({
  host: publicHost(hostOr404(params.id)),
  history: metricsHistory(params.id),
  jobs: db.prepare('SELECT * FROM jobs WHERE host_id = ? ORDER BY id DESC LIMIT 30').all(params.id).map((r) => jobRow(r)),
  approvals: pendingApprovals(params.id),
}));

route('GET', '/api/hosts/:id/history', ({ params, url }) => {
  hostOr404(params.id);
  const range = url.searchParams.get('range');
  if (!Object.hasOwn(RANGES, range)) bad('unknown range');
  return longHistory(params.id, range);
});

route('PATCH', '/api/hosts/:id', ({ params, body, user }) => {
  const host = hostOr404(params.id);
  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || !/^[\w.-]{1,63}$/.test(body.name)) bad('name: letters, digits, . _ -');
    const clash = db.prepare('SELECT id FROM hosts WHERE lower(name) = lower(?) AND id != ?').get(body.name, host.id);
    if (clash) throw new HttpError(409, 'another host already uses that name');
    db.prepare('UPDATE hosts SET name = ? WHERE id = ?').run(body.name, host.id);
  }
  if (body.tags !== undefined) setHostJson(host.id, 'tags', validateTags(body.tags));
  if (body.policy !== undefined) setHostJson(host.id, 'policy', validatePolicy(body.policy, host.policy));
  const updated = publicHost(getHost(host.id));
  const changed = ['name', 'tags', 'policy'].filter((k) => body[k] !== undefined).join(', ');
  if (changed) audit(`🛠️ **${updated.name}**: ${changed} changed by web:${user.username}.`, host.id);
  broadcast({ type: 'host_update', host: updated });
  return updated;
});

route('DELETE', '/api/hosts/:id', ({ params, user }) => {
  const { name } = hostOr404(params.id);
  db.prepare('DELETE FROM hosts WHERE id = ?').run(params.id);
  disconnectAgent(params.id);
  broadcast({ type: 'host_removed', id: params.id });
  audit(`🗑️ **${name}** removed by web:${user.username}.`, null, 'warn');
  return { ok: true };
});

route('POST', '/api/hosts/:id/refresh', ({ params }) => {
  hostOr404(params.id);
  try { refreshHost(params.id); } catch (e) { throw new HttpError(409, e.message); }
  return { ok: true };
}, { role: 'operator' });

/** Commands and hooks run as root, and a powered-off server may need someone on site. */
function checkJobRole(user, kind, params) {
  if (['exec', 'shutdown'].includes(kind) || params?.pre_cmd !== undefined || params?.post_cmd !== undefined) need(user, 'admin');
}

route('POST', '/api/hosts/:id/jobs', ({ params, body, user }) => {
  hostOr404(params.id);
  if (!JOB_KINDS.includes(body.kind)) bad('unknown job kind');
  checkJobRole(user, body.kind, body.params);
  try { return startJob(params.id, body.kind, body.params || {}, `web:${user.username}`); }
  catch (e) { throw new HttpError(409, e.message); }
}, { role: 'operator' });

route('DELETE', '/api/hosts/:id/jobs', ({ params }) => {
  hostOr404(params.id);
  const deleted = clearCompletedJobs(params.id);
  return { ok: true, deleted };
});

route('POST', '/api/hosts/:id/schedule-reboot', ({ params, body, user }) => {
  hostOr404(params.id);
  try { return scheduleOneTimeReboot(params.id, Number(body.at), `web:${user.username}`); }
  catch (e) { throw new HttpError(400, e.message); }
}, { role: 'operator' });

route('DELETE', '/api/hosts/:id/schedule-reboot', ({ params, user }) => {
  hostOr404(params.id);
  return cancelScheduledReboot(params.id, `web:${user.username}`);
}, { role: 'operator' });

const RPC_ROLES = new Map(Object.entries({
  services_list: 'viewer', service_action: 'operator', service_logs: 'operator',
  docker_list: 'viewer', docker_action: 'operator', docker_logs: 'operator',
  procs_list: 'viewer', proc_kill: 'operator', pkg_hold: 'operator',
}));

route('POST', '/api/hosts/:id/rpc', async ({ params, body, user }) => {
  const host = hostOr404(params.id);
  const action = String(body.action || '');
  if (!RPC_ROLES.has(action)) bad('unknown rpc action');
  need(user, RPC_ROLES.get(action));
  const p = body.params && typeof body.params === 'object' && !Array.isArray(body.params) ? body.params : {};
  try {
    const res = await rpcAgent(host.id, action, p);
    if (action === 'service_action') {
      broadcast({ type: 'event', event: logEvent(host.id, 'info', `⚙️ **${host.name}**: service \`${p.unit}\` ${p.action} by web:${user.username}.`) });
    } else if (action === 'docker_action') {
      const target = p.action === 'prune' ? 'system prune' : `container \`${p.container}\` ${p.action}`;
      broadcast({ type: 'event', event: logEvent(host.id, 'info', `🐳 **${host.name}**: docker ${target} by web:${user.username}.`) });
    } else if (action === 'proc_kill') {
      broadcast({ type: 'event', event: logEvent(host.id, 'warn', `🛑 **${host.name}**: sent SIG${p.signal || 'TERM'} to PID ${p.pid} by web:${user.username}.`) });
    } else if (action === 'pkg_hold') {
      broadcast({ type: 'event', event: logEvent(host.id, 'info', `📌 **${host.name}**: package \`${p.package}\` ${p.hold ? 'held' : 'unheld'} by web:${user.username}.`) });
    }
    return res;
  } catch (e) {
    throw new HttpError(409, e.message);
  }
}, { role: 'viewer' });

// --- fleet bulk actions ------------------------------------------------------
const BULK_ACTIONS = new Set(['refresh', 'upgrade', 'security_upgrade', 'autoremove', 'exec', 'reboot', 'agent_update']);

route('POST', '/api/bulk', ({ body, user }) => {
  if (!Array.isArray(body.host_ids) || !body.host_ids.length) bad('host_ids required');
  if (!BULK_ACTIONS.has(body.action)) bad('unknown bulk action');
  checkJobRole(user, body.action, body.params);
  const by = `web:${user.username}`;
  const results = [];
  for (const id of [...new Set(body.host_ids.map(String))]) {
    const h = getHost(id);
    if (!h) { results.push({ host_id: id, ok: false, error: 'host not found' }); continue; }
    try {
      if (body.action === 'refresh') {
        refreshHost(id);
        results.push({ host_id: id, name: h.name, ok: true });
      } else {
        const kind = body.action === 'security_upgrade' ? 'upgrade' : body.action;
        const params = body.action === 'security_upgrade' ? { security_only: true } : (body.params || {});
        const job = startJob(id, kind, params, by);
        results.push({ host_id: id, name: h.name, ok: true, job_id: job.id });
      }
    } catch (e) {
      results.push({ host_id: id, name: h.name, ok: false, error: e.message });
    }
  }
  return { results };
}, { role: 'operator' });

// --- jobs, approvals, events -------------------------------------------------
route('GET', '/api/jobs/:id', ({ params }) =>
  jobRow(db.prepare('SELECT * FROM jobs WHERE id = ?').get(params.id), true) || (() => { throw new HttpError(404, 'job not found'); })());

route('GET', '/api/approvals', () => ({
  pending: pendingApprovals().map((a) => ({ ...a, answers: answersFor(a) })),
  recent: db.prepare(`SELECT a.*, h.name AS host_name FROM approvals a JOIN hosts h ON h.id = a.host_id
    WHERE a.status != 'pending' ORDER BY a.id DESC LIMIT 20`).all(),
}));

route('POST', '/api/approvals/:id', ({ params, body, user }) => {
  try {
    const message = answerApproval(Number(params.id), body.answer ?? (body.approve === true ? 'yes' : 'no'), `web:${user.username}`);
    return { ...approvalRow(Number(params.id)), message };
  } catch (e) { throw new HttpError(409, e.message); }
}, { role: 'operator' });

route('GET', '/api/events', ({ url }) => {
  const host = url.searchParams.get('host');
  return db.prepare(`SELECT e.*, h.name AS host_name FROM events e LEFT JOIN hosts h ON h.id = e.host_id
    ${host ? 'WHERE e.host_id = ?' : ''} ORDER BY e.id DESC LIMIT 200`).all(...(host ? [host] : []));
});

// --- messaging -----------------------------------------------------------------
const tidy = (fn) => { try { return fn(); } catch (e) { return bad(e.message); } };
const channelOr404 = (id) => getChannel(id) || (() => { throw new HttpError(404, 'channel not found'); })();
function channelFields(body, current) {
  const name = String(body.name ?? current?.name ?? '').trim().slice(0, 60) || SERVICES[current?.type || body.type].name;
  const level = body.level ?? current?.level ?? 'all';
  if (!LEVELS.includes(level)) bad('unknown level');
  return { name, level, enabled: Number(body.enabled ?? current?.enabled ?? true) };
}

route('GET', '/api/channels', () => ({
  services: Object.entries(SERVICES).map(([type, { name, help, fields }]) => ({ type, name, help, fields })),
  channels: publicChannels(),
}), { role: 'admin' });

route('POST', '/api/channels', ({ body, user }) => {
  if (!Object.hasOwn(SERVICES, body.type)) bad('unknown service');
  const config = tidy(() => cleanConfig(body.type, body.config));
  const f = channelFields(body);
  const { lastInsertRowid } = db.prepare('INSERT INTO channels (type, name, config, level, enabled) VALUES (?, ?, ?, ?, ?)')
    .run(body.type, f.name, JSON.stringify(config), f.level, f.enabled);
  syncTelegram();
  audit(`📨 ${user.username} added the ${SERVICES[body.type].name} channel "${f.name}".`);
  return { id: Number(lastInsertRowid) };
});

route('PATCH', '/api/channels/:id', ({ params, body, user }) => {
  const ch = channelOr404(params.id);
  const config = body.config === undefined ? ch.config : tidy(() => cleanConfig(ch.type, body.config, ch.config));
  const f = channelFields(body, ch);
  db.prepare('UPDATE channels SET name = ?, config = ?, level = ?, enabled = ?, last_error = NULL WHERE id = ?')
    .run(f.name, JSON.stringify(config), f.level, f.enabled, ch.id);
  syncTelegram();
  audit(`📨 ${user.username} changed the channel "${f.name}".`);
  return { ok: true };
});

route('DELETE', '/api/channels/:id', ({ params, user }) => {
  const ch = channelOr404(params.id);
  db.prepare('DELETE FROM channels WHERE id = ?').run(ch.id);
  syncTelegram();
  audit(`📨 ${user.username} removed the channel "${ch.name}".`);
  return { ok: true };
});

route('POST', '/api/channels/:id/test', async ({ params, user }) => {
  const ch = channelOr404(params.id);
  try { await sendTo(ch, { ...message(`👋 Test message from **AptDeck**, sent by ${user.username}.`), test: true }); }
  catch (e) { throw new HttpError(502, `${ch.name}: ${e.message}`); }
  return { ok: true };
});

route('POST', '/api/telegram-chats', async ({ body }) => {
  const token = String(body.token || '').trim();
  if (!/^\d+:[\w-]+$/.test(token)) bad('that is not a Telegram bot token');
  try { return { chats: await telegramChats(token) }; } catch (e) { throw new HttpError(502, `Telegram: ${e.message}`); }
});

// --- Discord bot ---------------------------------------------------------------
route('GET', '/api/discord', () => discordStatus(), { role: 'admin' });

route('POST', '/api/discord', async ({ body, user }) => {
  const patch = {};
  if (body.token !== undefined) {
    const token = String(body.token).trim();
    if (token && !/^[\w.-]{20,120}$/.test(token)) bad('that is not a Discord bot token');
    patch.token = token;
  }
  if (body.channel_id !== undefined) {
    if (!/^\d{5,25}$/.test(String(body.channel_id))) bad('unknown channel');
    patch.channel_id = String(body.channel_id);
  }
  if (body.remove_person !== undefined) patch.allowed = discordConfig().people.filter((p) => !p.env && p.id !== String(body.remove_person));
  if (!Object.keys(patch).length) bad('nothing to change');
  saveDiscord(patch);
  audit(`🤖 ${user.username} changed the Discord bot settings.`);
  if (patch.token !== undefined || patch.channel_id) {
    await startDiscordBot().catch(() => { /* shown in the status */ });
    if (patch.channel_id) for (let i = 0; i < 40 && discordStatus().state === 'connecting'; i++) await new Promise((r) => setTimeout(r, 250));
  }
  return discordStatus();
});

route('POST', '/api/discord/code', () => ({ code: newPairingCode(), minutes: 10 }));

route('POST', '/api/discord/test', async ({ user }) => {
  if (!discordStatus().channel_id) bad('choose a channel first');
  try { await sendDiscord(`👋 Test message from **AptDeck**, sent by ${user.username}. Reboot questions will appear here.`); }
  catch (e) { throw new HttpError(502, `Discord: ${e.message}`); }
  return { ok: true };
});

// --- access from the internet ----------------------------------------------------
const remoteView = (req) => ({ ...remote(), local: localUrl(req), agent_urls: agentUrls() });
route('GET', '/api/remote', ({ req }) => remoteView(req), { role: 'admin' });

route('POST', '/api/remote', ({ req, body, user }) => {
  let url = String(body.url ?? '').trim().replace(/\/+$/, '');
  if (url && !/^https?:/i.test(url)) url = `https://${url}`;
  if (url) {
    let u;
    try { u = new URL(url); } catch { bad('that is not a valid address'); }
    if (u.protocol !== 'https:') bad('the internet address must use https');
    if (u.pathname !== '/' || u.search || u.username) bad('only the address, for example https://aptdeck.example.com');
    url = u.origin;
  }
  const open_panel = body.open_panel === true;
  if (open_panel && !user.totp) throw new HttpError(409, 'turn on two-factor login for your account first');
  setSetting('remote', { url, open_panel });
  sendHubUrls();
  audit(`🌍 ${user.username} set the internet address to ${url || 'none'}${url ? ` (${open_panel ? 'servers and panel' : 'servers only'})` : ''}.`, null, 'warn');
  return remoteView(req);
});

/** Opens the internet address from here and checks that this same hub answers. */
route('POST', '/api/remote/test', async () => {
  const { url } = remote();
  if (!url) bad('save an address first');
  let r;
  try { r = await fetch(`${url}/api/agent/whoami`, { signal: AbortSignal.timeout(10_000), redirect: 'error' }); }
  catch (e) { throw new HttpError(502, `cannot reach ${url} (${e.cause?.code || e.message}). Is the tunnel running?`); }
  const j = await r.json().catch(() => ({}));
  if (j.aptdeck !== instanceId()) throw new HttpError(502, `${url} answers, but it does not lead to this AptDeck (HTTP ${r.status})`);
  return { ok: true };
});

route('GET', '/api/agent/whoami', () => ({ aptdeck: instanceId() }), { public: true });
route('GET', '/api/agent/proof', ({ url }) => {
  const nonce = url.searchParams.get('nonce') || '';
  if (!/^[0-9a-f]{32}$/.test(nonce)) bad('nonce required');
  return { proof: hubProof(url.searchParams.get('host') || '', nonce) || '' };
}, { public: true });

// --- report and backups ------------------------------------------------------------
route('GET', '/api/upkeep', () => ({ report: reportSettings(), backups: listBackups() }), { role: 'admin' });

route('POST', '/api/report', ({ body, user }) => {
  const { mode, time, day } = body;
  if (!['off', 'daily', 'weekly'].includes(mode) || !isHHMM(time) || !isDays([day])) bad('invalid report settings');
  setSetting('report', { mode, time, day });
  audit(`📋 ${user.username} set the report to ${mode}.`);
  return { ok: true };
});
route('GET', '/api/report', () => ({ text: reportText() }));

route('POST', '/api/backup', ({ res, user }) => {
  const data = tidy(freshBackup);
  audit(`💾 ${user.username} downloaded a backup.`, null, 'warn');
  res.setHeader('Content-Type', 'application/octet-stream');
  return data;
});

// --- enrollment --------------------------------------------------------------
route('POST', '/api/enroll-tokens', ({ req, body, user }) => {
  audit(`➕ ${user.username} created an install command${body.label ? ` for ${String(body.label).slice(0, 64)}` : ''}.`);
  const token = auth.randomToken(24);
  db.prepare('INSERT INTO enroll_tokens (token_hash, label, expires_at) VALUES (?, ?, ?)')
    .run(auth.sha256(token), String(body.label || '').slice(0, 64), now() + 24 * 3600e3);
  const base = body.where !== 'local' && remote().url || localUrl(req);
  const debUrl = `${base}/agent/aptdeck-agent.deb`;
  return {
    token, expires_in_h: 24,
    deb_url: debUrl,
    command: `curl -fsSL ${base}/install.sh | sudo sh -s -- --hub ${base} --token ${token}`,
    deb_command: `curl -fsSL ${debUrl} -o /tmp/aptdeck-agent.deb && sudo apt-get install -y /tmp/aptdeck-agent.deb && rm -f /tmp/aptdeck-agent.deb && sudo aptdeck-agent enroll --hub ${base} --token ${token} && sudo systemctl enable --now aptdeck-agent`,
  };
});

route('POST', '/api/agent/enroll', ({ body }) => {
  if (typeof body.token !== 'string') bad('token required');
  const used = db.prepare(`UPDATE enroll_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?`)
    .run(now(), auth.sha256(body.token), now());
  if (!used.changes) throw new HttpError(403, 'invalid, used or expired enrollment token');
  const base = String(body.hostname || 'host').replace(/[^\w.-]/g, '-').slice(0, 50) || 'host';
  let name = base;
  for (let i = 2; db.prepare('SELECT 1 FROM hosts WHERE lower(name) = lower(?)').get(name); i++) name = `${base}-${i}`;
  const id = randomUUID();
  const secret = auth.randomToken();
  db.prepare('INSERT INTO hosts (id, name, token_hash, created_at) VALUES (?, ?, ?, ?)').run(id, name, auth.sha256(secret), now());
  broadcast({ type: 'host_update', host: publicHost(getHost(id)) });
  return { host_id: id, secret, name };
}, { public: true });

// --- dispatcher --------------------------------------------------------------
export async function handleApi(req, res, url) {
  const user = auth.userFromRequest(req);
  for (const r of routes) {
    const m = r.method === req.method && r.re.exec(url.pathname);
    if (!m) continue;
    if (!r.isPublic) {
      if (!user) throw new HttpError(401, 'login required');
      need(user, r.role);
    }
    let body = {};
    if (req.method !== 'GET') {
      // JSON-only bodies + SameSite=Strict cookie = CSRF protection.
      if (!String(req.headers['content-type']).startsWith('application/json')) throw new HttpError(415, 'JSON required');
      body = await readJson(req);
    }
    let params;
    try { params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])); }
    catch { bad('invalid URL encoding'); }
    return r.handler({ req, res, url, user, body, params });
  }
  throw new HttpError(404, 'not found');
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 64 * 1024) throw new HttpError(413, 'body too large');
    chunks.push(c);
  }
  if (!size) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { throw new HttpError(400, 'invalid JSON'); }
}
