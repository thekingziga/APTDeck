# Security

AptDeck gives **root on every connected server** to every hub **admin**.
Treat the hub like the keys to all your servers.

## Checklist
- [ ] Hub only over **HTTPS** (Caddy profile) or only inside a **VPN** (Tailscale/WireGuard).
- [ ] Strong, unique admin password (≥ 10 characters, use a password manager).
- [ ] Give each person their own account with the lowest role that works (see [usage.md](usage.md#team-and-roles)).
- [ ] `DISCORD_ALLOWED_USERS` contains only you (and people you trust with root), channel is private.
- [ ] Back up `hub.db` and keep the backup private.
- [ ] Remove hosts you no longer manage (revokes their secret).
- [ ] Keep the hub image updated (`docker compose pull && docker compose up -d`).

## How it is protected

| Area | Mechanism |
|---|---|
| Passwords | scrypt with a random salt; constant-time comparison |
| Sessions | random 256-bit token, stored only as SHA-256; cookie `HttpOnly`, `SameSite=Strict`, `Secure` on HTTPS; 7-day lifetime |
| Brute force | 10 failed logins per IP → 15 minute lock |
| Two-factor login | optional time-based codes, each accepted once, plus 8 single-use recovery codes; required for signing in through the internet address |
| Internet address | serves only agents unless an admin opens the panel there; tunnel traffic is recognised even before an address is saved |
| CSRF | state-changing API calls require `Content-Type: application/json` + SameSite cookies |
| WebSocket hijacking | browser socket checks that `Origin` matches the host |
| Browser hardening | strict Content-Security-Policy, `X-Frame-Options: DENY`, `nosniff`, no referrer |
| Agent enrollment | single-use token, valid 24 h, stored hashed |
| Agent identity | each agent gets its own random secret (stored hashed on the hub, mode 600 on the server) |
| Network | agents connect **out** to the hub; servers expose no ports. TLS is verified by the agent. |
| Discord | allow-list of user IDs for commands and buttons |
| Roles | checked on the hub for every request and for the terminal; role and password changes close open sessions at once |
| Audit | every sign-in, job, terminal session, approval, policy change and team change is logged with who did it |

## Known limits
- Messaging tokens are stored unencrypted in the hub's database and its backups.
- The hub stores job output (may contain package names / command output) in its database.
- If the hub is compromised, all agents can be controlled. That is inherent to the design.

## Reporting a vulnerability
Please open a private security advisory on GitHub
(**Security → Report a vulnerability**) instead of a public issue.
