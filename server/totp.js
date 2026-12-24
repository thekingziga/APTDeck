// Two-factor login: time-based one-time codes (RFC 6238) and single-use recovery codes.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { db, now } from './db.js';
import { sha256 } from './auth.js';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function newSecret() {
  return [...randomBytes(32)].map((b) => ALPHABET[b & 31]).join('');
}

function decode(secret) {
  let bits = 0, value = 0;
  const out = [];
  for (const c of secret) {
    value = (value << 5) | ALPHABET.indexOf(c);
    bits += 5;
    if (bits >= 8) { bits -= 8; out.push((value >>> bits) & 255); value &= (1 << bits) - 1; }
  }
  return Buffer.from(out);
}

export function codeAt(secret, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', decode(secret)).update(msg).digest();
  const o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}

/** Returns the matching time step, or 0. Allows 30 seconds of clock drift each way. */
export function matchStep(secret, code, at = now()) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return 0;
  const step = Math.floor(at / 30_000);
  return [step, step - 1, step + 1].find((s) => timingSafeEqual(Buffer.from(codeAt(secret, s)), Buffer.from(c))) || 0;
}

/** Checks a login code. Every code works once, recovery codes too. */
export function checkCode(userId, code) {
  const u = db.prepare('SELECT totp_secret, totp_step, recovery FROM users WHERE id = ?').get(userId);
  if (!u?.totp_secret) return false;
  const step = matchStep(u.totp_secret, code);
  if (step) return db.prepare('UPDATE users SET totp_step = ? WHERE id = ? AND totp_step < ?').run(step, userId, step).changes > 0;
  const hash = sha256(String(code || '').trim().toLowerCase().replace(/[^a-z0-9]/g, ''));
  const left = JSON.parse(u.recovery || '[]');
  if (!left.includes(hash)) return false;
  db.prepare('UPDATE users SET recovery = ? WHERE id = ?').run(JSON.stringify(left.filter((h) => h !== hash)), userId);
  return true;
}

export function enable(userId, secret, step) {
  const codes = Array.from({ length: 8 }, () => randomBytes(6).toString('hex'));
  db.prepare('UPDATE users SET totp_secret = ?, totp_pending = NULL, totp_step = ?, recovery = ? WHERE id = ?')
    .run(secret, step, JSON.stringify(codes.map((c) => sha256(c))), userId);
  return codes.map((c) => c.match(/.{4}/g).join('-'));
}

export const disable = (userId) =>
  db.prepare('UPDATE users SET totp_secret = NULL, totp_pending = NULL, recovery = NULL WHERE id = ?').run(userId);
