#!/usr/bin/env node
// Set a Nexus user's password. Usage: node scripts/set-password.js <username>
// Prompts twice (hidden) unless NEXUS_NEW_PASSWORD is set; logs that user out everywhere.
import readline from 'node:readline';
import { userByName, updateUser, listUsers } from '../server/accounts.js';

function hidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(question)) rl.output.write(question); };
    rl.question(question, (a) => { rl.close(); process.stdout.write('\n'); resolve(a); });
  });
}

const name = process.argv[2] || (listUsers().find((u) => u.is_admin) || {}).username;
const u = name && userByName(name);
if (!u) { console.error(`No user "${name || ''}". Users: ${listUsers().map((x) => x.username).join(', ') || 'none (use scripts/add-user.js)'}`); process.exit(1); }
let pw = process.env.NEXUS_NEW_PASSWORD;
if (!pw) {
  pw = await hidden(`New password for ${u.username}: `);
  const again = await hidden('Again: ');
  if (pw !== again) { console.error('The two entries differ; nothing changed.'); process.exit(1); }
}
if (pw.length < 8) { console.error('Use at least 8 characters.'); process.exit(1); }
updateUser(u.id, { password: pw });
console.log(`Password set for ${u.username}. Their devices have to log in again.`);
