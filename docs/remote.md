# Servers outside your network

Servers call the panel, never the other way round. They need no open ports, only an address of the panel
that works from where they are. There are three ways to get one.

| | Domain needed | Open ports at home | Cost |
|---|---|---|---|
| [Cloudflare Tunnel](#cloudflare-tunnel) | yes, on Cloudflare | none | free |
| [Tailscale Funnel](#tailscale-funnel) | no | none | free |
| [Caddy on a VPS](hub.md#option-2--docker-compose-with-automatic-https-caddy) | yes | 80 and 443 | the VPS |

**What becomes visible:** with a tunnel, the internet address answers only to servers. The panel itself, with its
login page, stays on your own network. You can open it under **Settings → Access from outside**. Then everybody who
signs in from outside needs two-factor login.

## Cloudflare Tunnel

1. In the [Cloudflare dashboard](https://one.dash.cloudflare.com/) go to **Networks → Tunnels** (or **Connectors**),
   create a tunnel of the type **Cloudflared** and copy its token (the long text after `--token`).
2. In the tunnel add a **public hostname** (also called published application): for example `aptdeck.example.com`,
   type **HTTP**, URL `hub:8080` (use the service name of the panel in your compose file).
3. In `.env`:
   ```ini
   CLOUDFLARE_TUNNEL_TOKEN=eyJ...
   TRUST_PROXY=cloudflare
   ```
4. `docker compose --profile cloudflare up -d`
5. In AptDeck: **Settings → Access from outside**, enter `https://aptdeck.example.com`, save, then **Test the address**.

Do not put a Cloudflare Access login in front of this hostname, because servers cannot fill in a login page.

## Tailscale Funnel

1. Make a free [Tailscale](https://tailscale.com) account. Under **DNS** turn on **MagicDNS** and **HTTPS certificates**.
   Under **Access controls** allow Funnel (`nodeAttrs` with `"attr": ["funnel"]`; Tailscale offers to add it).
2. Under **Settings → Keys** create an auth key.
3. In `.env`:
   ```ini
   TS_AUTHKEY=tskey-auth-...
   TRUST_PROXY=1
   ```
4. `docker compose --profile tailscale up -d`
5. Your address is `https://aptdeck.<your-tailnet>.ts.net` (see the Tailscale machine list). Enter it in AptDeck under
   **Settings → Access from outside** and press **Test the address**. A new name can take a few minutes to work.

## How servers use it

- New servers: **Add host** offers an install command for "anywhere" or for your own network.
- Servers that are already connected learn the new address by themselves. They try the encrypted address first and use
  the local one when that fails, and the other way round.
- Before a server uses a plain `http://` address, the panel must prove that it knows that server's secret. So a laptop that
  finds a stranger's device at `http://192.168.1.10:8080` in another network does not talk to it.
