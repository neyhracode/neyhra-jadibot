// Buat hash password admin untuk env ADMIN_PASSWORD_HASH.
//   npm run hash-password            (prompt, input tersembunyi)
//   npm run hash-password -- 'pass'  (langsung; password tersimpan di riwayat shell!)
import readline from 'node:readline';

import { hashPassword } from '../lib/admin-auth.js';

const ask = q => new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const w = rl._writeToOutput;
    rl._writeToOutput = s => { if (!rl.__started) w.call(rl, s); };
    rl.question(q, a => { rl.close(); process.stdout.write('\n'); resolve(a); });
    rl.__started = true;
});

const pw = process.argv[2] ?? await ask('Password admin: ');
if (!pw || pw.length < 10) {
    console.error('Password minimal 10 karakter.');
    process.exit(1);
}
console.log('\nTempel ke env Vercel (ADMIN_PASSWORD_HASH), tanpa tanda kutip:\n');
console.log(hashPassword(pw));
