// Nightly backup: readable chat transcripts + a consistent SQLite copy + media, in BACKUP_DIR/<date>/.
// Keeps 30 daily copies. Run by the server's scheduler, or by hand: node server/backup.js
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { BACKUP_DIR, MEDIA_DIR, DATA_DIR } from './config.js';
import { db, q, asUser } from './db.js';

const ACCOUNTS_FILE = process.env.NEXUS_ACCOUNTS_DB || path.join(DATA_DIR, 'accounts.sqlite');

const KEEP = 30;
export const safeName = (s) => String(s || 'untitled').replace(/[\/\\:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || 'untitled';

export function localDay(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: process.env.TZ || 'America/Belize', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** One folder per day; inside it one folder per user with readable transcripts and a database copy. */
export function runBackup(users) {
  const day = localDay();
  const dest = path.join(BACKUP_DIR, day);
  const tmp = dest + '.part';
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  for (const u of users) {
    asUser(u.id, () => {
      const dir = path.join(tmp, safeName(u.username));
      fs.mkdirSync(path.join(dir, 'chats'), { recursive: true });
      for (const c of q('SELECT * FROM chats ORDER BY id')) {
        const msgs = q('SELECT * FROM messages WHERE chat_id = ? ORDER BY id', c.id);
        let md = `# ${c.title}\n\n`;
        if (c.summary) md += `> Summary: ${c.summary.replace(/\n/g, ' ')}\n\n`;
        for (const m of msgs) md += `**${m.name || (m.role === 'user' ? 'You' : 'System')}**${m.hidden ? ' (hidden)' : ''}\n\n${m.content}\n\n---\n\n`;
        fs.writeFileSync(path.join(dir, 'chats', `${String(c.id).padStart(4, '0')} ${safeName(c.title)}.md`), md);
      }
      db.exec(`VACUUM INTO '${path.join(dir, 'nexus.sqlite').replace(/'/g, "''")}'`);
    }, u);
  }
  if (fs.existsSync(ACCOUNTS_FILE)) { const a = new DatabaseSync(ACCOUNTS_FILE); a.exec(`VACUUM INTO '${path.join(tmp, 'accounts.sqlite').replace(/'/g, "''")}'`); a.close(); }
  if (fs.existsSync(MEDIA_DIR)) fs.cpSync(MEDIA_DIR, path.join(tmp, 'media'), { recursive: true, filter: (src) => !src.includes(`${path.sep}tmp`) });
  fs.writeFileSync(path.join(tmp, 'README.txt'),
    'Nexus backup.\n<username>/chats/  readable transcript of every chat\n<username>/nexus.sqlite  that user\'s database (restore to ~/.local/share/nexus/users/<id>.sqlite with the service stopped)\naccounts.sqlite  users and logins\nmedia/  avatars, portraits and gallery images\n');
  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(tmp, dest);
  const days = fs.readdirSync(BACKUP_DIR).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  for (const old of days.slice(0, Math.max(0, days.length - KEEP))) fs.rmSync(path.join(BACKUP_DIR, old), { recursive: true, force: true });
  return dest;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { listUsers } = await import('./accounts.js');
  console.log('backup written to', runBackup(listUsers()));
}
