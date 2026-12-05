// Kredensial admin tunggal dari ENV (tanpa tabel admin, tanpa seed database).
//   ADMIN_USERNAME       nama pengguna admin
//   ADMIN_PASSWORD_HASH  hash scrypt (BUAT dengan: npm run hash-password)  <- disarankan
//   ADMIN_PASSWORD       alternatif: password polos (hanya kalau hash tidak diisi)
import crypto from 'node:crypto';

import { safeEqual } from './payment.js';

const N = 16384, R = 8, P = 1, KEYLEN = 32;

// format: scrypt$N$r$p$saltB64$hashB64
export const hashPassword = (password, salt = crypto.randomBytes(16)) => {
    const hash = crypto.scryptSync(String(password), salt, KEYLEN, { N, r: R, p: P });
    return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${hash.toString('base64')}`;
};

export const verifyPassword = (password, stored) => {
    const parts = String(stored || '').split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const [, n, r, p, saltB64, hashB64] = parts;
    try {
        const expected = Buffer.from(hashB64, 'base64');
        const got = crypto.scryptSync(String(password), Buffer.from(saltB64, 'base64'), expected.length, {
            N: Number(n), r: Number(r), p: Number(p)
        });
        return got.length === expected.length && crypto.timingSafeEqual(got, expected);
    } catch {
        return false;
    }
};

const DUMMY_HASH = hashPassword('dummy-untuk-menyamakan-waktu');

// Baca konfigurasi sekali per panggilan (env bisa berubah di test).
export const adminConfig = (env = process.env) => {
    const username = env.ADMIN_USERNAME?.trim();
    const hash = env.ADMIN_PASSWORD_HASH?.trim();
    const plain = env.ADMIN_PASSWORD;
    if (!username || (!hash && !plain)) return null;
    return { username, hash: hash || null, plain: hash ? null : plain };
};

// Selalu mengerjakan satu verifikasi scrypt walau username salah -> waktu respons
// tidak membocorkan apakah username benar.
export const checkAdminLogin = (cfg, username, password) => {
    const userOk = safeEqual(String(username || ''), cfg.username);
    let passOk;
    if (cfg.hash) passOk = verifyPassword(password, userOk ? cfg.hash : DUMMY_HASH);
    else passOk = safeEqual(String(password || ''), cfg.plain);
    return userOk && passOk;
};

// Sidik jari kredensial: ganti password/username -> semua sesi admin lama gugur.
export const credentialFingerprint = cfg =>
    crypto.createHash('sha256').update(`${cfg.username}\n${cfg.hash || cfg.plain}`).digest('hex').slice(0, 16);
