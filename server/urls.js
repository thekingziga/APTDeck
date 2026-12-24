// Addresses of this hub. PUBLIC_URL (env) is the main one, normally on the local network.
// The optional internet address from Settings is a second way in for agents. Unless the admin
// opens it, that address serves agents only: whoever signs in here has root on every server.
import { randomUUID } from 'node:crypto';
import { getSetting, setSetting } from './db.js';

const clean = (u) => String(u || '').trim().replace(/\/+$/, '');
const envUrl = () => clean(process.env.PUBLIC_URL);

export const remote = () => ({ url: '', open_panel: false, ...getSetting('remote') });

export function instanceId() {
  let id = getSetting('instance_id');
  if (!id) { id = randomUUID(); setSetting('instance_id', id); }
  return id;
}

const hostOf = (u) => { try { return new URL(u).host.toLowerCase(); } catch { return ''; } };

const hostHeader = (req) => String(req.headers.host || '').toLowerCase().replace(/:443$/, '').replace(/\.$/, '');

/**
 * True when the request came in through the internet address from Settings, or through a Cloudflare or
 * Tailscale tunnel at all, so a tunnel that is only half set up does not show the panel to everybody.
 * An address set as PUBLIC_URL is a normal way in.
 */
export function viaInternet(req) {
  const h = hostHeader(req);
  if (h && h === hostOf(envUrl())) return false;
  return !!(req.headers['cf-ray'] || req.headers['tailscale-funnel-request']) || (!!h && h === hostOf(remote().url));
}

const AGENT_PATHS = /^\/(install\.sh$|agent\/|api\/agent\/|ws\/agent$)/;
export const blockedFromInternet = (req, pathname) =>
  viaInternet(req) && !remote().open_panel && !AGENT_PATHS.test(pathname);

export function isHttps(req) {
  return req.headers['x-forwarded-proto']?.split(',')[0].trim() === 'https'
    || [remote().url, envUrl()].some((u) => u.startsWith('https:') && hostOf(u) === hostHeader(req));
}

/** Address on the local network (or the only address there is). */
export const localUrl = (req) => envUrl() || (req ? `${isHttps(req) ? 'https' : 'http'}://${req.headers.host}` : '');

/** Every address an agent may use, best first: encrypted ones before plain http. */
export function agentUrls() {
  const list = [...new Set([remote().url, envUrl()].filter(Boolean))];
  return list.sort((a, b) => b.startsWith('https:') - a.startsWith('https:'));
}

/** Address to put in messages, for a person to open. */
export function panelUrl() {
  const r = remote();
  return r.url && r.open_panel ? r.url : envUrl();
}

/**
 * Address of the client, for the login limit. TRUST_PROXY=1 uses the entry our own proxy appended to
 * X-Forwarded-For (earlier ones can be made up); TRUST_PROXY=cloudflare uses CF-Connecting-IP.
 */
export function clientIp(req) {
  const mode = process.env.TRUST_PROXY;
  const fwd = mode === 'cloudflare' ? req.headers['cf-connecting-ip']
    : mode === '1' ? req.headers['x-forwarded-for']?.split(',').pop() : '';
  return fwd?.trim() || req.socket.remoteAddress;
}
