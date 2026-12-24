// Messaging, reboot questions, two-factor login, internet address, reports. In-process, with an in-memory database.
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, createHash } from 'node:crypto';

process.env.DB_PATH = ':memory:';
process.env.PUBLIC_URL = 'http://192.168.1.10:8080';
for (const k of Object.keys(process.env)) if (/^(DISCORD_|TRUST_PROXY)/.test(k)) delete process.env[k];

const { db, getHost, setHostJson, setSetting, closeDb } = await import('../server/db.js');
const { handleAgentConnection, hubProof } = await import('../server/agents.js');
const actions = await import('../server/actions.js');
const ch = await import('../server/channels.js');
const urls = await import('../server/urls.js');
const totp = await import('../server/totp.js');
const upkeep = await import('../server/upkeep.js');
const discord = await import('../server/discord.js');
const auth = await import('../server/auth.js');
const { notify } = await import('../server/notify.js');
after(() => { ch.stopTelegram(); closeDb(); });

const calls = [];
let answer = () => ({ status: 200, body: {} });
globalThis.fetch = async (url, o = {}) => {
  calls.push({ url: String(url), method: o.method, headers: o.headers, body: o.body == null ? '' : String(o.body) });
  const { status, body } = answer(String(url));
  return new Response(JSON.stringify(body), { status });
};
beforeEach(() => { calls.length = 0; answer = () => ({ status: 200, body: {} }); });

const sent = [];
const onMsg = {};
const ws = { readyState: 1, on(e, f) { onMsg[e] = f; }, terminate() {}, close() {}, ping() {}, send: (raw) => sent.push(JSON.parse(raw)) };
db.prepare('INSERT INTO hosts (id, name, token_hash, created_at) VALUES (?, ?, ?, ?)').run('h1', 'box', createHash('sha256').update('s3cret').digest('hex'), Date.now());
handleAgentConnection(ws, 'h1');
const fromAgent = (m) => onMsg.message(JSON.stringify(m));
const pending = () => actions.pendingApprovals('h1');

const SAMPLE = { url: 'https://chat.example.com/hook', phone: '+38640123456', port: '465', host: 'smtp.example.com', from: 'a@example.com', to: '123', chat_id: '42', service: 'notify.phone' };
const fill = (type) => ch.cleanConfig(type, Object.fromEntries(ch.SERVICES[type].fields.map((f) => [f.key, SAMPLE[f.key] || `val-${f.key}`])));

test('30 messaging services build a request that carries the message', async () => {
  assert.equal(Object.keys(ch.SERVICES).length, 30);
  const m = ch.message('Disk on **box** is `full` & "bad" žšč', { level: 'error' });
  for (const type of Object.keys(ch.SERVICES).filter((t) => t !== 'email')) {
    calls.length = 0;
    answer = (u) => ({ status: 200, body: u.includes('nexmo') ? { messages: [{ status: '0' }] } : {} });
    await ch.SERVICES[type].send(fill(type), m);
    assert.equal(calls.length, 1, type);
    const c = calls[0];
    assert.match(c.url, /^https:\/\//, type);
    const all = decodeURIComponent((c.url + c.body).replace(/\+/g, ' '));
    assert.ok(all.includes('box') && all.includes('žšč'), `${type}: ${all}`);
    assert.ok(!/undefined|\[object/.test(all + JSON.stringify(c.headers)), `${type}: ${all}`);
  }
});

test('Refusals are reported, also when the service answers 200', async () => {
  const m = ch.message('x');
  answer = () => ({ status: 401, body: { error: 'bad token' } });
  await assert.rejects(ch.SERVICES.gotify.send(fill('gotify'), m), /HTTP 401.*bad token/);
  answer = () => ({ status: 200, body: { errcode: 310000, errmsg: 'sign not match', messages: [{ status: '4', 'error-text': 'Bad Credentials' }] } });
  await assert.rejects(ch.SERVICES.dingtalk.send(fill('dingtalk'), m), /sign not match/);
  await assert.rejects(ch.SERVICES.vonage.send(fill('vonage'), m), /Bad Credentials/);
});

test('Forms are checked and secrets stay on the hub', () => {
  assert.throws(() => ch.cleanConfig('slack', { url: 'file:///etc/passwd' }), /http/);
  assert.throws(() => ch.cleanConfig('gotify', { url: 'https://x.example' }), /App token is missing/);
  assert.equal(ch.cleanConfig('gotify', { url: 'https://y.example', token: '' }, { token: 'old' }).token, 'old');
  db.prepare(`INSERT INTO channels (type, name, config) VALUES ('gotify', 'g', ?)`).run(JSON.stringify(fill('gotify')));
  const [c] = ch.publicChannels();
  assert.deepEqual(c.saved, ['token']);
  assert.ok(!JSON.stringify(c).includes('val-token'));
  db.exec('DELETE FROM channels');
});

test('Levels filter messages, but questions and reports go to everybody', () => {
  const add = (level) => db.prepare(`INSERT INTO channels (type, name, config, level) VALUES ('webhook', ?, ?, ?)`).run(level, JSON.stringify({ url: `https://${level}.example.com` }), level);
  ['all', 'warn', 'error'].forEach(add);
  const got = (opts) => { calls.length = 0; notify('hi', opts); return calls.map((c) => new URL(c.url).host.split('.')[0]); };
  assert.deepEqual(got({}), ['all']);
  assert.deepEqual(got({ level: 'warn' }), ['all', 'warn']);
  assert.deepEqual(got({ level: 'error' }), ['all', 'warn', 'error']);
  assert.deepEqual(got({ always: true }), ['all', 'warn', 'error']);
  assert.deepEqual(got({ quiet: true }), []);
  const a = actions.requestApproval('h1', 'reboot', 'test');
  assert.equal(calls.filter((c) => c.body.includes('192.168.1.10:8080/#/approvals')).length, 3);
  actions.answerApproval(a.id, 'no', 'web:me');
  db.exec('DELETE FROM channels; DELETE FROM approvals');
});

test('Reboot question: every answer does what it says', () => {
  sent.length = 0;
  const rebooted = () => sent.some((m) => m.type === 'job' && m.kind === 'reboot');
  let a = actions.requestApproval('h1', 'reboot', 'kernel');
  assert.match(actions.answerApproval(a.id, 'later', 'web:me'), /tomorrow/);
  assert.equal(pending().length, 1);
  actions.remindApprovals(Date.now());
  assert.ok(pending()[0].remind_at);
  actions.remindApprovals(Date.now() + 25 * 3600e3);
  assert.equal(pending()[0].remind_at, null);

  assert.match(actions.answerApproval(a.id, 'tonight', 'web:me'), /planned/);
  assert.equal(pending().length, 0);
  const at = new Date(getHost('h1').state.scheduled_reboot_at);
  assert.deepEqual([at.getHours(), at.getMinutes()], [3, 0]);
  assert.ok(at > Date.now() && at < Date.now() + 25 * 3600e3);
  assert.throws(() => actions.answerApproval(a.id, 'yes', 'web:me'), /already approved/);
  assert.equal(rebooted(), false);
  actions.cancelScheduledReboot('h1', 'web:me');

  a = actions.requestApproval('h1', 'reboot', 'kernel');
  assert.throws(() => actions.answerApproval(a.id, 'nonsense', 'web:me'), /unknown answer/);
  actions.answerApproval(a.id, 'yes', 'web:me');
  assert.equal(rebooted(), true);
  a = actions.requestApproval('h1', 'shutdown', 'x');
  assert.throws(() => actions.answerApproval(a.id, 'tonight', 'web:me'), /unknown answer/);
  db.exec(`DELETE FROM approvals; UPDATE jobs SET status = 'success'`);
});

test('A server that updated itself and needs a reboot asks once, and the question goes away after the reboot', () => {
  setHostJson('h1', 'state', {});
  fromAgent({ type: 'inventory', inventory: { updates: [], reboot_required: true } });
  fromAgent({ type: 'inventory', inventory: { updates: [], reboot_required: true } });
  assert.equal(pending().length, 1);
  fromAgent({ type: 'inventory', inventory: { updates: [], reboot_required: false } });
  assert.equal(pending().length, 0);
  // answered a moment ago: do not ask again
  fromAgent({ type: 'inventory', inventory: { updates: [], reboot_required: true } });
  assert.equal(pending().length, 0);
  // other policies never ask
  db.exec('DELETE FROM approvals');
  setHostJson('h1', 'policy', { reboot: 'never' });
  setHostJson('h1', 'inventory', {});
  fromAgent({ type: 'inventory', inventory: { updates: [], reboot_required: true } });
  assert.equal(pending().length, 0);
  setHostJson('h1', 'policy', {});
});

test('Telegram buttons: only the right person in the right chat', async () => {
  const cfg = { token: '1:a', chat_id: '42', users: '' };
  db.prepare(`INSERT INTO channels (type, name, config) VALUES ('telegram', 't', ?)`).run(JSON.stringify(cfg));
  const a = actions.requestApproval('h1', 'reboot', 'kernel');
  const msg = calls.find((c) => c.url.endsWith('/sendMessage'));
  assert.deepEqual(JSON.parse(msg.body).reply_markup.inline_keyboard.map(([b]) => b.callback_data), ['yes', 'tonight', 'later', 'no'].map((x) => `ap:${a.id}:${x}`));
  const press = (from, chat, data = `ap:${a.id}:no`) => ch.onTelegramPress('1:a', { id: 'q', from: { id: from, username: 'u' }, data, message: { chat: { id: chat }, message_id: 7, text: 'q' } });
  await press(99, 42); await press(42, 43); await press(42, 42, 'ap:x');
  assert.equal(pending().length, 1);
  await press(42, 42);
  assert.equal(pending().length, 0);
  assert.equal(actions.approvalRow(a.id).decided_by, 'telegram:u');
  // a group without named users gets no buttons, and nobody can press
  db.prepare('UPDATE channels SET config = ?').run(JSON.stringify({ ...cfg, chat_id: '-5' }));
  calls.length = 0;
  const b = actions.requestApproval('h1', 'reboot', 'kernel');
  assert.ok(!calls[0].body.includes('reply_markup'));
  await press(42, -5, `ap:${b.id}:yes`);
  assert.equal(pending().length, 1);
  db.exec('DELETE FROM channels; DELETE FROM approvals');
});

test('Discord: linking with a code, buttons and refusal of strangers', async () => {
  const replies = [];
  const make = (o) => ({ user: { id: '7', username: 'ziga' }, replied: false, isAutocomplete: () => false, isButton: () => false, isChatInputCommand: () => false, isRepliable: () => true,
    reply: async (r) => replies.push(r.content), update: async (r) => replies.push(r.content), ...o });
  const cmd = (name, opts = {}, user) => make({ isChatInputCommand: () => true, commandName: name, options: { getString: (k) => opts[k] ?? null, getBoolean: () => null }, ...(user ? { user } : {}) });
  const a = actions.requestApproval('h1', 'reboot', 'kernel');
  const button = () => make({ isButton: () => true, customId: `approval:${a.id}:later`, message: { content: 'q' } });
  await discord.onInteraction(cmd('hosts'));
  await discord.onInteraction(button());
  assert.ok(replies.every((r) => r.includes('not allowed')) && replies.length === 2);
  assert.equal(pending()[0].remind_at, null);
  await discord.onInteraction(cmd('link', { code: 'WRONG' }));
  assert.match(replies.at(-1), /No valid code/);
  const code = discord.newPairingCode();
  await discord.onInteraction(cmd('link', { code: 'WRONG' }));
  assert.match(replies.at(-1), /Wrong code/);
  await discord.onInteraction(cmd('link', { code: code.toLowerCase() }));
  assert.match(replies.at(-1), /Done/);
  await discord.onInteraction(cmd('link', { code }, { id: '8', username: 'other' }));
  assert.match(replies.at(-1), /No valid code/);
  await discord.onInteraction(cmd('hosts'));
  assert.match(replies.at(-1), /box/);
  await discord.onInteraction(cmd('report'));
  assert.match(replies.at(-1), /1 of 1 servers online/);
  await discord.onInteraction(button());
  assert.match(replies.at(-1), /ask again tomorrow/);
  assert.ok(!JSON.stringify(discord.discordStatus()).includes('token":"'));
  db.exec('DELETE FROM approvals');
});

test('Two-factor codes match RFC 6238 and work once', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  for (const [t, code] of [[59, '287082'], [1111111109, '081804'], [1234567890, '005924'], [20000000000, '353130']]) {
    assert.equal(totp.codeAt(secret, Math.floor(t / 30)), code);
    assert.ok(totp.matchStep(secret, code, t * 1000));
    assert.equal(totp.matchStep(secret, code, (t + 120) * 1000), 0);
  }
  auth.createUser('me', 'a-long-password', 'admin');
  const { id } = db.prepare('SELECT id FROM users').get();
  const recovery = totp.enable(id, secret, 0);
  const code = totp.codeAt(secret, Math.floor(Date.now() / 30_000));
  assert.equal(totp.checkCode(id, code), true);
  assert.equal(totp.checkCode(id, code), false);
  assert.equal(totp.checkCode(id, recovery[0].toUpperCase()), true);
  assert.equal(totp.checkCode(id, recovery[0]), false);
  assert.equal(totp.checkCode(id, ''), false);
});

test('Internet address: servers only, unless opened', () => {
  const req = (host, headers = {}) => ({ headers: { host, ...headers }, socket: { remoteAddress: '10.0.0.9' } });
  setSetting('remote', { url: 'https://deck.example.com', open_panel: false });
  for (const h of ['deck.example.com', 'DECK.example.com', 'deck.example.com:443', 'deck.example.com.']) {
    for (const p of ['/', '/api/login', '/api/state', '/api/setup', '/ws/ui', '/app.js', '/api/agentx', '/install.shx']) assert.equal(urls.blockedFromInternet(req(h), p), true, h + p);
    for (const p of ['/install.sh', '/agent/aptdeck-agent.py', '/agent/aptdeck-agent.deb', '/api/agent/enroll', '/ws/agent']) assert.equal(urls.blockedFromInternet(req(h), p), false, h + p);
  }
  assert.equal(urls.blockedFromInternet(req('192.168.1.10:8080'), '/'), false);
  assert.deepEqual(urls.agentUrls(), ['https://deck.example.com', 'http://192.168.1.10:8080']);
  assert.equal(urls.panelUrl(), 'http://192.168.1.10:8080');
  setSetting('remote', { url: 'https://deck.example.com', open_panel: true });
  assert.equal(urls.blockedFromInternet(req('deck.example.com'), '/'), false);
  assert.equal(urls.viaInternet(req('deck.example.com')), true);
  setSetting('remote', { url: '' });
  assert.equal(urls.blockedFromInternet(req('new.example.com', { 'cf-ray': '1' }), '/api/setup'), true);
  assert.equal(urls.blockedFromInternet(req('a.b.ts.net', { 'tailscale-funnel-request': '?1' }), '/'), true);

  const x = req('h', { 'x-forwarded-for': '6.6.6.6, 1.2.3.4', 'cf-connecting-ip': '5.5.5.5' });
  assert.equal(urls.clientIp(x), '10.0.0.9');
  process.env.TRUST_PROXY = '1'; assert.equal(urls.clientIp(x), '1.2.3.4');
  process.env.TRUST_PROXY = 'cloudflare'; assert.equal(urls.clientIp(x), '5.5.5.5');
  delete process.env.TRUST_PROXY;
});

test('Hub proves itself to an agent, and tells it all addresses', () => {
  const nonce = 'ab'.repeat(16);
  assert.equal(hubProof('h1', nonce), createHmac('sha256', createHash('sha256').update('s3cret').digest('hex')).update(nonce).digest('hex'));
  assert.ok(!hubProof('nobody', nonce));
  sent.length = 0;
  fromAgent({ type: 'hello', agent_version: '0.4.0', hub: 'https://deck.example.com', info: {} });
  assert.deepEqual(sent.find((m) => m.type === 'hub_urls').urls, ['http://192.168.1.10:8080']);
  assert.equal(getHost('h1').info.hub, 'https://deck.example.com');
});

test('Load alerts need 10 minutes, history is stored and the report runs once', () => {
  setHostJson('h1', 'policy', { alert_cpu_pct: 90 });
  const real = Date.now;
  let t = real();
  Date.now = () => t;
  try {
    const alerts = () => db.prepare(`SELECT COUNT(*) n FROM events WHERE message LIKE '%CPU%for 10 minutes%'`).get().n;
    for (let i = 0; i < 59; i++) { t += 10_000; fromAgent({ type: 'metrics', metrics: { cpu_pct: 99, mem_pct: 10, disks: [{ mount: '/', pct: 50 }] } }); }
    assert.equal(alerts(), 0);
    for (let i = 0; i < 70; i++) { t += 10_000; fromAgent({ type: 'metrics', metrics: { cpu_pct: 99, mem_pct: 10, disks: [{ mount: '/', pct: 50 }] } }); }
    assert.equal(alerts(), 1);
    upkeep.flushMetrics();
    const h = upkeep.longHistory('h1', '24h');
    assert.ok(h.length >= 4 && h.every((p) => p.cpu === 99 && p.disk === 50));
    setSetting('report', { mode: 'daily', time: '09:00', day: 1 });
    const reports = () => db.prepare(`SELECT COUNT(*) n FROM events WHERE message LIKE '%report%'`).get().n;
    upkeep.upkeepTick(new Date(2026, 11, 24, 8, 59)); assert.equal(reports(), 0);
    upkeep.upkeepTick(new Date(2026, 11, 24, 9, 1)); upkeep.upkeepTick(new Date(2026, 11, 24, 9, 2)); assert.equal(reports(), 1);
  } finally { Date.now = real; }
});
