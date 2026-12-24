// Recover an account:  node server/reset-password.js <username>
// With Docker:         docker exec aptdeck node server/reset-password.js <username>
import { db, closeDb } from './db.js';
import { hashPassword, randomToken } from './auth.js';

const name = process.argv[2] || '';
const user = db.prepare('SELECT id, username, role FROM users WHERE lower(username) = lower(?)').get(name);
if (!user) {
  const all = db.prepare('SELECT username FROM users').all().map((u) => u.username).join(', ');
  console.error(`Usage: node server/reset-password.js <username>\nAccounts: ${all || 'none yet'}`);
  process.exitCode = 1;
} else {
  const password = randomToken(12);
  db.prepare('UPDATE users SET pass_hash = ?, totp_secret = NULL, totp_pending = NULL, recovery = NULL WHERE id = ?').run(hashPassword(password), user.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
  console.log(`New password for ${user.username} (${user.role}): ${password}\nTwo-factor login is off. Sign in, change the password under Settings and turn it on again.`);
}
closeDb();
