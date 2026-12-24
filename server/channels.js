// Messaging services. Each one lists the fields its settings form shows and how to send a message.
// send(c, m): c = the filled-in fields, m = { title, text, md, level, link }. It throws when the service refuses.
import { createHmac } from 'node:crypto';
import nodemailer from 'nodemailer';
import { db, now } from './db.js';
import { panelUrl } from './urls.js';
import { answerApproval, answersFor } from './actions.js';

const TIMEOUT = 15_000;
const base = (u) => String(u).trim().replace(/\/+$/, '');
const basic = (user, pass) => `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
const list = (s) => String(s || '').split(/[,\s]+/).filter(Boolean);
const enc = encodeURIComponent;

async function http(url, { method = 'POST', headers = {}, json, form, text, signal } = {}) {
  let r;
  try {
    r = await fetch(url, {
      method, signal: signal || AbortSignal.timeout(TIMEOUT),
      headers: { ...(json ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: json ? JSON.stringify(json) : form ? new URLSearchParams(form) : text,
    });
  } catch (e) {
    // The URL can hold a token, so only the reason is reported.
    throw Object.assign(new Error(e.name === 'TimeoutError' ? 'no answer in time' : `cannot connect (${e.cause?.code || e.message})`), { retry: true });
  }
  const body = await r.text();
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}: ${body.replace(/\s+/g, ' ').slice(0, 200)}`), { retry: r.status >= 500 || r.status === 429 });
  try { return JSON.parse(body); } catch { return {}; }
}
const refuse = (bad, why) => { if (bad) throw new Error(String(why || 'the service refused the message')); };

const url = (label, placeholder) => ({ key: 'url', label, placeholder, type: 'url' });
const field = (key, label, placeholder = '', extra = {}) => ({ key, label, placeholder, ...extra });
const secret = (key, label, extra = {}) => ({ key, label, secret: true, ...extra });
const hook = (label, placeholder) => ({ ...url(label, placeholder), secret: true });
const prio = (m, info, warn, error) => ({ info, warn, error }[m.level] ?? info);

export const SERVICES = {
  discord: { name: 'Discord (webhook)', help: 'Server settings, Integrations, Webhooks, New webhook, Copy URL. For buttons and commands use the Discord bot page instead.',
    fields: [hook('Webhook URL', 'https://discord.com/api/webhooks/…')],
    send: (c, m) => http(c.url, { json: { content: m.md.slice(0, 2000), allowed_mentions: { parse: [] } } }) },
  telegram: { name: 'Telegram', help: 'Message @BotFather, send /newbot and copy the token. Then write anything to your new bot and press "Find my chat". Reboot questions come with buttons.',
    fields: [secret('token', 'Bot token'), field('chat_id', 'Chat ID', '123456789'), field('users', 'User IDs that may press buttons (only for groups)', '', { optional: true })],
    send: (c, m) => http(`https://api.telegram.org/bot${c.token}/sendMessage`, { json: { chat_id: c.chat_id, text: m.text.slice(0, 4000), ...telegramButtons(c, m.approval) } }) },
  slack: { name: 'Slack', help: 'api.slack.com/apps, create an app, turn on Incoming Webhooks, add one to a channel.',
    fields: [hook('Webhook URL', 'https://hooks.slack.com/services/…')],
    send: (c, m) => http(c.url, { json: { text: m.text } }) },
  teams: { name: 'Microsoft Teams', help: 'In the channel: Workflows, "Post to a channel when a webhook request is received", copy the URL.',
    fields: [hook('Workflow URL', 'https://…')],
    send: (c, m) => http(c.url, { json: { type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive',
      content: { $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4', body: [{ type: 'TextBlock', text: m.text, wrap: true }] } }] } }) },
  googlechat: { name: 'Google Chat', help: 'In the space: Apps and integrations, Webhooks, Add.',
    fields: [hook('Webhook URL', 'https://chat.googleapis.com/v1/spaces/…')],
    send: (c, m) => http(c.url, { json: { text: m.text } }) },
  email: { name: 'Email (SMTP)', help: 'Gmail: smtp.gmail.com, port 465 and an app password.',
    fields: [field('host', 'SMTP server', 'smtp.gmail.com'), field('port', 'Port', '465'), field('user', 'Username', '', { optional: true }), secret('pass', 'Password', { optional: true }),
      field('from', 'From', 'aptdeck@example.com'), field('to', 'To (several: separate with commas)', 'you@example.com')],
    send: async (c, m) => {
      const t = nodemailer.createTransport({ host: c.host, port: Number(c.port) || 587, secure: Number(c.port) === 465,
        auth: c.user ? { user: c.user, pass: c.pass } : undefined, requireTLS: !!c.user && Number(c.port) !== 465,
        connectionTimeout: TIMEOUT, greetingTimeout: TIMEOUT, socketTimeout: TIMEOUT });
      try { await t.sendMail({ from: c.from, to: list(c.to), subject: m.title, text: m.text }); } finally { t.close(); }
    } },
  whatsapp: { name: 'WhatsApp (CallMeBot)', help: 'Follow callmebot.com, "Free API to send WhatsApp messages", to get a key for your own number. Messages pass through that free service.',
    fields: [field('phone', 'Your phone number', '+38640123456'), secret('key', 'API key')],
    send: (c, m) => http(`https://api.callmebot.com/whatsapp.php?phone=${enc(c.phone)}&text=${enc(m.text.slice(0, 1500))}&apikey=${enc(c.key)}`, { method: 'GET' }) },
  signal: { name: 'Signal', help: 'Needs your own signal-cli-rest-api container with a registered number.',
    fields: [url('signal-cli-rest-api address', 'http://192.168.1.10:8080'), field('from', 'Sender number', '+38640123456'), field('to', 'Recipients', '+38640123456')],
    send: (c, m) => http(`${base(c.url)}/v2/send`, { json: { message: m.text, number: c.from, recipients: list(c.to) } }) },
  ntfy: { name: 'ntfy', help: 'Install the ntfy app and subscribe to a topic. On ntfy.sh anyone who knows the topic name can read it, so pick a long random one.',
    fields: [url('Server', 'https://ntfy.sh'), field('topic', 'Topic', 'aptdeck-x7k2p9'), secret('token', 'Access token', { optional: true })],
    send: (c, m) => http(base(c.url), { headers: c.token ? { Authorization: `Bearer ${c.token}` } : {},
      json: { topic: c.topic, title: m.title, message: m.text, priority: prio(m, 3, 4, 5), ...(m.link ? { click: m.link } : {}) } }) },
  gotify: { name: 'Gotify', help: 'In Gotify: Apps, Create application, copy the token.',
    fields: [url('Server', 'https://gotify.example.com'), secret('token', 'App token')],
    send: (c, m) => http(`${base(c.url)}/message`, { headers: { 'X-Gotify-Key': c.token }, json: { title: m.title, message: m.text, priority: prio(m, 4, 6, 8) } }) },
  pushover: { name: 'Pushover', help: 'pushover.net: your user key, plus an application token.',
    fields: [secret('user', 'User key'), secret('token', 'Application token')],
    send: (c, m) => http('https://api.pushover.net/1/messages.json', { json: { token: c.token, user: c.user, title: m.title, message: m.text.slice(0, 1024), priority: prio(m, 0, 0, 1) } }) },
  pushbullet: { name: 'Pushbullet', help: 'pushbullet.com, Settings, Create access token.',
    fields: [secret('token', 'Access token')],
    send: (c, m) => http('https://api.pushbullet.com/v2/pushes', { headers: { 'Access-Token': c.token }, json: { type: 'note', title: m.title, body: m.text } }) },
  pushcut: { name: 'Pushcut', help: 'In the Pushcut app: Account, API key, and the name of a notification.',
    fields: [secret('key', 'API key'), field('name', 'Notification name', 'AptDeck')],
    send: (c, m) => http(`https://api.pushcut.io/v1/notifications/${enc(c.name)}`, { headers: { 'API-Key': c.key }, json: { title: m.title, text: m.text } }) },
  bark: { name: 'Bark (iPhone)', help: 'Copy the device key from the Bark app.',
    fields: [url('Server', 'https://api.day.app'), secret('key', 'Device key')],
    send: async (c, m) => { const r = await http(`${base(c.url)}/push`, { json: { device_key: c.key, title: m.title, body: m.text, group: 'AptDeck' } }); refuse(r.code && r.code !== 200, r.message); } },
  homeassistant: { name: 'Home Assistant', help: 'Profile, Security, Long-lived access tokens. The service is the part after "notify.".',
    fields: [url('Address', 'http://homeassistant.local:8123'), secret('token', 'Access token'), field('service', 'Notify service', 'mobile_app_my_phone')],
    send: (c, m) => http(`${base(c.url)}/api/services/notify/${enc(c.service.replace(/^notify\./, ''))}`, { headers: { Authorization: `Bearer ${c.token}` }, json: { title: m.title, message: m.text } }) },
  matrix: { name: 'Matrix / Element', help: 'Use a bot account that has joined the room. Encrypted rooms are not supported.',
    fields: [url('Homeserver', 'https://matrix.org'), secret('token', 'Access token'), field('room', 'Room ID', '!abc123:matrix.org')],
    send: (c, m) => http(`${base(c.url)}/_matrix/client/v3/rooms/${enc(c.room)}/send/m.room.message/${now()}${Math.random().toString(36).slice(2)}`,
      { method: 'PUT', headers: { Authorization: `Bearer ${c.token}` }, json: { msgtype: 'm.text', body: m.text } }) },
  mattermost: { name: 'Mattermost', help: 'Integrations, Incoming webhooks, Add.',
    fields: [hook('Webhook URL', 'https://mattermost.example.com/hooks/…')],
    send: (c, m) => http(c.url, { json: { text: m.md } }) },
  rocketchat: { name: 'Rocket.Chat', help: 'Administration, Integrations, New incoming.',
    fields: [hook('Webhook URL', 'https://chat.example.com/hooks/…')],
    send: (c, m) => http(c.url, { json: { text: m.text } }) },
  zulip: { name: 'Zulip', help: 'Personal settings, Bots, Add a new bot (incoming webhook).',
    fields: [url('Organisation address', 'https://example.zulipchat.com'), field('email', 'Bot email'), secret('key', 'Bot API key'), field('stream', 'Channel', 'servers')],
    send: (c, m) => http(`${base(c.url)}/api/v1/messages`, { headers: { Authorization: basic(c.email, c.key) }, form: { type: 'stream', to: c.stream, topic: 'AptDeck', content: m.md } }) },
  webex: { name: 'Webex', help: 'developer.webex.com, create a bot and add it to the room.',
    fields: [secret('token', 'Bot token'), field('room', 'Room ID')],
    send: (c, m) => http('https://webexapis.com/v1/messages', { headers: { Authorization: `Bearer ${c.token}` }, json: { roomId: c.room, markdown: m.md } }) },
  nextcloud: { name: 'Nextcloud Talk', help: 'Use an app password. The conversation token is the last part of its link.',
    fields: [url('Nextcloud address', 'https://cloud.example.com'), field('user', 'Username'), secret('pass', 'App password'), field('room', 'Conversation token')],
    send: (c, m) => http(`${base(c.url)}/ocs/v2.php/apps/spreed/api/v1/chat/${enc(c.room)}`, { headers: { Authorization: basic(c.user, c.pass), 'OCS-APIRequest': 'true', Accept: 'application/json' }, json: { message: m.text } }) },
  line: { name: 'LINE', help: 'LINE Developers console: a Messaging API channel, its access token and your user ID.',
    fields: [secret('token', 'Channel access token'), field('to', 'User or group ID')],
    send: (c, m) => http('https://api.line.me/v2/bot/message/push', { headers: { Authorization: `Bearer ${c.token}` }, json: { to: c.to, messages: [{ type: 'text', text: m.text.slice(0, 5000) }] } }) },
  twilio: { name: 'SMS (Twilio)', help: 'twilio.com console. Every message costs money, so "Problems only" is a good choice.',
    fields: [field('sid', 'Account SID', 'AC…'), secret('token', 'Auth token'), field('from', 'From number', '+1…'), field('to', 'To number', '+38640123456')],
    send: (c, m) => http(`https://api.twilio.com/2010-04-01/Accounts/${enc(c.sid)}/Messages.json`, { headers: { Authorization: basic(c.sid, c.token) }, form: { From: c.from, To: c.to, Body: m.text.slice(0, 600) } }) },
  vonage: { name: 'SMS (Vonage)', help: 'dashboard.nexmo.com. Every message costs money, so "Problems only" is a good choice.',
    fields: [field('key', 'API key'), secret('secret', 'API secret'), field('from', 'From', 'AptDeck'), field('to', 'To number', '38640123456')],
    send: async (c, m) => {
      const r = await http('https://rest.nexmo.com/sms/json', { form: { api_key: c.key, api_secret: c.secret, from: c.from, to: c.to, type: 'unicode', text: m.text.slice(0, 600) } });
      const failed = r.messages?.find((x) => x.status !== '0'); refuse(failed, failed?.['error-text']);
    } },
  pagerduty: { name: 'PagerDuty', help: 'Service, Integrations, Events API v2. Choose "Problems only", because every message opens an incident.',
    fields: [secret('key', 'Integration key')],
    send: (c, m) => http('https://events.pagerduty.com/v2/enqueue', { json: { routing_key: c.key, event_action: 'trigger', payload: { summary: m.text.slice(0, 1024), source: 'AptDeck', severity: prio(m, 'info', 'warning', 'critical') } } }) },
  dingtalk: { name: 'DingTalk', help: 'Group settings, Bots, Custom. Use the signature option.',
    fields: [hook('Webhook URL', 'https://oapi.dingtalk.com/robot/send?access_token=…'), secret('sign', 'Signature secret', { optional: true })],
    send: async (c, m) => {
      const t = now();
      const sig = c.sign ? `&timestamp=${t}&sign=${enc(createHmac('sha256', c.sign).update(`${t}\n${c.sign}`).digest('base64'))}` : '';
      const r = await http(c.url + sig, { json: { msgtype: 'text', text: { content: m.text } } }); refuse(r.errcode, r.errmsg);
    } },
  lark: { name: 'Lark / Feishu', help: 'Group settings, Bots, Custom bot.',
    fields: [hook('Webhook URL', 'https://open.larksuite.com/open-apis/bot/v2/hook/…')],
    send: async (c, m) => { const r = await http(c.url, { json: { msg_type: 'text', content: { text: m.text } } }); refuse(r.code, r.msg); } },
  wecom: { name: 'WeCom', help: 'Group, Add group bot, copy the webhook.',
    fields: [hook('Webhook URL', 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…')],
    send: async (c, m) => { const r = await http(c.url, { json: { msgtype: 'text', text: { content: m.text.slice(0, 600) } } }); refuse(r.errcode, r.errmsg); } },
  apprise: { name: 'Apprise (100+ more services)', help: 'Your own Apprise API container and the key of a saved configuration.',
    fields: [url('Apprise API address', 'http://192.168.1.10:8000'), secret('key', 'Configuration key')],
    send: (c, m) => http(`${base(c.url)}/notify/${enc(c.key)}`, { json: { title: m.title, body: m.text, type: prio(m, 'info', 'warning', 'failure') } }) },
  webhook: { name: 'Any webhook (JSON)', help: 'Sends { title, message, level, link } for n8n, Node-RED, Zapier and your own scripts.',
    fields: [hook('URL', 'https://…'), secret('token', 'Bearer token', { optional: true })],
    send: (c, m) => http(c.url, { headers: c.token ? { Authorization: `Bearer ${c.token}` } : {}, json: { title: m.title, message: m.text, level: m.level, link: m.link || null } }) },
};

export const LEVELS = ['all', 'warn', 'error'];
const RANK = { info: 0, all: 0, warn: 1, error: 2 };

const rows = () => db.prepare('SELECT * FROM channels ORDER BY id').all().map((r) => ({ ...r, enabled: !!r.enabled, config: JSON.parse(r.config) }));
export const getChannel = (id) => rows().find((r) => r.id === Number(id));

/** For the web page: secrets are never sent back, only the fact that one is saved. */
export const publicChannels = () => rows().map(({ config, ...r }) => {
  const secrets = SERVICES[r.type].fields.filter((f) => f.secret).map((f) => f.key);
  return { ...r, saved: secrets.filter((k) => config[k]), config: Object.fromEntries(Object.entries(config).filter(([k]) => !secrets.includes(k))) };
});

/** Checks and cleans a settings form. Empty secret fields keep the saved value. */
export function cleanConfig(type, input = {}, saved = {}) {
  const out = {};
  for (const f of SERVICES[type].fields) {
    const v = String(input[f.key] ?? '').trim() || (f.secret ? saved[f.key] || '' : '');
    if (!v && !f.optional) throw new Error(`${f.label} is missing`);
    if (v.length > 2000 || /[\r\n]/.test(v)) throw new Error(`${f.label} is not valid`);
    if (v && f.type === 'url' && !/^https?:\/\/[^\s/]+/i.test(v)) throw new Error(`${f.label} must start with http:// or https://`);
    out[f.key] = v;
  }
  return out;
}

export function message(text, { level = 'info', approval = null } = {}) {
  const link = panelUrl() && `${panelUrl()}/#/${approval ? 'approvals' : ''}`;
  const md = approval && link ? `${text}\nAnswer here: ${link}` : text;
  return { title: approval ? 'AptDeck asks' : level === 'error' ? 'AptDeck problem' : 'AptDeck', md, text: md.replace(/\*\*|`/g, ''), level, link, approval };
}

export async function sendTo(ch, m) {
  for (let attempt = 1; ; attempt++) {
    try {
      await SERVICES[ch.type].send(ch.config, m);
      db.prepare('UPDATE channels SET last_ok = ?, last_error = NULL WHERE id = ?').run(now(), ch.id);
      return;
    } catch (e) {
      if (e.retry && attempt < 3 && !m.test) { await new Promise((r) => setTimeout(r, attempt * 4000).unref()); continue; }
      db.prepare('UPDATE channels SET last_error = ? WHERE id = ?').run(e.message.slice(0, 300), ch.id);
      throw e;
    }
  }
}

/** Sends to every channel that wants this level. Questions go to all of them. */
export function sendChannels(text, opts) {
  const m = message(text, opts);
  for (const ch of rows()) {
    if (!ch.enabled || (!m.approval && !opts.always && RANK[m.level] < RANK[ch.level])) continue;
    sendTo(ch, m).catch((e) => console.error(`notify ${ch.type} #${ch.id}: ${e.message}`));
  }
}

// --- Telegram buttons ----------------------------------------------------------
// The hub asks Telegram for button presses, so this works without a public address.
const pressers = (c) => new Set([...list(c.users), ...(String(c.chat_id).startsWith('-') ? [] : [String(c.chat_id)])]);

function telegramButtons(c, a) {
  if (!a || !pressers(c).size) return {};
  return { reply_markup: { inline_keyboard: answersFor(a).map((b) => [{ text: b.label, callback_data: `ap:${a.id}:${b.id}` }]) } };
}

export async function telegramChats(token) {
  if (pollers.has(token)) throw new Error('this bot is already in use by a saved channel');
  const r = await http(`https://api.telegram.org/bot${token}/getUpdates`, { json: { timeout: 0 } });
  const chats = new Map();
  for (const u of r.result || []) {
    const ch = (u.message || u.my_chat_member || u.channel_post)?.chat;
    if (ch) chats.set(ch.id, { id: String(ch.id), name: ch.title || [ch.first_name, ch.last_name].filter(Boolean).join(' ') || ch.username || String(ch.id) });
  }
  return [...chats.values()];
}

export async function onTelegramPress(token, q) {
  const say = (text) => http(`https://api.telegram.org/bot${token}/answerCallbackQuery`, { json: { callback_query_id: q.id, text: text.slice(0, 190) } });
  const chat = String(q.message?.chat?.id ?? '');
  const ch = rows().find((r) => r.type === 'telegram' && r.enabled && r.config.token === token && String(r.config.chat_id) === chat);
  if (!ch || !pressers(ch.config).has(String(q.from?.id))) return say('You are not allowed to answer this.');
  const m = /^ap:(\d+):(\w+)$/.exec(q.data || '');
  if (!m) return say('Unknown button.');
  let result;
  try { result = answerApproval(Number(m[1]), m[2], `telegram:${q.from.username || q.from.id}`); } catch (e) { return say(e.message); }
  await say(result);
  await http(`https://api.telegram.org/bot${token}/editMessageText`, { json: { chat_id: chat, message_id: q.message.message_id, text: `${(q.message.text || '').slice(0, 3500)}\n\n${result}` } });
}

const pollers = new Map(); // token -> AbortController
async function poll(token, stop) {
  let offset = 0;
  while (!stop.signal.aborted) {
    try {
      const r = await http(`https://api.telegram.org/bot${token}/getUpdates`, {
        json: { timeout: 50, offset, allowed_updates: ['callback_query'] }, signal: AbortSignal.any([stop.signal, AbortSignal.timeout(65_000)]) });
      for (const u of r.result || []) {
        offset = u.update_id + 1;
        if (u.callback_query) await onTelegramPress(token, u.callback_query).catch((e) => console.error('telegram:', e.message));
      }
    } catch {
      if (!stop.signal.aborted) await new Promise((r) => setTimeout(r, 15_000).unref());
    }
  }
}

/** Starts or stops listening for button presses so it matches the saved channels. */
export function syncTelegram() {
  const want = new Set(rows().filter((r) => r.type === 'telegram' && r.enabled && pressers(r.config).size).map((r) => r.config.token));
  for (const [token, stop] of pollers) if (!want.has(token)) { stop.abort(); pollers.delete(token); }
  for (const token of want) if (!pollers.has(token)) { const stop = new AbortController(); pollers.set(token, stop); poll(token, stop); }
}
export function stopTelegram() { for (const s of pollers.values()) s.abort(); pollers.clear(); }
