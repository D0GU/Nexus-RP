#!/usr/bin/env node
// Add a Nexus user from the shell (the admin can also do this in Settings -> Users).
// Usage: node scripts/add-user.js <username> [--admin]      (password asked twice, hidden, or NEXUS_NEW_PASSWORD)
import readline from 'node:readline';
import { createUser } from '../server/accounts.js';

function hidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(question)) rl.output.write(question); };
    rl.question(question, (a) => { rl.close(); process.stdout.write('\n'); resolve(a); });
  });
}
const name = process.argv[2];
if (!name) { console.error('Usage: node scripts/add-user.js <username> [--admin]'); process.exit(1); }
let pw = process.env.NEXUS_NEW_PASSWORD;
if (!pw) {
  pw = await hidden(`Password for ${name}: `);
  if (pw !== await hidden('Again: ')) { console.error('The two entries differ.'); process.exit(1); }
}
try { const u = createUser({ username: name, password: pw, is_admin: process.argv.includes('--admin') }); console.log(`Added ${u.username}${u.is_admin ? ' (admin)' : ''}.`); }
catch (e) { console.error(e.message); process.exit(1); }
