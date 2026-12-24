// Discord integration: notifications (bot channel or webhook) and a slash-command bot.
import {
  Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, ChannelType,
} from 'discord.js';
import { randomInt } from 'node:crypto';
import { listHosts, findHostByName, now, bundledAgent, isAgentOutdated, getSetting, setSetting, logEvent } from './db.js';
import { panelUrl } from './urls.js';
import { reportText } from './upkeep.js';
import { broadcast } from './ui.js';
import { publicHost, isOnline } from './agents.js';
import {
  startJob, refreshHost, requestApproval, answerApproval, answersFor, pendingApprovals,
  scheduleOneTimeReboot, cancelScheduledReboot,
} from './actions.js';

// Settings saved in the web page win over the DISCORD_* environment variables.
const env = process.env;
export function discordConfig() {
  const s = getSetting('discord') || {};
  const fromEnv = (env.DISCORD_ALLOWED_USERS || '').split(',').map((x) => x.trim()).filter(Boolean).map((id) => ({ id, name: id, env: true }));
  const people = [...(s.allowed || []), ...fromEnv.filter((e) => !s.allowed?.some((p) => p.id === e.id))];
  return { token: s.token || env.DISCORD_TOKEN || '', channel_id: s.channel_id || env.DISCORD_CHANNEL_ID || '', people, from_env: !s.token && !!env.DISCORD_TOKEN };
}
export const saveDiscord = (patch) => setSetting('discord', { ...getSetting('discord'), ...patch });
const isAllowed = (id) => discordConfig().people.some((p) => p.id === id);

let client = null;
let channel = null;
let status = { state: 'off', error: null };

const STYLES = { yes: ButtonStyle.Success, no: ButtonStyle.Danger };
const approvalButtons = (a) => [new ActionRowBuilder().addComponents(answersFor(a).map((b) =>
  new ButtonBuilder().setCustomId(`approval:${a.id}:${b.id}`).setLabel(b.label).setStyle(STYLES[b.style] || ButtonStyle.Secondary)))];

export async function sendDiscord(text, approval = null) {
  if (channel) {
    const mention = approval ? discordConfig().people.map((p) => `<@${p.id}> `).join('') : '';
    await channel.send({ content: (mention + text).slice(0, 2000), components: approval ? approvalButtons(approval) : [] });
  } else if (env.DISCORD_WEBHOOK_URL) {
    const extra = approval && panelUrl() ? `\nApprove in the dashboard: ${panelUrl()}/#/approvals` : '';
    const r = await fetch(env.DISCORD_WEBHOOK_URL, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: (text + extra).slice(0, 2000), allowed_mentions: { parse: [] } }),
    });
    if (!r.ok) throw new Error(`webhook HTTP ${r.status}`);
  }
}

export function hostLine(h) {
  const inv = h.inventory || {};
  const n = inv.updates?.length ?? '?';
  const sec = inv.updates?.filter((u) => u.security).length || 0;
  const m = h.metrics || {};
  const disk = Math.max(0, ...(m.disks || []).map((d) => d.pct));
  const tags = h.tags?.length ? ` [${h.tags.join(', ')}]` : '';
  return `${h.online ? '🟢' : '🔴'} **${h.name}**${tags} — ${h.info.os || '?'} · ${n} updates${sec ? ` (${sec} sec)` : ''}`
    + `${inv.reboot_required ? ' · ⚠️ reboot needed' : ''}`
    + (h.online ? ` · cpu ${m.cpu_pct ?? '?'}% · mem ${m.mem_pct ?? '?'}% · disk ${disk}%` : '');
}

const hostOpt = (o) => o.setName('host').setDescription('Host name').setRequired(true).setAutocomplete(true);
const commands = [
  new SlashCommandBuilder().setName('hosts').setDescription('List all managed hosts'),
  new SlashCommandBuilder().setName('status').setDescription('Show host details').addStringOption(hostOpt),
  new SlashCommandBuilder().setName('check').setDescription('Re-check available updates').addStringOption(hostOpt),
  new SlashCommandBuilder().setName('update').setDescription('Install updates now').addStringOption(hostOpt)
    .addBooleanOption((o) => o.setName('security_only').setDescription('Only security updates')),
  new SlashCommandBuilder().setName('reboot').setDescription('Reboot a host (asks for confirmation)').addStringOption(hostOpt),
  new SlashCommandBuilder().setName('schedule-reboot').setDescription('Schedule or cancel a reboot in N minutes (0 = cancel)')
    .addStringOption(hostOpt)
    .addIntegerOption((o) => o.setName('minutes').setDescription('Minutes from now (0 to cancel)').setRequired(true).setMinValue(0).setMaxValue(10080)),
  new SlashCommandBuilder().setName('poweroff').setDescription('Power off a host (asks for confirmation)').addStringOption(hostOpt),
  new SlashCommandBuilder().setName('update-agent').setDescription('Self-update the AptDeck agent on a host or all hosts')
    .addStringOption((o) => o.setName('host').setDescription('Host name or "all"').setRequired(true).setAutocomplete(true))
    .addBooleanOption((o) => o.setName('force').setDescription('Re-sync even if already up to date')),
  new SlashCommandBuilder().setName('report').setDescription('Short summary of all servers'),
  new SlashCommandBuilder().setName('link').setDescription('Allow yourself to manage servers, with the code from AptDeck settings')
    .addStringOption((o) => o.setName('code').setDescription('Code from Settings, Discord bot').setRequired(true)),
  new SlashCommandBuilder().setName('approvals').setDescription('Show pending approvals'),
];

async function onCommand(i) {
  const by = `discord:${i.user.username}`;
  const reply = (content, extra = {}) => i.reply({ content: content.slice(0, 2000), ...extra });
  if (i.commandName === 'hosts') {
    const hosts = listHosts().map(publicHost);
    return reply(hosts.length ? hosts.map(hostLine).join('\n') : 'No hosts yet.');
  }
  if (i.commandName === 'report') return reply(reportText());
  if (i.commandName === 'approvals') {
    const list = pendingApprovals();
    if (!list.length) return reply('No pending approvals.');
    return reply(`Pending: ${list.length}`).then(() => Promise.all(list.map((a) => i.followUp({
      content: `❓ **${a.host_name}**: ${a.kind} — ${a.reason}`, components: approvalButtons(a) }))));
  }
  if (i.commandName === 'update-agent') {
    const target = i.options.getString('host');
    const force = !!i.options.getBoolean('force');
    const b = bundledAgent();
    if (target.toLowerCase() === 'all') {
      const online = listHosts().filter((h) => isOnline(h.id));
      const targets = force ? online : online.filter((h) => isAgentOutdated(h.info, b));
      if (!targets.length) return reply(`All ${online.length} online host(s) are already running agent v${b.version} (\`${b.sha}\`).`);
      let started = 0;
      for (const h of targets) {
        try { startJob(h.id, 'agent_update', {}, by); started++; } catch { /* busy/offline */ }
      }
      return reply(`⬆️ Started agent self-update to v${b.version} (\`${b.sha}\`) on ${started}/${targets.length} host(s).`);
    }
    const host = publicHost(findHostByName(target));
    if (!host) return reply('Unknown host.', { flags: MessageFlags.Ephemeral });
    const job = startJob(host.id, 'agent_update', {}, by);
    return reply(`⬆️ Started agent self-update (job #${job.id}) on **${host.name}** → v${b.version} (\`${b.sha}\`).`);
  }
  const host = publicHost(findHostByName(i.options.getString('host')));
  if (!host) return reply('Unknown host.', { flags: MessageFlags.Ephemeral });
  if (i.commandName === 'status') {
    const inv = host.inventory;
    const p = host.policy;
    const pkgs = (inv.updates || []).slice(0, 25).map((u) => `${u.security ? '🔒' : '•'} ${u.name} ${u.version || ''}`).join('\n');
    const sched = p.auto_update ? (p.schedule_mode === 'cron' ? `cron \`${p.cron}\`` : `at ${p.time}`) : 'off';
    const rmode = p.reboot === 'window' ? `window ${p.reboot_window_start}–${p.reboot_window_end}` : p.reboot;
    const nextReb = host.state.scheduled_reboot_at ? `\nScheduled reboot: ${new Date(host.state.scheduled_reboot_at).toLocaleString()}` : '';
    return reply(`${hostLine(host)}\nKernel ${host.info.kernel || '?'} · Agent v${host.info.agent_version || '?'} · uptime ${Math.round((host.metrics.uptime || 0) / 3600)}h`
      + `\nPolicy: auto-update ${sched}, reboot: ${rmode}${nextReb}`
      + (pkgs ? `\n\`\`\`\n${pkgs}\n\`\`\`` : ''));
  }
  if (i.commandName === 'check') { refreshHost(host.id); return reply(`🔍 Checking updates on **${host.name}**…`); }
  if (i.commandName === 'update') {
    const job = startJob(host.id, 'upgrade', { security_only: !!i.options.getBoolean('security_only') }, by);
    return reply(`Started upgrade job #${job.id} on **${host.name}**. I'll report back here.`);
  }
  if (i.commandName === 'reboot') {
    requestApproval(host.id, 'reboot', `requested by ${i.user.username} via Discord`);
    return reply(`Reboot of **${host.name}** needs confirmation — use the buttons on the approval message.`,
      { flags: MessageFlags.Ephemeral });
  }
  if (i.commandName === 'schedule-reboot') {
    const mins = i.options.getInteger('minutes');
    if (mins === 0) {
      cancelScheduledReboot(host.id, by);
      return reply(`Cancelled scheduled reboot on **${host.name}**.`);
    }
    const at = now() + mins * 60_000;
    scheduleOneTimeReboot(host.id, at, by);
    return reply(`🕒 Scheduled reboot of **${host.name}** in ${mins} min (${new Date(at).toLocaleString()}).`);
  }
  if (i.commandName === 'poweroff') {
    requestApproval(host.id, 'shutdown', `poweroff requested by ${i.user.username} via Discord`);
    return reply(`Poweroff of **${host.name}** needs confirmation — use the buttons on the approval message.`,
      { flags: MessageFlags.Ephemeral });
  }
}

async function onButton(i) {
  const [, id, answer] = i.customId.split(':');
  const suffix = `\n${answerApproval(Number(id), answer, `discord:${i.user.username}`)}`;
  await i.update({ content: i.message.content.slice(0, 2000 - suffix.length) + suffix, components: [] });
}

// --- linking a Discord account with a code, so nobody has to look up user IDs ---------------------
let pairing = null; // { code, until, tries }
export function newPairingCode() {
  const code = Array.from({ length: 8 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[randomInt(32)]).join('');
  pairing = { code, until: now() + 10 * 60_000, tries: 0 };
  return code;
}
async function onLink(i) {
  const code = i.options.getString('code').trim().toUpperCase();
  const reply = (content) => i.reply({ content, flags: MessageFlags.Ephemeral });
  if (!pairing || pairing.until < now() || ++pairing.tries > 5) { pairing = null; return reply('No valid code. Make a new one in AptDeck: Settings, Discord bot.'); }
  if (code !== pairing.code) return reply('Wrong code.');
  pairing = null;
  const saved = (getSetting('discord')?.allowed || []).filter((p) => p.id !== i.user.id);
  saveDiscord({ allowed: [...saved, { id: i.user.id, name: i.user.username }] });
  broadcast({ type: 'event', event: logEvent(null, 'warn', `🤖 Discord user ${i.user.username} can now manage servers.`) });
  broadcast({ type: 'discord_changed' });
  return reply('✅ Done. You can use the commands and buttons now.');
}

export async function onInteraction(i) {
  try {
    if (i.isChatInputCommand() && i.commandName === 'link') return await onLink(i);
    if (!isAllowed(i.user.id)) {
      if (i.isAutocomplete()) await i.respond([]);
      else if (i.isRepliable()) await i.reply({ content: 'You are not allowed to manage servers. An AptDeck admin can give you a code for /link.', flags: MessageFlags.Ephemeral });
      return;
    }
    if (i.isAutocomplete()) {
      const q = String(i.options.getFocused()).toLowerCase();
      const opts = listHosts().filter((h) => h.name.toLowerCase().includes(q)).slice(0, 24)
        .map((h) => ({ name: h.name, value: h.name }));
      if (i.commandName === 'update-agent' && 'all'.includes(q)) opts.unshift({ name: 'all (every online host)', value: 'all' });
      return await i.respond(opts);
    }
    if (i.isChatInputCommand()) await onCommand(i);
    else if (i.isButton() && i.customId.startsWith('approval:')) await onButton(i);
  } catch (e) {
    if (i.isRepliable() && !i.replied && !i.deferred) await i.reply({ content: `⚠️ ${e.message}`, flags: MessageFlags.Ephemeral }).catch(() => {});
  }
}

export async function startDiscordBot() {
  stopDiscordBot();
  const cfg = discordConfig();
  if (!cfg.token) {
    console.log(env.DISCORD_WEBHOOK_URL ? 'Discord: webhook notifications only' : 'Discord: disabled');
    return;
  }
  status = { state: 'connecting', error: null };
  const c = client = new Client({ intents: [GatewayIntentBits.Guilds] });
  const rest = new REST().setToken(cfg.token);
  const body = commands.map((cmd) => cmd.toJSON());
  const fail = (what) => (e) => { console.error(`Discord: ${what}:`, e.message); if (client === c) status.error = `${what}: ${e.message}`; };
  // Commands go to each server, where they show up at once, instead of the slow global list.
  const register = (guildId) => rest.put(Routes.applicationGuildCommands(c.user.id, guildId), { body }).catch(fail('cannot add commands'));
  c.on('error', fail('connection problem'));
  c.on('guildCreate', (g) => { register(g.id); broadcast({ type: 'discord_changed' }); });
  c.on('interactionCreate', onInteraction);
  c.once('clientReady', async () => {
    if (client !== c) return;
    console.log(`Discord: logged in as ${c.user.tag}`);
    status = { state: 'online', error: null };
    if (cfg.channel_id) channel = await c.channels.fetch(cfg.channel_id).catch((e) => { fail('cannot open the channel')(e); return null; });
    await rest.put(Routes.applicationCommands(c.user.id), { body: [] }).catch(fail('cannot clear old commands'));
    for (const id of c.guilds.cache.keys()) await register(id);
    broadcast({ type: 'discord_changed' });
  });
  try { await c.login(cfg.token); } catch (e) {
    if (client === c) { status = { state: 'error', error: e.code === 'TokenInvalid' ? 'Discord does not accept this token' : e.message }; client = null; }
    c.destroy();
    throw e;
  }
}

/** Everything the settings page shows. The token itself is never included. */
export function discordStatus() {
  const cfg = discordConfig();
  const on = status.state === 'online' && client?.user;
  return {
    ...status, has_token: !!cfg.token, from_env: cfg.from_env, channel_id: cfg.channel_id, people: cfg.people,
    name: on ? client.user.tag : null,
    invite: on ? `https://discord.com/oauth2/authorize?client_id=${client.user.id}&scope=bot+applications.commands&permissions=3072` : null,
    servers: on ? client.guilds.cache.map((g) => ({ name: g.name,
      channels: g.channels.cache.filter((x) => x.type === ChannelType.GuildText).map((x) => ({ id: x.id, name: x.name })) })) : [],
  };
}

export function stopDiscordBot() {
  client?.destroy();
  client = null;
  channel = null;
  status = { state: 'off', error: null };
}
