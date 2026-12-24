'use strict';
// Settings pages. Uses the helpers from app.js ($, esc, api, run, toast, S, app …).

const ROLE_TEXT = {
  viewer: 'can look at everything',
  operator: 'can also run updates and reboots, and manage services and containers',
  admin: 'can do everything, including the root terminal, commands, policies, hosts and team',
};
const PAGES = {
  account: ['My account', pageAccount],
  notifications: ['Notifications', pageNotifications],
  discord: ['Discord bot', pageDiscord],
  remote: ['Access from outside', pageRemote],
  upkeep: ['Reports & backups', pageUpkeep],
  team: ['Team', pageTeam],
};
const DOCS = 'https://github.com/thekingziga/aptdeck/blob/main/docs';

function viewSettings(page) {
  S.view = 'settings';
  const admin = S.user.role === 'admin';
  if (!Object.hasOwn(PAGES, page || '') || !admin) page = 'account';
  S.settingsPage = page;
  app.innerHTML = `<h1>Settings</h1>
    ${admin ? `<div class="tabs">${Object.entries(PAGES).map(([k, [t]]) => `<a href="#/settings/${k}" class="${k === page ? 'active' : ''}">${t}</a>`).join('')}</div>` : ''}
    <div id="set" class="stack" style="margin-top:16px;max-width:940px"></div>`;
  return run(PAGES[page][1])($('#set'));
}
const card = (title, body) => `<div class="card stack"><h2>${title}</h2>${body}</div>`;

// ---------------------------------------------------------------- account
function pageAccount(box) {
  box.innerHTML = card(`Signed in as ${esc(S.user.username)}`, `
      <p class="muted">Your role: <b>${esc(S.user.role)}</b>, ${ROLE_TEXT[S.user.role]}.</p>
      <p class="muted">AptDeck agent <code>v${esc(S.agentVersion)}</code>${S.agentSha ? ` (<code>${esc(S.agentSha.slice(0, 7))}</code>)` : ''}. Servers update their agent by themselves, unless that is off in their policy.</p>
      <div><button id="logout">Sign out</button></div>`)
    + card('Two-factor login', `<div id="tfa" class="stack"></div>`)
    + `<form class="card stack" id="pw"><h2>Change password</h2>
      <label class="field">Current password <input type="password" name="old" autocomplete="current-password" required></label>
      <label class="field">New password <input type="password" name="new" autocomplete="new-password" minlength="10" required></label>
      <div><button class="primary">Change password</button></div></form>`;
  $('#pw').onsubmit = run(async (e) => {
    e.preventDefault();
    await api('POST', '/api/password', { old: e.target.old.value, new: e.target.new.value });
    toast('Password changed. Please sign in again.');
    S.user = null; S.ws?.close(); route();
  });
  $('#logout').onclick = run(async () => { await api('POST', '/api/logout'); S.user = null; S.ws?.close(); location.hash = '#/'; route(); });
  renderTfa();
}

function renderTfa() {
  const el = $('#tfa');
  if (S.user.totp) {
    el.innerHTML = `<p><span class="badge ok">on</span> Signing in needs a code from your phone.</p>
      <form class="row" id="tfa-off"><input type="password" name="password" placeholder="Your password" aria-label="Your password" autocomplete="current-password" required><button class="danger">Turn off</button></form>`;
    $('#tfa-off').onsubmit = run(async (e) => {
      e.preventDefault();
      await api('POST', '/api/2fa/disable', { password: e.target.password.value });
      S.user.totp = false; renderTfa(); toast('Two-factor login is off.');
    });
    return;
  }
  el.innerHTML = `<p class="muted">Asks for a code from an app on your phone as well as your password. Recommended, because this panel controls your servers.</p>
    <div><button class="primary" id="tfa-on">Turn on</button></div>`;
  $('#tfa-on').onclick = run(async () => {
    const { secret, uri } = await api('POST', '/api/2fa/setup');
    const qr = qrcode(0, 'M');
    qr.addData(uri);
    qr.make();
    el.innerHTML = `<p>1. Scan this with Google Authenticator, Aegis, 2FAS or another authenticator app.</p>
      <div class="qr">${qr.createSvgTag({ cellSize: 5, margin: 10, scalable: true })}</div>
      <p class="muted small">Cannot scan? Type this key into the app: <code>${esc(secret.match(/.{4}/g).join(' '))}</code></p>
      <form class="row" id="tfa-code"><span>2. Type the 6 digits it shows:</span><input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" size="8" aria-label="Code" required><button class="primary">Confirm</button></form>`;
    $('#tfa-code').onsubmit = run(async (e) => {
      e.preventDefault();
      const { recovery } = await api('POST', '/api/2fa/enable', { code: e.target.code.value });
      S.user.totp = true;
      el.innerHTML = `<div class="banner"><b>Save these recovery codes now.</b> Each one signs you in once if you lose your phone. They are not shown again.</div>
        <pre class="log">${recovery.map(esc).join('\n')}</pre><div class="row"><button id="rc-copy">Copy</button><button class="primary" id="rc-ok">I saved them</button></div>`;
      $('#rc-copy').onclick = run(async () => { await copyText(recovery.join('\n')); toast('Copied.'); });
      $('#rc-ok').onclick = renderTfa;
    });
  });
}

// ---------------------------------------------------------------- notifications
const LEVEL_TEXT = { all: 'Everything', warn: 'Warnings and problems', error: 'Problems only' };

async function pageNotifications(box) {
  const { services, channels } = await api('GET', '/api/channels');
  const byType = Object.fromEntries(services.map((s) => [s.type, s]));
  box.innerHTML = `<div class="card stack"><h2>Where messages go</h2>
      ${channels.length ? `<div class="table-wrap"><table><thead><tr><th>Name</th><th>Service</th><th>Sends</th><th>Status</th><th></th></tr></thead><tbody>
      ${channels.map((c) => `<tr><td><b>${esc(c.name)}</b></td><td>${esc(byType[c.type].name)}</td><td class="small">${LEVEL_TEXT[c.level]}</td>
        <td class="small">${!c.enabled ? '<span class="muted">paused</span>' : c.last_error ? `<span class="err">${esc(c.last_error)}</span>` : c.last_ok ? `<span class="ok">worked ${ago(c.last_ok)}</span>` : '<span class="muted">not used yet</span>'}</td>
        <td><div class="actions-cell" style="flex-wrap:nowrap"><button class="small" data-test="${c.id}">Test</button><button class="small" data-edit="${c.id}">Edit</button>
          <button class="small" data-pause="${c.id}">${c.enabled ? 'Pause' : 'Resume'}</button><button class="small danger" data-del="${c.id}">Remove</button></div></td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted">No service yet. Pick one below. The <a href="#/settings/discord">Discord bot</a> is set up on its own page.</p>'}
      <p class="muted small">Questions such as "may I reboot?" always go to every service. Discord bot and Telegram messages have buttons for the answer; the others contain a link.</p></div>
    <div id="svc-form"></div>
    <div class="card stack"><div class="row spread"><h2>Add a service</h2><input id="svc-find" placeholder="Search ${services.length} services…" aria-label="Search services"></div>
      <div class="svc-grid">${services.map((s) => `<button data-add="${s.type}">${esc(s.name)}</button>`).join('')}</div></div>`;
  const reload = () => S.settingsPage === 'notifications' && S.view === 'settings' && run(pageNotifications)(box);
  const find = (id) => channels.find((c) => c.id === Number(id));
  $('#svc-find').oninput = (e) => {
    for (const b of box.querySelectorAll('[data-add]')) b.hidden = !b.textContent.toLowerCase().includes(e.target.value.trim().toLowerCase());
  };
  for (const b of box.querySelectorAll('[data-add]')) b.onclick = () => channelForm(byType[b.dataset.add], null, reload);
  for (const b of box.querySelectorAll('[data-edit]')) b.onclick = () => { const c = find(b.dataset.edit); channelForm(byType[c.type], c, reload); };
  for (const b of box.querySelectorAll('[data-test]')) b.onclick = run(async () => {
    b.disabled = true;
    try { await api('POST', `/api/channels/${b.dataset.test}/test`); toast('Sent. Check that it arrived.'); } finally { reload(); }
  });
  for (const b of box.querySelectorAll('[data-pause]')) b.onclick = run(async () => { await api('PATCH', `/api/channels/${b.dataset.pause}`, { enabled: !find(b.dataset.pause).enabled }); reload(); });
  for (const b of box.querySelectorAll('[data-del]')) b.onclick = run(async () => {
    if (!confirm(`Remove "${find(b.dataset.del).name}"?`)) return;
    await api('DELETE', `/api/channels/${b.dataset.del}`); reload();
  });
}

function channelForm(svc, ch, done) {
  const box = $('#svc-form');
  box.innerHTML = `<form class="card stack"><h2>${ch ? 'Edit' : 'Add'} ${esc(svc.name)}</h2><p class="muted">${esc(svc.help)}</p>
    ${svc.fields.map((f) => `<label class="field">${esc(f.label)}${f.optional ? ' (optional)' : ''}
      <input name="f_${f.key}" ${f.secret ? 'type="password" autocomplete="new-password"' : 'autocomplete="off"'} value="${esc(ch?.config[f.key] ?? (f.type === 'url' && !f.secret && /ntfy\.sh|api\.day\.app|matrix\.org/.test(f.placeholder) ? f.placeholder : ''))}"
      placeholder="${esc(ch?.saved.includes(f.key) ? 'saved, leave empty to keep it' : f.placeholder)}" ${f.optional || ch?.saved.includes(f.key) ? '' : 'required'}></label>`).join('')}
    ${svc.type === 'telegram' ? '<div class="row"><button type="button" id="tg-find">Find my chat</button><span id="tg-chats" class="row"></span></div>' : ''}
    <div class="row"><label class="field">Name <input name="name" value="${esc(ch?.name || svc.name)}" maxlength="60" required></label>
      <label class="field">Send <select name="level">${Object.entries(LEVEL_TEXT).map(([k, t]) => `<option value="${k}" ${k === (ch?.level || (['twilio', 'vonage', 'pagerduty'].includes(svc.type) ? 'error' : 'all')) ? 'selected' : ''}>${t}</option>`).join('')}</select></label></div>
    <div class="row"><button class="primary">${ch ? 'Save and test' : 'Add and test'}</button><button type="button" id="svc-cancel">Cancel</button></div></form>`;
  const f = box.firstElementChild;
  f.scrollIntoView({ block: 'nearest' });
  $('#svc-cancel').onclick = () => { box.innerHTML = ''; };
  if (svc.type === 'telegram') $('#tg-find').onclick = run(async () => {
    const { chats } = await api('POST', '/api/telegram-chats', { token: f.f_token.value });
    $('#tg-chats').innerHTML = chats.length ? chats.map((c) => `<button type="button" class="small" data-chat="${esc(c.id)}">${esc(c.name)}</button>`).join('') : '<span class="warn">Nothing found. Write a message to your bot first.</span>';
    for (const b of box.querySelectorAll('[data-chat]')) b.onclick = () => { f.f_chat_id.value = b.dataset.chat; };
  });
  f.onsubmit = run(async (e) => {
    e.preventDefault();
    const body = { name: f.elements.name.value, level: f.level.value, config: Object.fromEntries(svc.fields.map((x) => [x.key, f[`f_${x.key}`].value])) };
    let id = ch?.id;
    if (ch) await api('PATCH', `/api/channels/${id}`, body);
    else ({ id } = await api('POST', '/api/channels', { type: svc.type, ...body }));
    try { await api('POST', `/api/channels/${id}/test`); toast('Saved, and a test message is on its way.'); } finally { done(); }
  });
}

// ---------------------------------------------------------------- discord bot
async function pageDiscord(box) {
  const d = await api('GET', '/api/discord');
  if (S.settingsPage !== 'discord') return;
  const badge = { online: '<span class="badge ok">online</span>', connecting: '<span class="badge warn">connecting…</span>', error: '<span class="badge err">problem</span>', off: '<span class="badge">off</span>' }[d.state];
  const chans = d.servers.flatMap((s) => s.channels.map((c) => ({ ...c, server: s.name })));
  const step = (n, done, title, body) => `<div class="card stack"><h2>${done ? '✅' : `${n}.`} ${title}</h2>${body}</div>`;
  box.innerHTML = `<div class="card stack"><div class="row"><h2 style="margin:0">Discord bot</h2>${badge}${d.name ? `<b>${esc(d.name)}</b>` : ''}</div>
      <p class="muted">The bot tells you what happens and asks before it reboots a server, with buttons: reboot now, tonight, ask me tomorrow, or no. It also has commands such as <code>/hosts</code>, <code>/update</code>, <code>/reboot</code> and <code>/report</code>.</p>
      ${d.error ? `<p class="err">${esc(d.error)}</p>` : ''}</div>
    ${step(1, d.has_token && d.state !== 'error', 'Create the bot', `
      <ol><li>Open <a href="https://discord.com/developers/applications" target="_blank" rel="noreferrer">Discord developer portal</a>, press <b>New Application</b> and name it AptDeck.</li>
        <li>On the left choose <b>Bot</b>, press <b>Reset Token</b> and copy the token.</li><li>Paste it here.</li></ol>
      <form class="row" id="dc-token"><input type="password" name="token" autocomplete="new-password" placeholder="${d.has_token ? 'saved, paste a new one to replace it' : 'Bot token'}" aria-label="Bot token" style="flex:1;min-width:220px" required>
        <button class="primary">Save</button>${d.has_token && !d.from_env ? '<button type="button" class="danger" id="dc-off">Turn off</button>' : ''}</form>
      ${d.from_env ? '<p class="muted small">The current token comes from the DISCORD_TOKEN setting of the container.</p>' : ''}`)}
    ${step(2, chans.length > 0, 'Invite it to your Discord server', d.invite
    ? `<div class="row"><a class="btn" href="${esc(d.invite)}" target="_blank" rel="noreferrer">Invite the bot</a><button id="dc-ref">Refresh</button><span class="muted">${d.servers.length ? `In: ${d.servers.map((s) => esc(s.name)).join(', ')}` : 'Not in any server yet.'}</span></div>`
    : '<p class="muted">Finish step 1 first.</p>')}
    ${step(3, d.state === 'online' && !!d.channel_id, 'Choose the channel for messages', chans.length
    ? `<form class="row" id="dc-chan"><select name="channel" aria-label="Channel" required><option value="">Choose…</option>${chans.map((c) => `<option value="${esc(c.id)}" ${c.id === d.channel_id ? 'selected' : ''}>#${esc(c.name)} (${esc(c.server)})</option>`).join('')}</select>
        <button class="primary">Save and send a test</button></form><p class="muted small">Use a private channel: messages contain server names.</p>`
    : '<p class="muted">Finish step 2 first.</p>')}
    ${step(4, d.people.length > 0, 'Choose who may give orders', `
      <p class="muted">Only these people can use the commands and buttons. They can do everything the bot can, whatever their role on this website.</p>
      ${d.people.map((p) => `<div class="row"><b>${esc(p.name)}</b>${p.env ? '<span class="muted small">from DISCORD_ALLOWED_USERS</span>' : `<button class="small danger" data-unlink="${esc(p.id)}">Remove</button>`}</div>`).join('') || '<p class="warn">Nobody yet, so nobody can press the buttons.</p>'}
      <div class="row"><button id="dc-code" ${d.state === 'online' ? '' : 'disabled'}>Add a person</button><span id="dc-code-out"></span></div>`)}`;
  const save = (body, msg) => run(async () => { try { await api('POST', '/api/discord', body); if (msg) toast(msg); } finally { run(pageDiscord)(box); } })();
  $('#dc-token').onsubmit = (e) => { e.preventDefault(); save({ token: e.target.token.value }); };
  if ($('#dc-off')) $('#dc-off').onclick = () => confirm('Turn off the Discord bot and forget its token?') && save({ token: '' }, 'The bot is off.');
  if ($('#dc-ref')) $('#dc-ref').onclick = () => run(pageDiscord)(box);
  if ($('#dc-chan')) $('#dc-chan').onsubmit = run(async (e) => {
    e.preventDefault();
    const { channel } = e.target;
    await api('POST', '/api/discord', { channel_id: channel.value });
    try { await api('POST', '/api/discord/test'); toast('Test message sent.'); } finally { run(pageDiscord)(box); }
  });
  for (const b of box.querySelectorAll('[data-unlink]')) b.onclick = () => save({ remove_person: b.dataset.unlink });
  $('#dc-code').onclick = run(async () => {
    const { code, minutes } = await api('POST', '/api/discord/code');
    $('#dc-code-out').innerHTML = `In Discord, that person types <code>/link ${esc(code)}</code> within ${minutes} minutes.`;
  });
}

// ---------------------------------------------------------------- access from outside
async function pageRemote(box) {
  const r = await api('GET', '/api/remote');
  const via = [...S.hosts.values()].filter((h) => h.online);
  box.innerHTML = `<div class="card stack"><h2>Servers outside your network</h2>
      <p>Servers always call the panel, never the other way round, so they need no open ports. The panel only needs an address that works from everywhere.</p>
      <p class="muted">Local address: <code>${esc(r.local)}</code>. Connected servers learn every address here by themselves and switch when one stops working.</p>
      <form class="stack" id="rm-form">
        <label class="field">Internet address <input name="url" value="${esc(r.url)}" placeholder="https://aptdeck.example.com"></label>
        <label class="check"><input type="checkbox" name="open_panel" ${r.open_panel ? 'checked' : ''}> Also let people open this panel at that address</label>
        <p class="muted small">Without the tick, only servers can use the internet address and the panel stays at home. That is safer. With it, everyone who signs in from outside needs two-factor login.</p>
        <div class="row"><button class="primary">Save</button><button type="button" id="rm-test" ${r.url ? '' : 'disabled'}>Test the address</button><span id="rm-out"></span></div></form></div>
    ${card('How do I get an address?', `
      <p><b>You have your own domain:</b> Cloudflare Tunnel. Free, and no open ports at home. <a href="${DOCS}/remote.md#cloudflare-tunnel" target="_blank" rel="noreferrer">Steps</a></p>
      <p><b>You have no domain:</b> Tailscale Funnel. Free, and you get a name ending in <code>.ts.net</code>. <a href="${DOCS}/remote.md#tailscale-funnel" target="_blank" rel="noreferrer">Steps</a></p>
      <p><b>The panel runs on a VPS:</b> use the built-in HTTPS with your domain. <a href="${DOCS}/hub.md#option-2--docker-compose-with-automatic-https-caddy" target="_blank" rel="noreferrer">Steps</a></p>`)}
    ${via.length ? card('Connected now', `<div class="table-wrap"><table><thead><tr><th>Server</th><th>Uses</th></tr></thead><tbody>${via.map((h) => `<tr><td>${esc(h.name)}</td><td class="mono small">${esc(h.info.hub || 'unknown, agent is older')}</td></tr>`).join('')}</tbody></table></div>`) : ''}`;
  $('#rm-form').onsubmit = run(async (e) => {
    e.preventDefault();
    await api('POST', '/api/remote', { url: e.target.url.value, open_panel: e.target.open_panel.checked });
    toast('Saved. Connected servers have been told.');
    run(pageRemote)(box);
  });
  $('#rm-test').onclick = run(async () => {
    $('#rm-out').textContent = 'Testing…';
    try { await api('POST', '/api/remote/test'); $('#rm-out').innerHTML = '<span class="ok">It works.</span>'; }
    catch (e) { $('#rm-out').innerHTML = `<span class="err">${esc(e.message)}</span>`; }
  });
}

// ---------------------------------------------------------------- reports and backups
async function pageUpkeep(box) {
  const { report, backups } = await api('GET', '/api/upkeep');
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const opt = (v, t, sel) => `<option value="${v}" ${v === sel ? 'selected' : ''}>${t}</option>`;
  box.innerHTML = `<form class="card stack" id="rep"><h2>Summary report</h2>
      <p class="muted">One short message about all servers: who is offline, which updates wait, who needs a reboot.</p>
      <div class="row"><label class="field">Send <select name="mode">${opt('off', 'never', report.mode)}${opt('daily', 'every day', report.mode)}${opt('weekly', 'every week', report.mode)}</select></label>
        <label class="field" id="rep-day" ${report.mode === 'weekly' ? '' : 'hidden'}>On <select name="day">${days.map((t, i) => opt(i, t, report.day)).join('')}</select></label>
        <label class="field">At <input type="time" name="time" value="${esc(report.time)}" required></label></div>
      <div class="row"><button class="primary">Save</button><button type="button" id="rep-show">Show it now</button></div><pre class="log" id="rep-out" hidden></pre></form>
    ${card('Backups', `<p class="muted">AptDeck saves its database every day and keeps the last 7, in the <code>backups</code> folder next to the database.</p>
      ${backups.length ? `<ul>${backups.map((b) => `<li><code>${esc(b.name)}</code> <span class="muted small">${bytes(b.size)}</span></li>`).join('')}</ul>` : '<p class="muted">None yet. The first one is made within a minute after the start.</p>'}
      <p class="warn small">A backup holds the keys to your servers and messaging services. Keep it private.</p>
      <div><button id="bk">Download a backup now</button></div>`)}`;
  const f = $('#rep');
  f.mode.onchange = () => { $('#rep-day').hidden = f.mode.value !== 'weekly'; };
  f.onsubmit = run(async (e) => { e.preventDefault(); await api('POST', '/api/report', { mode: f.mode.value, time: f.time.value, day: Number(f.day.value) }); toast('Saved.'); });
  $('#rep-show').onclick = run(async () => { const { text } = await api('GET', '/api/report'); $('#rep-out').hidden = false; $('#rep-out').textContent = text.replace(/\*\*/g, ''); });
  $('#bk').onclick = run(async () => {
    const r = await fetch('/api/backup', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
    if (!r.ok) throw new Error((await r.json()).error);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await r.blob());
    a.download = `aptdeck-${new Date().toISOString().slice(0, 10)}.db`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  });
}

// ---------------------------------------------------------------- team
async function pageTeam(box) {
  const users = await api('GET', '/api/users');
  const options = (sel) => Object.keys(ROLE_TEXT).map((r) => `<option value="${r}" ${r === sel ? 'selected' : ''}>${r}</option>`).join('');
  box.innerHTML = `<div class="card stack"><h2>Team</h2>
    <div class="table-wrap"><table><thead><tr><th>Username</th><th>Role</th><th>Two-factor</th><th>Added</th><th></th></tr></thead><tbody>
      ${users.map((u) => `<tr><td><b>${esc(u.username)}</b></td>
        <td>${u.id === S.user.id ? `${esc(u.role)} (you)` : `<select data-urole="${u.id}" aria-label="Role of ${esc(u.username)}">${options(u.role)}</select>`}</td>
        <td class="small">${u.totp ? '<span class="ok">on</span>' : '<span class="muted">off</span>'}</td><td class="small muted">${when(u.created_at)}</td>
        <td><div class="actions-cell">${u.id === S.user.id ? '' : `${u.totp ? `<button class="small" data-utfa="${u.id}">Turn off two-factor</button>` : ''}<button class="small" data-upass="${u.id}">Set password</button><button class="small danger" data-udel="${u.id}">Remove</button>`}</div></td></tr>`).join('')}
    </tbody></table></div>
    <form class="row" id="add-user">
      <input name="username" placeholder="Username" aria-label="Username" autocomplete="off" required>
      <input name="password" type="password" placeholder="First password (10+ characters)" aria-label="First password" autocomplete="new-password" minlength="10" required style="min-width:240px">
      <select name="role" aria-label="Role">${options('viewer')}</select>
      <button class="primary">Add person</button></form>
    <ul class="muted small">${Object.entries(ROLE_TEXT).map(([r, t]) => `<li><b>${r}</b> ${t}</li>`).join('')}</ul></div>`;
  const nameOf = (id) => users.find((u) => u.id === Number(id)).username;
  for (const s of box.querySelectorAll('[data-urole]')) {
    s.onchange = async () => {
      try { await api('PATCH', `/api/users/${s.dataset.urole}`, { role: s.value }); toast(`${nameOf(s.dataset.urole)} is now ${s.value}.`); }
      catch (e) { toast(e.message, true); }
      run(pageTeam)(box);
    };
  }
  for (const b of box.querySelectorAll('[data-upass]')) {
    b.onclick = run(async () => {
      const password = prompt(`New password for ${nameOf(b.dataset.upass)} (10+ characters). They are signed out.`);
      if (!password) return;
      await api('PATCH', `/api/users/${b.dataset.upass}`, { password });
      toast('Password set.');
    });
  }
  for (const b of box.querySelectorAll('[data-utfa]')) {
    b.onclick = run(async () => {
      if (!confirm(`Turn off two-factor login for ${nameOf(b.dataset.utfa)}? Only do this if they lost their phone.`)) return;
      await api('PATCH', `/api/users/${b.dataset.utfa}`, { totp: false });
      run(pageTeam)(box);
    });
  }
  for (const b of box.querySelectorAll('[data-udel]')) {
    b.onclick = run(async () => {
      if (!confirm(`Remove ${nameOf(b.dataset.udel)}? They are signed out at once.`)) return;
      await api('DELETE', `/api/users/${b.dataset.udel}`);
      run(pageTeam)(box);
    });
  }
  $('#add-user').onsubmit = run(async (e) => {
    e.preventDefault();
    const f = e.target;
    await api('POST', '/api/users', { username: f.username.value.trim(), password: f.password.value, role: f.role.value });
    toast(`${f.username.value.trim()} can sign in now.`);
    run(pageTeam)(box);
  });
}
