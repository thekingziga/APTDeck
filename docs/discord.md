# Discord notifications and bot

Two levels — pick one or use both:

| | Webhook | Bot |
|---|---|---|
| Notifications (updates, offline, disk, reboots…) | ✅ | ✅ |
| Approve / Deny buttons for reboots | – (link to the web UI instead) | ✅ |
| Slash commands `/hosts /status /check /update /reboot /schedule-reboot /poweroff /update-agent /approvals` | – | ✅ |
| Setup time | 1 minute | ~5 minutes |

If the bot is configured, notifications go to the bot's channel and the webhook is ignored.

## Webhook (notifications only)

**Settings → Notifications → Discord (webhook)**. (`DISCORD_WEBHOOK_URL` in `.env` still works too.)

## Bot (commands + buttons)

Open **Settings → Discord bot** and follow the four steps on that page:

1. **Create the bot** in the [developer portal](https://discord.com/developers/applications): New Application → Bot → Reset Token. Paste the token.
2. **Invite it** with the button on the page.
3. **Choose the channel** from the list. A test message arrives.
4. **Add a person:** the page shows a code, and that person types `/link CODE` in Discord. Only linked people can give orders.

The older settings `DISCORD_TOKEN`, `DISCORD_CHANNEL_ID` and `DISCORD_ALLOWED_USERS` in `.env` keep working. What you enter on the page wins.

## Using the bot

| Command | What it does |
|---|---|
| `/hosts` | All hosts: online, OS, updates (security), reboot needed, CPU/RAM/disk |
| `/status host:<name>` | Details, policy and the list of pending packages |
| `/check host:<name>` | Re-check available updates now |
| `/update host:<name> [security_only]` | Install updates now; result is posted when done |
| `/reboot host:<name>` | Posts an approval message — press **Approve reboot** to confirm |
| `/schedule-reboot host:<name> minutes:<N>` | Schedules a one-time reboot in `N` minutes (`0` cancels) |
| `/poweroff host:<name>` | Posts an approval message — press **Approve shutdown** to power off |
| `/update-agent host:<name\|all> [force]` | Self-updates the agent on one host or every online host |
| `/report` | Short summary of all servers |
| `/link code:<code>` | Allows you to give orders, with a code from the settings page |
| `/approvals` | Lists everything waiting for approval, with buttons |

Host names autocomplete while you type.

### The "ask before reboot" flow
1. In the web UI set a host's policy: *Install updates automatically* at e.g. 04:00 and
   *When an update needs a reboot* = **Ask me first**.
2. At 04:00 the hub upgrades the host and posts `✅ upgrade finished … Reboot required.`
3. Right after it asks, and **mentions** every allowed person, with four buttons:
   **Reboot now** · **Reboot at 03:00** (that server's maintenance window) · **Ask me tomorrow** · **No**.
4. After a reboot you get `🟢 back online after reboot`. If it doesn't come back within 10 minutes you get `🔴 has not come back`.

It also asks when a server installed updates by itself and now needs a reboot.

### Permissions
Only linked people (or `DISCORD_ALLOWED_USERS`) can run commands or press buttons; everybody else is refused. Still, use a **private channel** — notifications reveal host names
and package versions.

## Troubleshooting

The page **Settings → Discord bot** shows the state of the bot and the last error.

| Problem | Fix |
|---|---|
| "Discord does not accept this token" | Reset the token in the developer portal and paste the new one. |
| "cannot open the channel" | The bot can't see that channel: give it access in the channel permissions. |
| Slash commands don't appear | Restart Discord (Ctrl+R). Invite the bot again with the button on the page. |
| "You are not allowed" | Use **Add a person** and `/link`. |
| "already approved" | Someone already answered. |
