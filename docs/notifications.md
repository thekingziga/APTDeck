# Notifications

**Settings → Notifications** sends messages to 30 services. Pick one, fill in the form and it sends a test message.
You can add as many as you like, and choose per service: everything, warnings and problems, or problems only.

Discord, Telegram, Slack, Microsoft Teams, Google Chat, Email (SMTP), WhatsApp (CallMeBot), Signal, ntfy, Gotify, Pushover,
Pushbullet, Pushcut, Bark, Home Assistant, Matrix, Mattermost, Rocket.Chat, Zulip, Webex, Nextcloud Talk, LINE,
SMS (Twilio), SMS (Vonage), PagerDuty, DingTalk, Lark / Feishu, WeCom, Apprise (100+ more) and any JSON webhook.

## Questions with buttons

When a server needs a reboot and its policy is **Ask me first**, AptDeck asks. This also happens when the server
installed updates on its own. The answers:

| Button | What happens |
|---|---|
| Reboot now | Reboots at once and tells you when the server is back |
| Reboot at 03:00 | Plans it for the start of that server's maintenance window |
| Ask me tomorrow | Asks again after 24 hours |
| No | Nothing happens |

The buttons work in the [Discord bot](discord.md), in Telegram and on the web page. Other services get a link to the web page.
In a private Telegram chat only you can press them. For a Telegram group, enter the user IDs that may.

Tokens and passwords are stored in the AptDeck database and never shown again in the web page.
