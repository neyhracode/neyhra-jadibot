// Kredensial admin tunggal dari ENV (tanpa tabel admin, tanpa seed database).
//   ADMIN_USERNAME        nama pengguna admin
//   ADMIN_PASSWORD_HASH    hash scrypt (BUAT dengan: npm run hash-password) — WAJIB
//
// S-09: dukungan ADMIN_PASSWORD polos DIHAPUS — password bentuk teks biasa di env
// tercuri/ter-log terlalu mudah. Tanpa ADMIN_PASSWORD_HASH, login admin 503.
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
    if (env.ADMIN_PASSWORD) {
        console.warn('[admin-auth] ADMIN_PASSWORD polos tidak lagi didukung (S-09). Buat ADMIN_PASSWORD_HASH: npm run hash-password');
    }
    if (!username || !hash) return null;
    return { username, hash, plain: null };
};

// Selalu mengerjakan satu verifikasi scrypt walau username salah -> waktu respons
// tidak membocorkan apakah username benar.
export const checkAdminLogin = (cfg, username, password) => {
    const userOk = safeEqual(String(username || ''), cfg.username);
    const passOk = verifyPassword(password, userOk ? cfg.hash : DUMMY_HASH);
    return userOk && passOk;
};

// Sidik jari kredensial: ganti password/username -> semua sesi admin lama gugur.
export const credentialFingerprint = cfg =>
    crypto.createHash('sha256').update(`${cfg.username}\n${cfg.hash}`).digest('hex').slice(0, 16);
