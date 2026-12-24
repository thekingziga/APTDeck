// Regular chores: summary report, database backups, metrics history.
import { chmodSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { db, dbFile, listHosts, now, getSetting, setSetting } from './db.js';
import { isOnline } from './agents.js';
import { notify } from './notify.js';

// --- report --------------------------------------------------------------------
export const DEFAULT_REPORT = { mode: 'off', time: '09:00', day: 1 }; // off | daily | weekly, day 0 = Sunday
export const reportSettings = () => ({ ...DEFAULT_REPORT, ...getSetting('report') });

export function reportText(days = 1) {
  const hosts = listHosts();
  if (!hosts.length) return '📋 **Report**: no servers connected yet.';
  const since = now() - days * 86400e3;
  const jobs = db.prepare(`SELECT status, COUNT(*) n FROM jobs WHERE kind = 'upgrade' AND created_at > ? GROUP BY status`).all(since);
  const count = (s) => jobs.find((j) => j.status === s)?.n || 0;
  const updates = hosts.reduce((n, h) => n + (h.inventory.updates?.length || 0), 0);
  const names = (f) => hosts.filter(f).map((h) => h.name).join(', ');
  const disk = (h) => Math.max(0, ...(h.metrics.disks || []).map((d) => d.pct));
  const lines = [`📋 **${days > 1 ? 'Weekly' : 'Daily'} report**: ${hosts.filter((h) => isOnline(h.id)).length} of ${hosts.length} servers online`,
    `Updates waiting: ${updates} · update runs: ${count('success')} ok${count('failed') ? `, ${count('failed')} failed` : ''}`];
  const add = (label, v) => v && lines.push(`${label}: ${v}`);
  add('🔴 Offline', names((h) => !isOnline(h.id)));
  add('🔄 Reboot needed', names((h) => h.inventory.reboot_required));
  add('⚠️ Failed services', names((h) => h.inventory.failed_units?.length));
  add('💾 Disk over 80%', hosts.filter((h) => disk(h) > 80).map((h) => `${h.name} (${disk(h)}%)`).join(', '));
  if (lines.length === 2 && !updates) lines.push('✅ Nothing needs your attention.');
  return lines.join('\n');
}

function reportTick(d) {
  const r = reportSettings();
  if (r.mode === 'off' || (r.mode === 'weekly' && d.getDay() !== r.day)) return;
  const [h, m] = r.time.split(':').map(Number);
  const late = d.getHours() * 60 + d.getMinutes() - (h * 60 + m);
  const key = d.toDateString();
  if (late < 0 || late > 60 || getSetting('report_sent') === key) return;
  setSetting('report_sent', key);
  notify(reportText(r.mode === 'weekly' ? 7 : 1), { always: true });
}

// --- backups -------------------------------------------------------------------
const KEEP = 7;
const dir = dbFile === ':memory:' ? null : join(dirname(dbFile), 'backups');

function writeBackup(file) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  rmSync(file, { force: true });
  db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
  chmodSync(file, 0o600);
}

export function listBackups() {
  try {
    return readdirSync(dir).filter((f) => /^hub-\d{4}-\d\d-\d\d\.db$/.test(f)).sort().reverse()
      .map((name) => ({ name, size: statSync(join(dir, name)).size }));
  } catch { return []; }
}

export function freshBackup() {
  if (!dir) throw new Error('this hub runs without a database file');
  const file = join(dir, 'download.tmp');
  writeBackup(file);
  try { return readFileSync(file); } finally { rmSync(file, { force: true }); }
}

function backupTick(d) {
  if (!dir) return;
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  if (getSetting('backup_day') === day) return;
  setSetting('backup_day', day);
  try {
    writeBackup(join(dir, `hub-${day}.db`));
    for (const b of listBackups().slice(KEEP)) rmSync(join(dir, b.name));
  } catch (e) { notify(`⚠️ Backup of the AptDeck database failed: ${e.message}`, { level: 'warn' }); }
}

// --- metrics history: 5-minute averages, kept for 30 days -------------------------
const BUCKET = 5 * 60_000;
const open = new Map(); // hostId -> { t, n, cpu, mem, disk }

export function recordMetrics(id, m) {
  const t = Math.floor(m.at / BUCKET) * BUCKET;
  let b = open.get(id);
  if (b && b.t !== t) { flush(id, b); b = null; }
  if (!b) open.set(id, b = { t, n: 0, cpu: 0, mem: 0, disk: 0 });
  b.n++;
  b.cpu += m.cpu_pct || 0;
  b.mem += m.mem_pct || 0;
  b.disk = Math.max(0, ...(m.disks || []).map((x) => x.pct));
}
function flush(id, b) {
  db.prepare('INSERT OR REPLACE INTO metrics_history (host_id, t, cpu, mem, disk) SELECT id, ?, ?, ?, ? FROM hosts WHERE id = ?')
    .run(b.t, b.cpu / b.n, b.mem / b.n, b.disk, id);
}
export function flushMetrics() { for (const [id, b] of open) flush(id, b); open.clear(); }

export const RANGES = { '24h': 86400e3, '7d': 7 * 86400e3, '30d': 30 * 86400e3 };
export function longHistory(id, range) {
  const step = Math.max(BUCKET, RANGES[range] / 288);
  return db.prepare(`SELECT CAST(t / ? AS INTEGER) * ? AS t, round(avg(cpu), 1) cpu, round(avg(mem), 1) mem, round(max(disk), 1) disk
    FROM metrics_history WHERE host_id = ? AND t > ? GROUP BY 1 ORDER BY 1`).all(step, step, id, now() - RANGES[range]);
}

export function upkeepTick(d) { reportTick(d); backupTick(d); }
export function prune(t) { db.prepare('DELETE FROM metrics_history WHERE t < ?').run(t - RANGES['30d']); }
