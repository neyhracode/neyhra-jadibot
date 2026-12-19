// Aplikasi web NeyhraBot untuk VERCEL (serverless) — dipakai tanpa app.listen.
// Entry point function: web/api/index.js. Untuk development lokal jalankan
// web/dev-server.js (tetap bisa `npm run web`).
//
// Perubahan dari versi Express+SQLite (prompt bagian B):
//  - MongoDB Atlas (client global reuse, lihat lib/mongo.js) — tanpa disk.
//  - oauthStates pindah ke cookie HttpOnly bertanda tangan umur pendek
//    (callback bisa jatuh ke instance lain; Map memori tidak reliabel).
//  - rateBuckets pindah ke Mongo findOneAndUpdate $inc + TTL (lintas instance).
//  - pembayaran MANUAL via WhatsApp: order pending -> admin ACC di /admin
//    (updateOne kondisional pending->approved, race-safe, aktivasi bisa diulang).
//  - panggilan bot lewat lib/bot-client.js: timeout 8s, retry GET sekali,
//    signature HMAC (kunci tidak pernah dikirim), link didekripsi di sini.
//  - scheduler TIDAK ada di web; penjadwal masa aktif tetap di bot.
//    Sinkronisasi berkala (kalau perlu) lewat /api/cron/sync yang dipanggil
//    Vercel Cron dengan secret.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Buffer } from 'node:buffer';

import express from 'express';

import {
    getDb, ensureIndexes, getUserById, getUsersByIds, ensureUserAccountId, upsertUser,
    setUserWaNumber, clearUserWaNumber,
    putWaVerification, getWaVerification, incWaVerificationAttempts, deleteWaVerification,
    getBot, insertBot, updateBot, deleteBot, listBotsAdmin, setBotPlan, setBotPlanExpiry,
    insertOrder, getOrder, findPendingOrder, countPendingOrders, listOrders, orderCounts,
    approveOrder, rejectOrder, markOrderActivated, claimOrderActivation, releaseOrderActivation,
    putOauthState, takeOauthState, rateLimitHit, bumpUserSessionVersion,
    getPricingDoc, savePricingDoc,
    getCatalogDoc, saveCatalogDoc, isValidCatalogPayload,
    newId
} from './lib/store.js';
import { DEFAULT_PRICING, PLAN_KEYS, PLAN_NAME, effectivePrice } from './lib/pricing.js';
import { serializeBot, toPrefixArray } from './lib/serializers.js';
import { createBotClient } from './lib/bot-client.js';
import { safeEqual, makeOrderCode, buildOrderMessage, buildWaLink, rupiah } from './lib/payment.js';
import { adminConfig, checkAdminLogin, credentialFingerprint } from './lib/admin-auth.js';

const env = k => process.env[k]?.trim();
const digits = v => String(v || '').replace(/\D/g, '');
const normPhone = v => {
    let d = digits(v);
    if (d.startsWith('00')) d = d.slice(2);
    if (d.startsWith('0')) d = `62${d.slice(1)}`;
    if (d.startsWith('620')) d = `62${d.slice(3)}`;
    return d;
};

const BASE_URL = env('WEB_BASE_URL') || (env('VERCEL_URL') ? `https://${env('VERCEL_URL')}` : '');
const BOT_INTERNAL_URL = env('BOT_INTERNAL_URL') || 'http://localhost:3100';
const INTERNAL_KEY = env('INTERNAL_KEY');
const SESSION_SECRET = env('SESSION_SECRET');
const GOOGLE_CLIENT_ID = env('GOOGLE_CLIENT_ID');
const GOOGLE_CLIENT_SECRET = env('GOOGLE_CLIENT_SECRET');
// Daftar ID akun (NH-XXXXXXXX) yang diberi akses Maintenance di dashboard biasa
const ADMIN_ACCOUNT_IDS = new Set(
    String(env('ADMIN_ACCOUNT_IDS') || '')
        .split(/[\s,;]+/)
        .map(s => s.trim().toUpperCase())
        .filter(Boolean)
);
// Pembayaran manual via WhatsApp (tanpa payment gateway)
const ADMIN_WA_NUMBER = (env('ADMIN_WA_NUMBER') || '').replace(/\D/g, '');
const PAYMENT_INFO = env('PAYMENT_INFO') || ''; // opsional: "DANA 0812xxxx a.n. Nama"
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";
const CRON_SECRET = env('CRON_SECRET');

// Jangan throw saat import (di Vercel itu jadi FUNCTION_INVOCATION_FAILED tanpa petunjuk).
// Env wajib yang kosong dijawab 500 yang menyebut NAMA variabelnya.
const MISSING_ENV = ['SESSION_SECRET', 'INTERNAL_KEY', 'MONGODB_URI'].filter(k => !env(k));
if (MISSING_ENV.length) console.error('[config] env wajib belum diisi:', MISSING_ENV.join(', '));
// bot client tunggal per instance
const bot = createBotClient({ baseUrl: BOT_INTERNAL_URL, internalKey: INTERNAL_KEY });

// pastikan index Mongo siap (sekali per cold start; murah kalau sudah ada)
let indexesReady = null;
const readyIndexes = () => (indexesReady ??= getDb().then(ensureIndexes).catch(err => {
    console.error('[mongo] index gagal:', err?.message || err);
    indexesReady = null; // coba lagi di invokasi berikutnya
}));

// ── Sesi cookie (HMAC-signed, tanpa state di server) ─────
// Cookie Secure: di Vercel selalu HTTPS. Untuk dev lokal (http) biarkan Secure
// kecuali env WEB_DEV_INSECURE_COOKIE=1. Prefix __Host- hanya dipakai saat Secure
// (browser menolak __Host- tanpa Secure) — nama dev tetap neyhra_session.
const cookieSecure = env('WEB_DEV_INSECURE_COOKIE') ? '' : ' Secure;';
const COOKIE_NAME = cookieSecure ? '__Host-neyhra_session' : 'neyhra_session';
const CSRF_COOKIE = 'neyhra_csrf';
const OAUTH_STATE_COOKIE = 'neyhra_oauth_state';
// S-08: 7 hari -> 2 hari + perpanjangan diam-diam (lihat middleware sesi).
const SESSION_TTL_MS = 2 * 864e5;
const OAUTH_STATE_TTL_MS = 10 * 60_000;

const sign = payload => crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');

const packSigned = data => {
    const payload = Buffer.from(JSON.stringify(data)).toString('base64url');
    return `${payload}.${sign(payload)}`;
};
const unpackSigned = cookie => {
    if (!cookie) return null;
    const [payload, sig] = cookie.split('.');
    if (!payload || !sig) return null;
    if (!safeEqual(sign(payload), sig)) return null;
    try { return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); }
    catch { return null; }
};

// S-08: sv = versi sesi. Menaikkan users.session_version (logout-all / pencabutan)
// langsung menggugurkan SEMUA cookie lama user itu di semua perangkat.
const createSession = (userId, sv = 0) => packSigned({ uid: userId, sv: Number(sv) || 0, exp: Date.now() + SESSION_TTL_MS });
const verifySession = cookie => {
    const d = unpackSigned(cookie);
    return d?.uid && d.exp > Date.now() ? d : null;
};

const parseCookies = req => {
    const out = {};
    for (const part of String(req.headers.cookie || '').split(';')) {
        const i = part.indexOf('=');
        if (i <= 0) continue;
        const raw = part.slice(i + 1).trim();
        try { out[part.slice(0, i).trim()] = decodeURIComponent(raw); }
        catch { /* cookie rusak: abaikan, jangan 500 */ }
    }
    return out;
};

const cookie = (name, value, maxAgeMs, extra = '') =>
    `${name}=${encodeURIComponent(value)}; Path=/;${cookieSecure} SameSite=Lax; Max-Age=${Math.floor(maxAgeMs / 1000)}${extra}`;

// ── App ─────────────────────────────────────────────────
const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
});
app.use((req, res, next) => {
    if (!MISSING_ENV.length) return next();
    res.status(500).type('text/plain').send(`Konfigurasi server belum lengkap. Isi environment variable di Vercel lalu redeploy: ${MISSING_ENV.join(', ')}`);
});
app.set('trust proxy', 1); // S-12: tepat satu hop (Vercel). true memercayai X-Forwarded-For dari siapa pun.

app.use('/api/bots/:id/store/qris', express.json({ limit: '3mb' }));
app.use('/api/bots/:id/menu-image', express.json({ limit: '3mb' }));
app.use('/api/internal/catalog/sync', express.json({
    limit: '2mb',
    verify: (req, _res, buf) => { req.rawBody = buf.toString('utf8'); }
}));
app.use('/api/internal/bots/plan-sync', express.json({
    limit: '64kb',
    verify: (req, _res, buf) => { req.rawBody = buf.toString('utf8'); }
}));
app.use(express.json({ limit: '64kb' }));

// CSRF double-submit untuk POST/PUT/DELETE /api/* (kecuali cron & internal HMAC bot-to-web)
app.use((req, res, next) => {
    if (['POST', 'PUT', 'DELETE'].includes(req.method)
        && req.path.startsWith('/api/')
        && !req.path.startsWith('/api/cron/')
        && !req.path.startsWith('/api/internal/')
        && req.path !== '/api/admin/login') {
        const cookies = parseCookies(req);
        const cookieToken = cookies[CSRF_COOKIE];
        const headerToken = req.headers['x-csrf-token'];
        if (!cookieToken || typeof headerToken !== 'string' || headerToken.length < 16 || !safeEqual(cookieToken, headerToken)) {
            return res.status(403).json({ error: 'CSRF token tidak valid, muat ulang halaman' });
        }
    }
    next();
});

// user di req (per request; sesi tidak bergantung instance)
app.use(async (req, res, next) => {
    try {
        const sess = verifySession(parseCookies(req)[COOKIE_NAME]);
        if (sess) {
            const u = await getUserById(sess.uid);
            // S-08: versi sesi berbeda (dicabut lewat logout-all) -> cookie dianggap mati
            if (u && Number(u.session_version ?? 0) === Number(sess.sv ?? 0)) {
                const accountId = u.account_id || await ensureUserAccountId(u);
                // S-08: perpanjangan diam-diam — sesi aktif tersisa < setengah TTL
                // diperbarui saat dipakai, jadi user aktif tidak pernah di-logout paksa.
                if (sess.exp - Date.now() < SESSION_TTL_MS / 2) {
                    res.setHeader('Set-Cookie', cookie(COOKIE_NAME, createSession(u.id, u.session_version ?? 0), SESSION_TTL_MS, ' HttpOnly;'));
                }
                const isAdmin = !!(accountId && ADMIN_ACCOUNT_IDS.has(String(accountId).toUpperCase()));
                req.user = {
                    id: u.id,
                    accountId,
                    email: u.email,
                    name: u.name,
                    picture: u.picture,
                    tier: u.tier,
                    tierUntil: u.tier_until,
                    waNumber: u.wa_number || null,
                    waVerifiedAt: u.wa_verified_at || null,
                    isAdmin
                };
            }
        }
        next();
    } catch (err) {
        console.error('[session] mongo error:', err?.message || err);
        next(); // biarkan 401/502 di route, bukan crash middleware
    }
});

// rate limit lintas instance lewat Mongo (ganti Map memori).
// S-03: opsi failClosed untuk endpoint sensitif — kalau Mongo mati, proteksi
// TIDAK ikut mati: dicoba dulu limiter in-memory per instance; kalau itu pun
// penuh, request ditolak. Endpoint biasa tetap fail-open (perilaku lama).
const memBuckets = new Map(); // S-03: fallback per-instance saat Atlas bermasalah
const memoryLimitHit = (key, limit, windowMs) => {
    const now = Date.now();
    for (const [k, e] of memBuckets) if (now - e.start > windowMs) memBuckets.delete(k);
    let e = memBuckets.get(key);
    if (!e || now - e.start > windowMs) { e = { start: now, count: 0 }; }
    e.count += 1;
    memBuckets.set(key, e);
    return e.count <= limit;
};

const rateLimit = (name, limit, windowMs, { failClosed = false } = {}) => async (req, res, next) => {
    const key = `${name}:${req.ip}`;
    try {
        await readyIndexes();
        const ok = await rateLimitHit(key, { limit, windowMs });
        if (!ok) return res.status(429).json({ error: 'terlalu banyak permintaan, coba lagi nanti' });
        next();
    } catch (err) {
        console.error('[ratelimit] mongo error:', err?.message || err);
        if (!failClosed) return next(); // fail-open: jangan blokir pengguna biasa
        if (memoryLimitHit(key, limit, windowMs)) return next(); // cadangan in-memory
        return res.status(429).json({ error: 'terlalu banyak permintaan, coba lagi nanti' });
    }
};

// ── OAuth Google (PKCE): state di cookie bertanda tangan ──
// Serverless: callback bisa dilayani instance lain -> state TIDAK boleh di
// memori. Cookie HttpOnly umur 10 menit, berisi {state, verifier} bertanda
// tangan HMAC; sekali pakai (cek + hapus di callback).
app.get('/auth/google', async (req, res) => {
    if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
        return res.redirect('/login?error=server_error');
    }
    const state = crypto.randomBytes(16).toString('hex');
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');

    // cadangan di Mongo kalau cookie tidak sampai. WAJIB di-await: function
    // serverless bisa dibekukan begitu response terkirim.
    await putOauthState(state, verifier).catch(err => console.error('[oauth] simpan state gagal:', err?.message || err));

    res.setHeader('Set-Cookie', cookie(OAUTH_STATE_COOKIE, packSigned({ state, verifier, iat: Date.now() }), OAUTH_STATE_TTL_MS, ' HttpOnly;'));
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.searchParams.set('client_id', GOOGLE_CLIENT_ID);
    url.searchParams.set('redirect_uri', `${BASE_URL}/auth/google/callback`);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'openid email profile');
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('prompt', 'select_account');
    res.redirect(url.toString());
});

app.get('/auth/google/callback', async (req, res) => {
    const { code, error, state } = req.query;
    if (error === 'access_denied') return res.redirect('/login?error=access_denied');
    if (!code || !state) return res.redirect('/login?error=server_error');

    // state sekali pakai: selalu dikonsumsi di Mongo; cookie dipakai kalau cocok
    const stored = await takeOauthState(String(state)).catch(() => null);
    const stateCookie = unpackSigned(parseCookies(req)[OAUTH_STATE_COOKIE]);
    const cookieOk = stateCookie
        && safeEqual(String(stateCookie.state), String(state))
        && Date.now() - (stateCookie.iat || 0) < OAUTH_STATE_TTL_MS + 60_000;
    const verifier = cookieOk ? stateCookie.verifier : stored?.verifier;
    if (!verifier) return res.redirect('/login?error=invalid_state');

    try {
        const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                code: String(code),
                client_id: GOOGLE_CLIENT_ID,
                client_secret: GOOGLE_CLIENT_SECRET,
                redirect_uri: `${BASE_URL}/auth/google/callback`,
                grant_type: 'authorization_code',
                code_verifier: verifier
            })
        });
        if (!tokenRes.ok) throw new Error('token exchange gagal');
        const tokens = await tokenRes.json();

        // id_token diterima langsung dari server token Google via HTTPS + PKCE
        const claims = JSON.parse(Buffer.from(String(tokens.id_token).split('.')[1], 'base64url').toString('utf8'));
        if (claims.email_verified !== true) {
            return res.redirect('/login?error=email_unverified');
        }

        await upsertUser({ id: claims.sub, email: claims.email, name: claims.name || claims.email, picture: claims.picture || null });
        const me = await getUserById(claims.sub);

        const csrf = crypto.randomBytes(24).toString('hex');
        res.setHeader('Set-Cookie', [
            cookie(COOKIE_NAME, createSession(claims.sub, me?.session_version ?? 0), SESSION_TTL_MS, ' HttpOnly;'),
            cookie(CSRF_COOKIE, csrf, SESSION_TTL_MS),
            `${OAUTH_STATE_COOKIE}=; Path=/;${cookieSecure} SameSite=Lax; Max-Age=0` // state sekali pakai
        ]);
        res.redirect('/dashboard');
    } catch (err) {
        console.error('[oauth] gagal:', err?.message || err);
        res.redirect('/login?error=server_error');
    }
});

// ── API: me / tautan WhatsApp / logout ──────────────────
app.get('/api/me', (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'belum login' });
    const cookies = parseCookies(req);
    if (!cookies[CSRF_COOKIE] || req.query.refresh_csrf === '1') {
        const csrf = crypto.randomBytes(24).toString('hex');
        res.setHeader('Set-Cookie', cookie(CSRF_COOKIE, csrf, SESSION_TTL_MS));
    }
    res.json({
        account_id: req.user.accountId,
        name: req.user.name,
        email: req.user.email,
        picture: req.user.picture,
        tier: req.user.tier,
        tier_until: req.user.tierUntil,
        wa_number: req.user.waNumber,
        wa_verified_at: req.user.waVerifiedAt,
        is_admin: !!req.user.isAdmin
    });
});

const WA_OTP_TTL_MS = 5 * 60_000;
const WA_OTP_COOLDOWN_MS = 60_000;
const WA_OTP_MAX_ATTEMPTS = 5;
const hashWaOtp = (userId, phone, code) =>
    crypto.createHmac('sha256', SESSION_SECRET).update(`wa-otp:${userId}:${phone}:${code}`).digest('hex');

app.post('/api/me/wa/request', rateLimit('wa-otp', 6, 3600_000, { failClosed: true }), async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'belum login' });
    const phone = normPhone(req.body?.phone);
    if (phone.length < 8 || phone.length > 15 || phone.startsWith('0')) {
        return res.status(400).json({ error: 'Nomor WhatsApp tidak valid (contoh: 6281234567890).' });
    }
    try {
        await readyIndexes();
        const prev = await getWaVerification(req.user.id);
        if (prev?.sent_at) {
            const elapsed = Date.now() - new Date(prev.sent_at).getTime();
            if (elapsed < WA_OTP_COOLDOWN_MS) {
                const wait = Math.ceil((WA_OTP_COOLDOWN_MS - elapsed) / 1000);
                return res.status(429).json({ error: `Tunggu ${wait} detik sebelum mengirim ulang kode OTP.` });
            }
        }
        const code = String(crypto.randomInt(100000, 1000000));
        const msg = [
            '🔐 *Kode Verifikasi NeyhraBot*',
            '',
            `Kode OTP kamu: *${code}*`,
            `ID Akun: ${req.user.accountId}`,
            '',
            'Berlaku selama 5 menit. Jangan bagikan kode ini kepada siapa pun.'
        ].join('\n');
        await bot.sendOtp(phone, msg);
        await putWaVerification({
            userId: req.user.id,
            phone,
            codeHash: hashWaOtp(req.user.id, phone, code),
            expiresAt: new Date(Date.now() + WA_OTP_TTL_MS)
        });
        res.json({ ok: true, phone, expires_in: Math.floor(WA_OTP_TTL_MS / 1000), cooldown: Math.floor(WA_OTP_COOLDOWN_MS / 1000) });
    } catch (err) {
        res.status(err.statusCode || 502).json({ error: err.message || 'Gagal mengirim kode OTP ke WhatsApp.' });
    }
});

app.post('/api/me/wa/verify', rateLimit('wa-otp-verify', 20, 3600_000, { failClosed: true }), async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'belum login' });
    const code = digits(req.body?.code);
    if (code.length !== 6) return res.status(400).json({ error: 'Masukkan 6 digit kode OTP.' });
    try {
        const pending = await getWaVerification(req.user.id);
        if (!pending || !pending.expiresAt || new Date(pending.expiresAt).getTime() <= Date.now()) {
            return res.status(400).json({ error: 'Kode OTP sudah kedaluwarsa atau belum diminta. Kirim kode baru.' });
        }
        if ((pending.attempts || 0) >= WA_OTP_MAX_ATTEMPTS) {
            await deleteWaVerification(req.user.id);
            return res.status(429).json({ error: 'Terlalu banyak percobaan salah. Minta kode OTP baru.' });
        }
        const expected = hashWaOtp(req.user.id, pending.phone, code);
        if (!safeEqual(expected, String(pending.code_hash || ''))) {
            const tries = await incWaVerificationAttempts(req.user.id);
            const left = Math.max(0, WA_OTP_MAX_ATTEMPTS - tries);
            if (left === 0) await deleteWaVerification(req.user.id);
            return res.status(400).json({ error: left ? `Kode OTP salah. Sisa ${left} percobaan.` : 'Kode OTP salah. Minta kode baru.' });
        }
        const saved = await setUserWaNumber(req.user.id, pending.phone);
        await deleteWaVerification(req.user.id);
        res.json({ ok: true, ...saved });
    } catch (err) {
        res.status(500).json({ error: err.message || 'Gagal memverifikasi kode OTP.' });
    }
});

app.delete('/api/me/wa', async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'belum login' });
    try {
        await clearUserWaNumber(req.user.id);
        await deleteWaVerification(req.user.id);
        res.json({ ok: true });
    } catch (err) {
        res.status(500).json({ error: err.message || 'Gagal memutus tautan WhatsApp.' });
    }
});

// ── API: harga & promo (PUBLIK — dipakai landing + dashboard) ──
// Bentuk per plan: { amount: harga efektif, base: harga normal (untuk dicoret),
// days?, months?, promo: {price,label,until} | null }. promo hanya disertakan
// kalau AKTIF (kedaluwarsa otomatis disembunyikan). Mongo bermasalah -> default,
// supaya halaman depan tetap tampil.
const publicPricing = plans => {
    const out = {};
    for (const key of PLAN_KEYS) out[key] = effectivePrice(plans[key]);
    return out;
};
app.get('/api/pricing', async (req, res) => {
    try {
        const { plans, updated_at } = await getPricingDoc();
        res.json({ plans: publicPricing(plans), updated_at });
    } catch (err) {
        console.error('[pricing] baca gagal:', err?.message || err);
        res.json({ plans: publicPricing(DEFAULT_PRICING), updated_at: null });
    }
});

// S-08: cabut SEMUA sesi user (semua perangkat) — menaikkan session_version;
// cookie lama di perangkat mana pun langsung gugur.
app.post('/api/me/logout-all', async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'belum login' });
    try {
        await bumpUserSessionVersion(req.user.id);
        res.setHeader('Set-Cookie', [
            `${COOKIE_NAME}=; Path=/;${cookieSecure} SameSite=Lax; Max-Age=0`,
            `${CSRF_COOKIE}=; Path=/; SameSite=Lax; Max-Age=0`
        ]);
        res.json({ ok: true });
    } catch (err) {
        console.error('[logout-all] gagal:', err?.message || err);
        res.status(500).json({ error: 'gagal mencabut sesi, coba lagi' });
    }
});

app.post('/api/logout', (req, res) => {
    res.setHeader('Set-Cookie', [
        `${COOKIE_NAME}=; Path=/;${cookieSecure} SameSite=Lax; Max-Age=0`,
        `${CSRF_COOKIE}=; Path=/; SameSite=Lax; Max-Age=0`
    ]);
    res.status(204).end();
});

// ── R-07: pesan bot service yang ramah pengguna ──
// Detail teknis hanya ke log; pengguna hanya melihat pesan generik. 4xx tetap
// meneruskan pesannya (pesan validasi input, berguna untuk pengguna).
const botErrMsg = err => {
    const s = Number(err?.statusCode) || 0;
    if (s >= 500 || s === 0) return 'Lagi maintenance, coba lagi sebentar lagi ya.';
    return String(err?.message || 'Lagi maintenance, coba lagi sebentar lagi ya.');
};
const logBotErr = (tag, err) => console.error(`[${tag}]`, err?.statusCode || '', err?.message || err);

// ── API: bots ───────────────────────────────────────────
app.get('/api/bots', async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'belum login' });
    const wantAll = req.user.isAdmin && req.query.scope === 'all';
    try {
        if (!wantAll) {
            // Panel tidak terjangkau bukan berarti daftar kosong: merge tetap jalan
            // dari Mongo (bot yatim terlihat + bisa dipulihkan saat panel kembali).
            const { bots } = await bot.listBots(req.user.id).catch(() => ({ bots: [] }));
            // Merge orphans: bot terdaftar di Mongo (web) tapi hilang di panel
            // (data panel terhapus). Ditandai panel_missing=true supaya UI
            // menawarkan tombol "Pulihkan" (POST /api/bots/:id/recreate).
            // T-03: query by owner di Mongo (index owner_user_id), bukan scan 500 dokumen.
            const mongoMine = await listBotsAdmin({ ownerUserId: req.user.id, limit: 500 });
            const seen = new Set((bots || []).map(b => b.id));
            const orphans = (mongoMine || [])
                .filter(b => b.owner_user_id === req.user.id && !seen.has(b.id))
                .map(b => serializeBot({
                    id: b.id, owner_user_id: b.owner_user_id, name: b.name,
                    mode: b.mode, number: b.number ?? null,
                    prefixes: b.prefixes, owner: b.owner_number ?? null,
                    plan: b.plan || 'free', status: 'disconnected',
                    panel_missing: true, is_mine: true,
                    allow_self: b.allow_self, paused: b.paused,
                    created_at: b.created_at ?? null
                }));
            return res.json({
                scope: 'mine',
                bots: [...(bots || []).map(b => serializeBot({ ...b, is_mine: true })), ...orphans]
            });
        }
        const [{ bots: liveBots }, mongoBots] = await Promise.all([
            bot.listBots(),
            listBotsAdmin({ limit: 500 })
        ]);
        // R-04: pagination hasil akhir (limit/offset); enrichment owner_info hanya
        // untuk baris halaman ini, bukan seluruh koleksi.
        const offset = Math.max(0, Math.floor(Number(req.query.offset) || 0));
        const pageLimit = Math.max(1, Math.min(200, Math.floor(Number(req.query.limit) || 200)));
        const localById = new Map((mongoBots || []).map(x => [x.id, x]));
        const liveIds = new Set((liveBots || []).map(b => b.id));

        // Orphan admin view: bot ada di Mongo tapi 404 di panel (data panel
        // terhapus) -> ditandai panel_missing supaya UI menawarkan Pulihkan.
        const orphanAdmin = (mongoBots || [])
            .filter(b => !liveIds.has(b.id))
            .map(b => serializeBot({
                id: b.id, owner_user_id: b.owner_user_id, name: b.name,
                mode: b.mode, number: b.number ?? null,
                prefixes: b.prefixes, owner: b.owner_number ?? null,
                plan: b.plan || 'free', status: 'disconnected',
                panel_missing: true, is_mine: b.owner_user_id === req.user.id,
                allow_self: b.allow_self, paused: b.paused,
                created_at: b.created_at ?? null
            }));

        // gabungan live + yatim; _uid sementara untuk kepemilikan & pencarian
        const merged = [
            ...(liveBots || []).map(b => serializeBot({
                ...b,
                _uid: b.owner_user_id || localById.get(b.id)?.owner_user_id || null
            })),
            ...orphanAdmin.map(b => ({ ...b, _uid: b.owner_user_id || null }))
        ];

        const needle = String(req.query.q || '').trim().toLowerCase();
        const botMatch = b => [b.name, b.number, b.id, b.owner, b.owner_number]
            .filter(Boolean).join(' ').toLowerCase().includes(needle);
        let pool = merged;
        let ownerById = new Map();
        if (needle) {
            // pencarian juga menyasar data pemilik (akun/nama/email/nomor WA) —
            // semantik OR seperti semula: cocok di field bot ATAU field pemilik
            const uids = [...new Set(merged.map(b => b._uid).filter(Boolean))];
            ownerById = new Map((await getUsersByIds(uids)).map(u => [u.id, u]));
            const ownerMatch = b => {
                const ow = b._uid ? ownerById.get(b._uid) : null;
                if (!ow) return false;
                return [ow.account_id, ow.name, ow.email, ow.wa_number]
                    .filter(Boolean).join(' ').toLowerCase().includes(needle);
            };
            pool = merged.filter(b => botMatch(b) || ownerMatch(b));
        }

        // R-04: potong halaman dulu; tanpa pencarian, owner_info cukup diambil
        // untuk baris halaman ini saja.
        const page = pool.slice(offset, offset + pageLimit);
        if (!needle) {
            const uids = [...new Set(page.map(b => b._uid).filter(Boolean))];
            ownerById = new Map((await getUsersByIds(uids)).map(u => [u.id, u]));
        }
        const enriched = page.map(b => {
            const ow = b._uid ? ownerById.get(b._uid) : null;
            const { _uid, ...rest } = b;
            return serializeBot({
                ...rest,
                is_mine: b._uid === req.user.id,
                ...(ow ? {
                    owner_info: {
                        account_id: ow.account_id || null,
                        name: ow.name || null,
                        email: ow.email || null,
                        wa_number: ow.wa_number || null
                    }
                } : {})
            });
        });
        return res.json({ scope: 'all', bots: enriched, total: pool.length, limit: pageLimit, offset });
    } catch (err) {
        logBotErr('bots', err);
        res.status(err.statusCode || 502).json({ error: botErrMsg(err) });
    }
});

const DEFAULT_PAIRING_CODE = 'NEYHRAXD';
const PAIRING_CODE_RE = /^[A-HJ-NP-TV-Z]{8}$/;
const parseOwners = raw => {
    const arr = Array.isArray(raw) ? raw : String(raw || '').split(/[,.\s]+/);
    const out = [];
    for (const item of arr) {
        const d = digits(item);
        if (d.length >= 8 && d.length <= 15 && !out.includes(d)) out.push(d);
    }
    return out.slice(0, 10);
};

app.post('/api/bots', rateLimit('create-bot', 10, 3600_000), async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'belum login' });
    const body = req.body || {};
    const name = String(body.name || '').trim();
    if (!name || name.length > 60) return res.status(400).json({ error: 'nama bot 1-60 karakter' });
    const mode = body.mode === 'store' ? 'store' : 'classic';
    const prefixes = Array.isArray(body.prefixes) ? body.prefixes.map(String).filter(Boolean) : [];
    if (prefixes.length > 5 || prefixes.some(p => p.length > 5)) return res.status(400).json({ error: 'prefix tidak valid' });
    const method = body.method === 'qr' ? 'qr' : 'pairing';
    const number = digits(body.number);
    const owners = parseOwners(body.owners?.length ? body.owners : body.owner);
    if (method === 'pairing' && (number.length < 8 || number.length > 15)) {
        return res.status(400).json({ error: 'nomor tidak valid' });
    }
    if ((body.owner || body.owners?.length) && !owners.length) {
        return res.status(400).json({ error: 'nomor owner tidak valid' });
    }
    const rawCode = String(body.pairing_code || '').trim().toUpperCase();
    const pairingCode = rawCode || DEFAULT_PAIRING_CODE;
    if (method === 'pairing' && !PAIRING_CODE_RE.test(pairingCode)) {
        return res.status(400).json({ error: 'Kode pairing harus 8 huruf A-Z tanpa I, O, U, atau 0.' });
    }
    try {
        const out = await bot.createBot({
            owner_user_id: req.user.id,
            name,
            mode,
            number: number || null,
            prefixes,
            owner_number: owners.length ? owners.join(',') : null,
            owners,
            method,
            pairing_code: method === 'pairing' ? pairingCode : null
        });
        // simpan kepemilikan di Mongo (source of truth ownership; tanpa status)
        const b = out.bot;
        try {
            await insertBot({
                id: b.id, ownerUserId: req.user.id, name, mode,
                number: b.number || number || null,
                prefixes,
                ownerNumber: owners.length ? owners.join(',') : null, plan: 'free'
            });
        } catch (dbErr) {
            // jangan tinggalkan sesi yatim di bot service tanpa pemilik
            console.error('[bots] simpan kepemilikan gagal:', dbErr?.message || dbErr);
            await bot.deleteBot(b.id).catch(() => {});
            return res.status(500).json({ error: 'gagal menyimpan bot, coba lagi' });
        }
        res.json(out);
    } catch (err) {
        res.status(err.statusCode || 502).json({ error: err.message });
    }
});

// ownership dicek dari Mongo; admin (ADMIN_ACCOUNT_IDS) diizinkan akses semua bot untuk maintenance
async function requireOwnBot(req, res) {
    const local = await getBot(req.params.id);
    if (local && local.owner_user_id === req.user.id) {
        req.botLocal = local;
        req.isMaintenance = false;
        return local;
    }
    if (req.user.isAdmin) {
        req.botLocal = local || { id: req.params.id, owner_user_id: null };
        req.isMaintenance = true;
        return req.botLocal;
    }
    res.status(404).json({ error: 'bot tidak ditemukan' });
    return null;
}

app.get('/api/bots/:id', async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'belum login' });
    const local = await requireOwnBot(req, res);
    if (!local) return;
    try {
        const data = await bot.getBot(req.params.id);
        const ownerUid = data?.owner_user_id || local?.owner_user_id || null;
        let ownerInfo = null;
        if (req.user.isAdmin && ownerUid && ownerUid !== req.user.id) {
            const ow = await getUserById(ownerUid);
            if (ow) {
                ownerInfo = {
                    account_id: ow.account_id || null,
                    name: ow.name || null,
                    email: ow.email || null,
                    wa_number: ow.wa_number || null
                };
            }
        }
        res.json(serializeBot({
            ...data,
            is_mine: ownerUid === req.user.id,
            ...(ownerInfo ? { owner_info: ownerInfo } : {})
        }));
    } catch (err) {
        if (err.statusCode === 404) return res.status(404).json({ error: 'bot tidak ditemukan' });
        logBotErr('bot-get', err);
        res.status(err.statusCode || 502).json({ error: botErrMsg(err) });
    }
});

app.put('/api/bots/:id', async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'belum login' });
    if (!(await requireOwnBot(req, res))) return;
    const body = req.body || {};
    const patch = {};
    const mongoPatch = {};
    if (body.name !== undefined) {
        const name = String(body.name || '').trim();
        if (name.length < 3 || name.length > 60) return res.status(400).json({ error: 'nama bot 3-60 karakter' });
        patch.name = name;
        mongoPatch.name = name;
    }
    if (body.prefixes !== undefined) {
        const prefixes = Array.isArray(body.prefixes) ? body.prefixes.map(String).filter(Boolean) : [];
        if (prefixes.length > 5 || prefixes.some(p => p.length > 5)) {
            return res.status(400).json({ error: 'prefix maksimal 5 (tiap prefix 1-5 karakter)' });
        }
        patch.prefixes = prefixes;
        mongoPatch.prefixes = prefixes; // Fase 2: simpan array, bukan string JSON
    }
    if (body.owners !== undefined || body.owner !== undefined) {
        const owners = parseOwners(body.owners !== undefined ? body.owners : body.owner);
        if (!owners.length) return res.status(400).json({ error: 'minimal 1 nomor owner yang valid' });
        patch.owners = owners;
        mongoPatch.ownerNumber = owners.join(',');
    }
    if (body.mode !== undefined) {
        const nextMode = String(body.mode).trim().toLowerCase();
        if (nextMode !== 'classic' && nextMode !== 'store') {
            return res.status(400).json({ error: 'mode bot harus classic atau store' });
        }
        patch.mode = nextMode;
        mongoPatch.mode = nextMode;
    }
    if (body.allow_self !== undefined) {
        patch.allow_self = !!body.allow_self;
        mongoPatch.allow_self = !!body.allow_self;
    }
    if (body.paused !== undefined) {
        patch.paused = !!body.paused;
        mongoPatch.paused = !!body.paused;
    }
    // S-01: dulu panel lebih dulu lalu mirror tanpa kompensasi — Mongo sesaat
    // gagal bikin panel dan web beda diam-diam. Kini: Mongo (source of truth)
    // dulu; bila panel gagal, Mongo dikembalikan ke nilai lama (kompensasi).
    const before = await getBot(req.params.id);
    try {
        await updateBot(req.params.id, mongoPatch);
    } catch (err) {
        console.error('[bots] simpan mirror gagal:', err?.message || err);
        return res.status(503).json({ error: 'gagal menyimpan, coba lagi' });
    }
    try {
        const updated = await bot.updateBot(req.params.id, patch);
        res.json(updated);
    } catch (err) {
        logBotErr('bot-put', err);
        if (before) {
            const revert = {};
            if (mongoPatch.name !== undefined) revert.name = before.name;
            if (mongoPatch.mode !== undefined) revert.mode = before.mode;
            if (mongoPatch.prefixes !== undefined) revert.prefixes = before.prefixes;
            if (mongoPatch.ownerNumber !== undefined) revert.ownerNumber = before.owner_number;
            if (mongoPatch.number !== undefined) revert.number = before.number;
            if (mongoPatch.allow_self !== undefined) revert.allow_self = before.allow_self === true;
            if (mongoPatch.paused !== undefined) revert.paused = before.paused === true;
            await updateBot(req.params.id, revert).catch(e => console.error('[bots] kompensasi gagal:', e?.message || e));
        }
        res.status(err.statusCode || 502).json({ error: botErrMsg(err) });
    }
});

// Pairing ulang manual untuk bot yang terputus / logged out (tidak pernah dipicu otomatis)
app.post('/api/bots/:id/repair', rateLimit('create-bot', 15, 3600_000), async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'belum login' });
    if (!(await requireOwnBot(req, res))) return;
    const body = req.body || {};
    const method = body.method === 'qr' ? 'qr' : 'pairing';
    const number = body.number ? digits(body.number) : undefined;
    if (number !== undefined && (number.length < 8 || number.length > 15)) {
        return res.status(400).json({ error: 'nomor WhatsApp tidak valid (8-15 digit)' });
    }
    const rawCode = String(body.pairing_code || '').trim().toUpperCase();
    const pairingCode = rawCode || DEFAULT_PAIRING_CODE;
    if (method === 'pairing' && !PAIRING_CODE_RE.test(pairingCode)) {
        return res.status(400).json({ error: 'Kode pairing harus 8 huruf A-Z tanpa I, O, U, atau 0.' });
    }
    try {
        const out = await bot.restartBot(req.params.id, {
            method,
            ...(number ? { number } : {}),
            ...(method === 'pairing' ? { pairing_code: pairingCode } : {})
        });
        if (number) {
            await updateBot(req.params.id, { number }).catch(() => {});
        }
        res.json(out);
    } catch (err) {
        res.status(err.statusCode || 502).json({ error: err.message });
    }
});

// ── API: pulihkan bot di panel yang terhapus (restore from web) ──
// Kasus: data panel (SQLite) dihapus, dokumen bots di Mongo masih utuh (source
// of truth kepemilikan). Kirim dokumen itu ke bot service — bot membuat ulang
// baris dengan ID LAMA sehingga order/riwayat web tetap nyambung. Hanya pemilik
// (atau admin) yang boleh. Setelah recreate, lanjut "Pairing Ulang" untuk sesi WA.
app.post('/api/bots/:id/recreate', rateLimit('create-bot', 15, 3600_000), async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'belum login' });
    if (!(await requireOwnBot(req, res))) return;
    const local = req.botLocal || {};
    const doc = {
        id: req.params.id,
        owner_user_id: local.owner_user_id || req.user.id,
        name: local.name || 'Bot',
        mode: local.mode === 'store' ? 'store' : 'classic',
        number: local.number ?? null,
        prefixes: local.prefixes || ['.'],
        owner_number: local.owner_number ?? null,
        plan: local.plan || 'free',
        allow_self: local.allow_self ?? null,
        paused: local.paused ?? null,
        created_at: local.created_at || new Date().toISOString()
    };
    try {
        const out = await bot.recreateBot(req.params.id, doc);
        // tombol kembali ke web: pastikan dokumen Mongo ada (self-heal kalau
        // pemiliknya yang hilang justru di Mongo, bukan di panel).
        await insertBot({
            id: doc.id, ownerUserId: doc.owner_user_id, name: doc.name, mode: doc.mode,
            number: doc.number, prefixes: doc.prefixes, ownerNumber: doc.owner_number,
            plan: doc.plan,
            allowSelf: doc.allow_self ?? undefined, paused: doc.paused ?? undefined
        }).catch(() => {});
        console.log('[bots] recreate', req.params.id, 'oleh', req.user.id, JSON.stringify(out));
        res.json({ ok: true, ...out });
    } catch (err) {
        res.status(err.statusCode || 502).json({ error: err.message });
    }
});

app.delete('/api/bots/:id', async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'belum login' });
    if (!(await requireOwnBot(req, res))) return;
    try {
        await bot.deleteBot(req.params.id);
    } catch (err) {
        if (err.statusCode !== 404) return res.status(err.statusCode || 502).json({ error: err.message });
    }
    await deleteBot(req.params.id);
    res.status(204).end();
});

// ── API: grup, plugin, leaderboard (meneruskan) ─────────
const forward = fn => async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'belum login' });
    if (!(await requireOwnBot(req, res))) return;
    try {
        res.json(await fn(req));
    } catch (err) {
        logBotErr('forward', err);
        res.status(err.statusCode || 502).json({ error: botErrMsg(err) });
    }
};

const attachGroupPfp = (botId, data) => {
    if (!data || !Array.isArray(data.groups)) return data;
    return {
        ...data,
        groups: data.groups.map(g => ({
            ...g,
            pfp: g.pfp_updated_at
                ? `/api/bots/${encodeURIComponent(botId)}/groups/${encodeURIComponent(g.id)}/pfp?v=${encodeURIComponent(g.pfp_updated_at)}`
                : (g.pfp || null)
        }))
    };
};

app.get('/api/bots/:id/groups', forward(async req => attachGroupPfp(req.params.id, await bot.groups(req.params.id))));
app.post('/api/bots/:id/groups/refresh', forward(async req => attachGroupPfp(req.params.id, await bot.refreshGroups(req.params.id))));
app.get('/api/bots/:id/groups/:gid/pfp', async (req, res) => {
    if (!req.user) return res.status(401).end();
    if (!(await requireOwnBot(req, res))) return;
    try {
        const img = await bot.groupPfp(req.params.id, req.params.gid);
        if (!img?.buffer?.length) return res.status(404).end();
        res.setHeader('Content-Type', img.contentType || 'image/jpeg');
        res.setHeader('Cache-Control', 'private, max-age=3600');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.send(img.buffer);
    } catch (err) {
        res.status(err.statusCode || 502).end();
    }
});
app.put('/api/bots/:id/groups', forward(req => bot.setAllGroups(req.params.id, { enabled: !!req.body?.enabled })));
app.put('/api/bots/:id/groups/:gid/plugins', forward(req => bot.setGroupPluginsBulk(req.params.id, req.params.gid, {
    enabled: !!req.body?.enabled,
    keys: Array.isArray(req.body?.keys) ? req.body.keys.map(String).slice(0, 100) : [],
    kind: ['plugins', 'commands'].includes(req.body?.kind) ? req.body.kind : undefined
})));
app.put('/api/bots/:id/groups/:gid', forward(req => bot.setGroup(req.params.id, req.params.gid, { enabled: !!req.body?.enabled })));
app.get('/api/bots/:id/groups/:gid/plugins', forward(req => bot.groupPlugins(req.params.id, req.params.gid)));
app.put('/api/bots/:id/groups/:gid/plugins/:key', forward(req => bot.setGroupPlugin(req.params.id, req.params.gid, req.params.key, req.body)));
// Beli VIP/VVIP untuk satu grup dari dashboard (bayar manual via WA admin)
app.post('/api/bots/:id/groups/:gid/vip-order', rateLimit('vip-order', 20, 3600_000), async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'belum login' });
    if (!(await requireOwnBot(req, res))) return;
    if (!ADMIN_WA_NUMBER) return res.status(503).json({ error: 'pembelian belum tersedia (nomor admin belum diatur)' });
    const tier = req.body?.tier;
    if (!['vip', 'vvip'].includes(tier)) return res.status(400).json({ error: 'paket tidak valid' });
    try {
        const { order: o } = await bot.createGroupOrder(req.params.id, req.params.gid, tier);
        const msg = [
            `Halo Admin NeyhraBot, saya mau beli ${tier.toUpperCase()} Grup.`, '',
            `*Kode Pesanan:* ${o.code}`, `*Grup:* ${o.group_name || '-'}`,
            `*Bot:* ${o.bot_name}${o.bot_number ? ` (${o.bot_number})` : ''}`,
            `*Email Akun:* ${req.user.email}`, `*Nominal:* ${rupiah(o.amount)}`, '',
            'Saya akan kirim bukti pembayaran di chat ini.'
        ].join('\n');
        res.json({ code: o.code, amount: o.amount, tier, group_name: o.group_name, wa_url: buildWaLink(ADMIN_WA_NUMBER, msg), payment_info: PAYMENT_INFO || null });
    } catch (err) {
        res.status(err.statusCode || 502).json({ error: err.message });
    }
});

app.get('/api/bots/:id/commands', forward(req => bot.customCmds(req.params.id)));
app.put('/api/bots/:id/commands', forward(req => bot.setCustomCmd(req.params.id, {
    name: String(req.body?.name || ''), target: String(req.body?.target || ''), replace: !!req.body?.replace
})));
app.delete('/api/bots/:id/commands', forward(req => bot.delCustomCmd(req.params.id, String(req.query.name || ''))));
app.delete('/api/bots/:id/leaderboard', forward(req => bot.resetLeaderboard(req.params.id, req.query.group)));
app.get('/api/bots/:id/leaderboard', forward(req => bot.leaderboard(req.params.id, req.query.group)));

// ── API: Mode Store (katalog, payment, tema, keamanan, QRIS; dukung scope Global / per-grup) ──
app.get('/api/bots/:id/store', forward(req => bot.getStore(req.params.id, req.query.group ? String(req.query.group) : undefined)));
app.put('/api/bots/:id/store/products', forward(req => bot.setStoreProduct(req.params.id, {
    category: String(req.body?.category || ''),
    detail: String(req.body?.detail || ''),
    section: String(req.body?.section || ''),
    ...(req.body?.group ? { group: String(req.body.group) } : {}),
    ...(req.body?.restore === true ? { restore: true } : {})
})));
app.delete('/api/bots/:id/store/products', forward(req => bot.delStoreProduct(
    req.params.id,
    String(req.query.category || ''),
    req.query.group ? String(req.query.group) : undefined,
    req.query.alsoGlobal === '1' || req.query.alsoGlobal === 'true'
)));
app.put('/api/bots/:id/store/payments', forward(req => bot.setStorePayment(req.params.id, {
    name: String(req.body?.name || ''),
    value: String(req.body?.value || ''),
    ...(req.body?.group ? { group: String(req.body.group) } : {}),
    ...(req.body?.restore === true ? { restore: true } : {})
})));
app.delete('/api/bots/:id/store/payments', forward(req => bot.delStorePayment(
    req.params.id,
    String(req.query.name || ''),
    req.query.group ? String(req.query.group) : undefined,
    req.query.alsoGlobal === '1' || req.query.alsoGlobal === 'true'
)));
app.put('/api/bots/:id/store/settings', forward(req => bot.setStoreSettings(req.params.id, req.body || {})));
app.put('/api/bots/:id/store/qris', rateLimit('qris-upload', 15, 15 * 60_000), forward(req => bot.setStoreQris(req.params.id, { data: String(req.body?.data || '') })));
app.get('/api/bots/:id/store/qris', async (req, res) => {
    if (!req.user) return res.status(401).end();
    if (!(await requireOwnBot(req, res))) return;
    try {
        const img = await bot.getStoreQris(req.params.id);
        if (!img?.buffer?.length) return res.status(404).end();
        res.setHeader('Content-Type', img.contentType || 'image/jpeg');
        res.setHeader('Cache-Control', 'private, max-age=3600');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.send(img.buffer);
    } catch (err) {
        res.status(err.statusCode || 502).end();
    }
});

app.put('/api/bots/:id/menu-image', rateLimit('menu-img-upload', 20, 15 * 60_000), forward(req => bot.setMenuImage(req.params.id, { data: String(req.body?.data || '') })));
app.delete('/api/bots/:id/menu-image', forward(req => bot.deleteMenuImage(req.params.id)));
app.get('/api/bots/:id/menu-image', async (req, res) => {
    if (!req.user) return res.status(401).end();
    if (!(await requireOwnBot(req, res))) return;
    try {
        const img = await bot.getMenuImage(req.params.id);
        if (!img?.buffer?.length) return res.status(404).end();
        res.setHeader('Content-Type', img.contentType || 'image/png');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.send(img.buffer);
    } catch (err) {
        res.status(err.statusCode || 502).end();
    }
});

// Console log khusus 1 bot (forward() sudah memverifikasi req.user + requireOwnBot)
app.get('/api/bots/:id/logs', forward(req => bot.getBotLogs(
    req.params.id,
    Math.max(0, Number(req.query.after) || 0),
    Math.max(1, Math.min(250, Number(req.query.limit) || 150))
)));
app.delete('/api/bots/:id/logs', forward(req => bot.clearBotLogs(req.params.id)));

// Statistik publik untuk halaman utama (jumlah bot, grup aktif, slot maks 10; cache 30 detik)
let statsCache = { at: 0, data: null };
app.get('/api/public/stats', async (_req, res) => {
    const now = Date.now();
    if (statsCache.data && now - statsCache.at < 30_000) {
        res.setHeader('Cache-Control', 'public, max-age=30');
        return res.json(statsCache.data);
    }
    try {
        const s = await bot.getStats();
        const data = {
            bots: Number(s?.bots || 0),
            activeBots: Number(s?.activeBots || 0),
            activeGroups: Number(s?.activeGroups || 0),
            totalGroups: Number(s?.totalGroups || 0),
            maxSlots: Number(s?.maxSlots || 10)
        };
        statsCache = { at: now, data };
        res.setHeader('Cache-Control', 'public, max-age=30');
        return res.json(data);
    } catch {
        const fallback = statsCache.data || { bots: 0, activeBots: 0, activeGroups: 0, totalGroups: 0, maxSlots: 10 };
        return res.json(fallback);
    }
});

// ── Katalog Plugin & Command Schema-Driven (Serverless-ready via MongoDB) ──
// Arsitektur 3 lapis untuk Web (Vercel serverless) <-> MongoDB <-> Bot (Pterodactyl):
//  1. Push: Bot Pterodactyl mendorong katalog ke POST /api/internal/catalog/sync saat start -> simpan ke MongoDB.
//  2. Pull: Jika MongoDB kosong/stale (>60d) atau ?fresh=1, Vercel menarik GET /internal/catalog dari bot -> simpan ke MongoDB.
//  3. Fallback: Jika bot sedang restart/offline/belum di-update, tetap sajikan dari MongoDB (atau bundle public/catalog-demo.json).
const CATALOG_STALE_MS = 60_000;
const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
let bundledCatalogCache = null;

const loadBundledCatalog = async () => {
    if (bundledCatalogCache) return bundledCatalogCache;
    try {
        const raw = await fs.readFile(path.join(APP_DIR, 'public', 'catalog-demo.json'), 'utf8');
        const parsed = JSON.parse(raw);
        if (isValidCatalogPayload(parsed)) {
            bundledCatalogCache = parsed;
            return parsed;
        }
    } catch { /* abaikan bila file fallback tidak ada */ }
    return null;
};

// S-07: bentuk path/body yang benar dicatat sekali lalu DIKUNCI. Dulu daftar
// kandidat (termasuk re-serialisasi JSON) selalu dicoba semua — permukaan
// kecocokan tanda tangan lebih longgar dari sisi bot.
const hmacOkShapes = new Map(); // route -> { path, body }
const verifyBotHmac = (req, expectedPath = '/api/internal/catalog/sync') => {
    if (!INTERNAL_KEY) return false;
    const ts = String(req.headers['x-timestamp'] || '');
    const sig = String(req.headers['x-signature'] || '');
    const tsNum = Number(ts);
    const skewMs = Number.isFinite(tsNum) ? Math.abs(Date.now() - tsNum) : Infinity;
    if (!ts || !sig || skewMs > 5 * 60_000) {
        console.warn(`[catalog] hmac ditolak: timestamp tidak valid (skewMs=${skewMs})`);
        return false;
    }
    const method = req.method.toUpperCase();
    const bodyCandidates = [];
    if (typeof req.rawBody === 'string' && req.rawBody.length) bodyCandidates.push(req.rawBody);
    const serialized = JSON.stringify(req.body ?? {});
    if (!bodyCandidates.includes(serialized)) bodyCandidates.push(serialized);
    // GET tanpa body (mis. /api/internal/bots/export): klien menandatangani
    // body kosong — express.json tidak mengisi req.body untuk GET.
    if (method === 'GET') bodyCandidates.push('');

    // Di Vercel, rewrite /api/:path* -> /api/index dapat mengubah req.originalUrl
    // (mis. menambah ?path=...). Kandidat jalur diambil dari path yang diharapkan.
    const pathCandidates = [...new Set([
        expectedPath,
        req.path,
        req.originalUrl,
        req.url
    ].filter(Boolean))];

    // coba kombinasi terkunci dulu (verifikasi sukses sebelumnya)
    const locked = hmacOkShapes.get(expectedPath);
    if (locked) {
        const bodyHash = crypto.createHash('sha256').update(locked.body).digest('hex');
        const expected = crypto.createHmac('sha256', INTERNAL_KEY)
            .update(`${ts}${method}${locked.path}${bodyHash}`)
            .digest('hex');
        if (safeEqual(expected, sig)) return true;
        hmacOkShapes.delete(expectedPath); // bentuk berubah (deploy baru): cari ulang
    }
    for (const raw of bodyCandidates) {
        const bodyHash = crypto.createHash('sha256').update(raw).digest('hex');
        for (const p of pathCandidates) {
            const expected = crypto.createHmac('sha256', INTERNAL_KEY)
                .update(`${ts}${method}${p}${bodyHash}`)
                .digest('hex');
            if (safeEqual(expected, sig)) {
                if (!hmacOkShapes.has(expectedPath)) {
                    console.log(`[hmac] kandidat ${expectedPath} terkunci: path=${p} bodyLen=${raw.length}`);
                }
                hmacOkShapes.set(expectedPath, { path: p, body: raw });
                return true;
            }
        }
    }
    console.warn(`[catalog] hmac tidak cocok: path=${req.path} originalUrl=${req.originalUrl} hasRaw=${typeof req.rawBody === 'string'} bodyLen=${serialized.length} skewMs=${skewMs}`);
    return false;
};

app.post('/api/internal/catalog/sync', async (req, res) => {
    if (!verifyBotHmac(req)) {
        return res.status(401).json({ error: 'signature tidak valid' });
    }
    if (!isValidCatalogPayload(req.body)) {
        return res.status(400).json({ error: 'payload katalog tidak valid' });
    }
    try {
        await readyIndexes();
        const saved = await saveCatalogDoc(req.body, 'bot-push');
        return res.json({
            ok: true,
            hash: saved.hash,
            updated_at: saved.updated_at,
            plugins: saved.catalog.plugins.length,
            commands: saved.catalog.commands.length
        });
    } catch (err) {
        console.error('[catalog] sync push gagal:', err?.message || err);
        return res.status(err.statusCode || 500).json({ error: err.message || 'gagal menyimpan katalog' });
    }
});

// ── S-06: sinkronisasi penurunan paket dari panel (applyExpiry tiap jam) ──
// Dulu mirror Mongo menyimpan plan basi: bot yang paketnya habis lalu
// di-recreate kembali ber-paket sesuai mirror -> melewati pembayaran.
// Bot mendorong hasil applyExpiry ke sini (signed seperti catalog sync).
app.post('/api/internal/bots/plan-sync', async (req, res) => {
    if (!verifyBotHmac(req, '/api/internal/bots/plan-sync')) {
        return res.status(401).json({ error: 'signature tidak valid' });
    }
    const list = Array.isArray(req.body?.bots) ? req.body.bots : [];
    let updated = 0;
    for (const b of list) {
        if (!b?.id || typeof b.id !== 'string') continue;
        const plan = ['free', 'pro', 'vip', 'vvip', 'premium'].includes(b.plan) ? b.plan : 'free';
        const expiresAt = (typeof b.expires_at === 'string' && Date.parse(b.expires_at)) || null;
        await setBotPlanExpiry(b.id, plan, expiresAt ? new Date(expiresAt).toISOString() : null);
        updated++;
    }
    console.log(`[plan-sync] ${updated} bot dipbarui dari panel`);
    return res.json({ ok: true, updated });
});

// ── S-04: ekspor dokumen bots untuk skrip restore massal (scripts/restore-from-web.mjs) ──
// Terlindungi HMAC INTERNAL_KEY (pola sama dengan catalog sync). Dulu skrip
// memanggil /api/admin/bots & /api/bots?scope=all tanpa sesi -> selalu 401.
app.get('/api/internal/bots/export', async (req, res) => {
    if (!verifyBotHmac(req, '/api/internal/bots/export')) {
        return res.status(401).json({ error: 'signature tidak valid' });
    }
    try {
        await readyIndexes();
        const bots = await listBotsAdmin({ limit: 500 });
        return res.json({ ok: true, count: bots.length, bots });
    } catch (err) {
        console.error('[export] gagal:', err?.message || err);
        return res.status(500).json({ error: 'gagal mengekspor bot' });
    }
});

app.get('/api/catalog', async (req, res) => {
    const force = req.query.fresh === '1';
    let mongoDoc = null;
    try {
        mongoDoc = await getCatalogDoc();
    } catch (err) {
        console.warn('[catalog] baca MongoDB gagal:', err?.message || err);
    }

    const updatedMs = mongoDoc?.updated_at ? Date.parse(mongoDoc.updated_at) : 0;
    const isFreshMongo = !force && mongoDoc && Number.isFinite(updatedMs) && (Date.now() - updatedMs < CATALOG_STALE_MS);

    if (isFreshMongo) {
        res.setHeader('Cache-Control', 'private, max-age=15');
        return res.json({
            ok: true,
            ...mongoDoc.catalog,
            _meta: { source: mongoDoc.source || 'mongo', updated_at: mongoDoc.updated_at, hash: mongoDoc.hash }
        });
    }

    // Coba tarik terbaru dari bot Pterodactyl lalu simpan ke MongoDB (persisten lintas instance serverless)
    try {
        const live = await bot.getCatalog({ timeoutMs: force ? 8_000 : 4_500 });
        if (isValidCatalogPayload(live)) {
            let saved = null;
            try {
                await readyIndexes();
                saved = await saveCatalogDoc(live, 'bot-pull');
            } catch (saveErr) {
                console.warn('[catalog] simpan ke MongoDB gagal (tetap kirim live):', saveErr?.message || saveErr);
            }
            res.setHeader('Cache-Control', force ? 'no-store' : 'private, max-age=15');
            return res.json({
                ok: true,
                schemaVersion: Number(live.schemaVersion || 1),
                plugins: live.plugins,
                commands: live.commands,
                categories: live.categories,
                _meta: {
                    source: 'bot-pull',
                    updated_at: saved?.updated_at || new Date().toISOString(),
                    hash: saved?.hash || null
                }
            });
        }
    } catch (err) {
        console.warn('[catalog] pull dari bot gagal, pakai fallback:', err?.message || err);
    }

    // Fallback 1: snapshot terakhir di MongoDB (tetap jalan walau panel bot sedang restart/offline)
    if (mongoDoc) {
        res.setHeader('Cache-Control', 'private, max-age=15');
        return res.json({
            ok: true,
            ...mongoDoc.catalog,
            _meta: { source: 'mongo-fallback', updated_at: mongoDoc.updated_at, hash: mongoDoc.hash, stale: true }
        });
    }

    // Fallback 2: bundle bawaan (mencegah dashboard error bila Vercel di-deploy sebelum bot Pterodactyl di-update)
    const bundled = await loadBundledCatalog();
    if (bundled) {
        res.setHeader('Cache-Control', 'private, max-age=15');
        return res.json({
            ok: true,
            ...bundled,
            _meta: { source: 'bundled-fallback', updated_at: null, stale: true }
        });
    }

    return res.status(502).json({ error: 'Katalog plugin belum tersedia. Pastikan server bot sudah aktif & tersinkron.' });
});

// ── API: order manual (bayar lewat chat WhatsApp ke admin) ──
// Dashboard memanggil path lama /api/pro/checkout; kini membuat ORDER (pending)
// + link wa.me berisi pesan berformat. Paket baru aktif setelah admin ACC.
const ORDER_PLAN = 'pro';
const MAX_PENDING_PER_USER = 5;

const publicOrder = o => ({
    id: o.id, code: o.code, plan: o.plan, amount: o.amount, status: o.status,
    base_amount: o.base_amount ?? null, days: o.days ?? null,
    bot_id: o.bot_id, bot_name: o.bot_name, created_at: o.created_at,
    decided_at: o.decided_at, note: o.status === 'rejected' ? o.note : null,
    wa_url: o.status === 'pending' && ADMIN_WA_NUMBER ? waUrlFor(o) : null
});

const waUrlFor = o => buildWaLink(ADMIN_WA_NUMBER, buildOrderMessage({
    code: o.code, plan: o.plan, amount: o.amount, base: o.base_amount, days: o.days,
    botName: o.bot_name, botNumber: o.bot_number, email: o.user_email
}));

app.post('/api/pro/checkout', rateLimit('checkout', 10, 3600_000), async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'belum login' });
    if (!ADMIN_WA_NUMBER) return res.status(503).json({ error: 'pembelian belum tersedia (nomor admin belum diatur)' });
    try {
        const botId = String(req.body?.bot_id || '');
        const local = await getBot(botId);
        if (!local || local.owner_user_id !== req.user.id) {
            return res.status(404).json({ error: 'bot tidak ditemukan' });
        }
        // harga efektif saat order dibuat (promo aktif -> harga promo); harga
        // disimpan di order (snapshot) supaya perubahan harga admin tidak
        // mengubah nominal pesanan yang sudah dibuat.
        const { plans: pricing } = await getPricingDoc();
        const price = effectivePrice(pricing[ORDER_PLAN]);

        // satu order pending per bot+paket: klik berulang memakai order yang sama
        let order = await findPendingOrder({ userId: req.user.id, botId, plan: ORDER_PLAN });
        let existing = true;
        if (!order) {
            existing = false;
            if (await countPendingOrders(req.user.id) >= MAX_PENDING_PER_USER) {
                return res.status(429).json({ error: 'terlalu banyak pesanan menunggu, selesaikan atau tunggu admin memprosesnya' });
            }
            for (let attempt = 0; attempt < 3 && !order; attempt++) {
                try {
                    order = await insertOrder({
                        id: newId('ord'), code: makeOrderCode(),
                        userId: req.user.id, userEmail: req.user.email, userName: req.user.name,
                        botId, botName: local.name, botNumber: local.number,
                        plan: ORDER_PLAN, amount: price.amount,
                        baseAmount: price.base, days: price.days
                    });
                } catch (err) {
                    if (err?.code === 11000) {
                        // S-02: dua checkout bersamaan ditolak unique index partial
                        // (user+bot+paket pending) — bukan bentrok kode. Pakai order
                        // yang sudah dibuat request pertama, jangan retry dengan kode baru.
                        const pending = await findPendingOrder({ userId: req.user.id, botId, plan: ORDER_PLAN });
                        if (pending) { order = pending; existing = true; break; }
                        if (attempt === 2) throw err; // kode beneran bentrok: coba kode baru
                    } else {
                        throw err;
                    }
                }
            }
        }
        res.json({
            ...publicOrder(order),
            existing,
            admin_number: ADMIN_WA_NUMBER,
            payment_info: PAYMENT_INFO || null,
            promo_label: !existing && price.promo ? price.promo.label : null
        });
    } catch (err) {
        console.error('[checkout] gagal:', err?.message || err);
        res.status(500).json({ error: 'gagal membuat pesanan, coba lagi' });
    }
});

app.get('/api/orders', async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'belum login' });
    try {
        const orders = await listOrders({ userId: req.user.id, limit: 20 });
        res.json({ orders: orders.map(publicOrder), admin_number: ADMIN_WA_NUMBER || null, payment_info: PAYMENT_INFO || null });
    } catch (err) {
        console.error('[orders] gagal:', err?.message || err);
        res.status(500).json({ error: 'gagal memuat pesanan' });
    }
});

// ── Admin: login dari ENV + antrean order ─────────────────
// Sesi admin = cookie bertanda tangan TERPISAH dari sesi user (role: admin).
// Mengganti username/password di env otomatis menggugurkan semua sesi admin.
const ADMIN_COOKIE = 'neyhra_admin';
const ADMIN_TTL_MS = 8 * 3600_000;

const adminSession = req => {
    const cfg = adminConfig();
    if (!cfg) return null;
    const d = unpackSigned(parseCookies(req)[ADMIN_COOKIE]);
    if (!d || d.role !== 'admin' || !(d.exp > Date.now())) return null;
    if (!safeEqual(String(d.fp || ''), credentialFingerprint(cfg))) return null;
    return { username: cfg.username };
};

const requireAdmin = (req, res, next) => {
    const a = adminSession(req);
    if (!a) return res.status(401).json({ error: 'belum login sebagai admin' });
    req.admin = a;
    next();
};

app.post('/api/admin/login', rateLimit('admin-login', 8, 15 * 60_000, { failClosed: true }), (req, res) => {
    const cfg = adminConfig();
    if (!cfg) return res.status(503).json({ error: 'admin belum dikonfigurasi (ADMIN_USERNAME / ADMIN_PASSWORD_HASH)' });
    const { username, password } = req.body || {};
    if (typeof username !== 'string' || typeof password !== 'string' || password.length > 200) {
        return res.status(400).json({ error: 'username dan password wajib diisi' });
    }
    if (!checkAdminLogin(cfg, username, password)) {
        return res.status(401).json({ error: 'username atau password salah' });
    }
    const csrf = crypto.randomBytes(24).toString('hex');
    res.setHeader('Set-Cookie', [
        cookie(ADMIN_COOKIE, packSigned({ role: 'admin', fp: credentialFingerprint(cfg), exp: Date.now() + ADMIN_TTL_MS }), ADMIN_TTL_MS, ' HttpOnly;'),
        cookie(CSRF_COOKIE, csrf, ADMIN_TTL_MS)
    ]);
    res.json({ ok: true, username: cfg.username });
});

app.post('/api/admin/logout', (req, res) => {
    res.setHeader('Set-Cookie', `${ADMIN_COOKIE}=; Path=/; HttpOnly;${cookieSecure} SameSite=Lax; Max-Age=0`);
    res.status(204).end();
});

app.get('/api/admin/me', requireAdmin, (req, res) => res.json({ username: req.admin.username }));

app.get('/api/admin/orders', requireAdmin, async (req, res) => {
    const status = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : undefined;
    try {
        const [orders, counts] = await Promise.all([listOrders({ status, limit: 200 }), orderCounts()]);
        res.json({ orders, counts });
    } catch (err) {
        console.error('[admin] list gagal:', err?.message || err);
        res.status(500).json({ error: 'gagal memuat pesanan' });
    }
});

// Pasang paket di bot service. expires_at sudah dihitung & disimpan di order saat
// ACC, jadi mengulang aktivasi (bot sempat mati) tidak menggeser tanggal kedaluwarsa.
async function activateOrder(order) {
    try {
        await bot.setPlan(order.bot_id, { plan: order.plan, expires_at: order.expires_at });
    } catch (err) {
        if (err.statusCode !== 404) throw err; // bot sudah dihapus user: tidak ada yang diaktifkan
        console.warn('[admin] bot', order.bot_id, 'sudah tidak ada, order ditutup');
    }
    await bot.restartBot(order.bot_id).catch(err => console.warn('[admin] restart bot gagal:', err?.message || err));
    await markOrderActivated(order.id);
}

// Dasar perpanjangan: kalau bot masih punya paket yang sama & belum habis, sambung dari sana.
// Durasi dari pengaturan harga (order lama tanpa snapshot -> 30 hari default).
async function computeExpiry(order) {
    const { plans } = await getPricingDoc();
    const days = order.days ?? plans[order.plan]?.days ?? 30;
    let base = Date.now();
    try {
        const b = await bot.getBot(order.bot_id);
        const until = Date.parse(b?.expires_at);
        if (b?.plan === order.plan && until > base) base = until;
    } catch (err) {
        if (err.statusCode !== 404) throw err; // bot tak terjangkau: jangan ACC dulu
    }
    return new Date(base + days * 864e5).toISOString();
}

app.post('/api/admin/orders/:id/approve', requireAdmin, async (req, res) => {
    try {
        const order = await getOrder(req.params.id);
        if (!order) return res.status(404).json({ error: 'order tidak ditemukan' });
        if (order.status === 'rejected') return res.status(409).json({ error: 'order sudah ditolak' });

        if (order.status === 'pending') {
            let expiresAt;
            try {
                expiresAt = await computeExpiry(order);
            } catch (err) {
                return res.status(err.statusCode || 502).json({ error: `bot tidak terjangkau, order belum di-ACC: ${err.message}` });
            }
            await approveOrder(order.id, { by: req.admin.username, expiresAt });
        }
        const cur = await getOrder(order.id);
        if (cur.status !== 'approved') return res.status(409).json({ error: `order berstatus ${cur.status}` });

        // T-04: gerbang klaim atomik. Dulu nilai balik approveOrder diabaikan dan
        // activated_at dicek sebelum aktivasi -> dua admin bersamaan sama-sama lolos
        // dan mengaktivasi ganda (setPlan + restart 2x). Kini klaim CAS: hanya satu
        // yang menjalankan activateOrder; yang kalah mendapat jawaban idempotent.
        if (!(await claimOrderActivation(cur.id))) {
            return res.json({ ok: true, idempotent: true, order: await getOrder(order.id) });
        }

        try {
            await activateOrder(cur);
        } catch (err) {
            // lepas gerbang supaya ACC bisa dicoba ulang (pembayaran tidak boleh hilang)
            await releaseOrderActivation(cur.id).catch(() => {});
            console.error('[admin] aktivasi tertunda:', err?.message || err);
            return res.status(502).json({ error: 'order sudah di-ACC tetapi bot tidak terjangkau. Klik ACC lagi untuk mencoba ulang.' });
        }
        res.json({ ok: true, order: await getOrder(order.id) });
    } catch (err) {
        console.error('[admin] approve error:', err?.message || err);
        res.status(500).json({ error: 'server error' });
    }
});

app.post('/api/admin/orders/:id/reject', requireAdmin, async (req, res) => {
    try {
        const order = await getOrder(req.params.id);
        if (!order) return res.status(404).json({ error: 'order tidak ditemukan' });
        if (order.status !== 'pending') return res.status(409).json({ error: `order sudah ${order.status}` });
        const note = String(req.body?.note || '').trim().slice(0, 200) || null;
        await rejectOrder(order.id, { by: req.admin.username, note });
        res.json({ ok: true, order: await getOrder(order.id) });
    } catch (err) {
        console.error('[admin] reject error:', err?.message || err);
        res.status(500).json({ error: 'server error' });
    }
});

// ── Admin: harga & promo (Mongo = sumber kebenaran, didorong ke bot) ──
// PUT menerima parsial: hanya plan yang dikirim yang diubah, sisanya tetap.
// Validasi ketat (400 + pesan jelas), bukan dibuang diam-diam, supaya admin
// tahu persis apa yang salah.
const validatePricingBody = body => {
    const plans = body?.plans;
    if (!plans || typeof plans !== 'object' || Array.isArray(plans)) {
        return { error: 'body harus berupa { plans: { ... } }' };
    }
    const partial = {};
    for (const key of PLAN_KEYS) {
        const p = plans[key];
        if (p == null) continue; // tidak dikirim: pertahankan nilai tersimpan
        if (typeof p !== 'object' || Array.isArray(p)) return { error: `data paket ${key} tidak valid` };
        const amount = Math.floor(Number(p.amount));
        if (!Number.isFinite(amount) || amount < 0 || amount > 100_000_000) {
            return { error: `harga ${PLAN_NAME[key]} harus 0 - 100.000.000` };
        }
        const o = { amount };
        if (p.days !== undefined && DEFAULT_PRICING[key].days != null) {
            const days = Math.floor(Number(p.days));
            if (!Number.isFinite(days) || days < 1 || days > 3650) {
                return { error: `durasi ${PLAN_NAME[key]} harus 1 - 3650 hari` };
            }
            o.days = days;
        }
        if (p.promo != null) {
            if (typeof p.promo !== 'object' || Array.isArray(p.promo)) {
                return { error: `promo ${PLAN_NAME[key]} tidak valid` };
            }
            const price = Math.floor(Number(p.promo.price));
            if (!Number.isFinite(price) || price < 1) return { error: `harga promo ${PLAN_NAME[key]} minimal Rp1` };
            if (price >= amount) return { error: `harga promo ${PLAN_NAME[key]} harus di bawah harga normal` };
            o.promo = { price, label: String(p.promo.label || '').slice(0, 40) };
            if (p.promo.until != null && p.promo.until !== '') {
                if (Number.isNaN(Date.parse(p.promo.until))) {
                    return { error: `tanggal berakhir promo ${PLAN_NAME[key]} tidak valid` };
                }
                o.promo.until = p.promo.until;
            }
        }
        partial[key] = o;
    }
    if (!Object.keys(partial).length) return { error: 'tidak ada paket yang dikirim' };
    return { partial };
};

app.get('/api/admin/pricing', requireAdmin, async (req, res) => {
    try {
        const { plans, updated_at, updated_by } = await getPricingDoc();
        res.json({ plans, updated_at, updated_by });
    } catch (err) {
        console.error('[admin] baca harga gagal:', err?.message || err);
        res.status(500).json({ error: 'gagal memuat harga' });
    }
});

app.put('/api/admin/pricing', requireAdmin, rateLimit('admin-pricing', 30, 3600_000), async (req, res) => {
    const v = validatePricingBody(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    try {
        const cur = await getPricingDoc();
        const doc = await savePricingDoc({ ...cur.plans, ...v.partial }, req.admin.username);
        // dorong ke bot supaya !buyvip / pesanan grup / sponsor pakai harga sama.
        // Bot offline BUKAN kegagalan simpan: balas bot_synced=false, admin cukup
        // klik Simpan lagi setelah bot hidup (PUT idempotent).
        let botSynced = true;
        let botError = null;
        try {
            await bot.putPricing({ plans: doc.plans, updated_by: req.admin.username });
        } catch (err) {
            botSynced = false;
            botError = err.message;
            console.warn('[admin] dorong harga ke bot gagal:', err?.message || err);
        }
        console.log('[admin]', req.admin.username, 'simpan harga (bot sync:', botSynced ? 'ok' : 'gagal', ')');
        res.json({
            ok: true, plans: doc.plans, updated_at: doc.updated_at, updated_by: doc.updated_by,
            bot_synced: botSynced, bot_error: botError
        });
    } catch (err) {
        console.error('[admin] simpan harga error:', err?.message || err);
        res.status(500).json({ error: 'gagal menyimpan harga' });
    }
});

// ── Admin: atur paket bot langsung (tanpa order/pembayaran) ──
const ADMIN_PLANS = ['free', 'pro', 'vip', 'vvip', 'premium'];

app.get('/api/admin/bots', requireAdmin, async (req, res) => {
    try {
        const rows = await listBotsAdmin({ q: String(req.query.q || '').slice(0, 100), limit: 30 });
        // T-01: dulu tiap baris memanggil getBot sendiri (hingga 30 panggilan x
        // timeout 8 detik + retry). Kini SATU panggilan agregat /internal/bots/summary;
        // panel tidak terjangkau -> semua baris unreachable, bukan kegagalan total.
        let summary = null;
        try { summary = await bot.listBotsSummary(); } catch { summary = null; }
        const liveById = new Map((summary?.bots || []).map(b => [b.id, b]));
        res.json({
            bots: rows.map(b => {
                const l = liveById.get(b.id) || null;
                return {
                    id: b.id, name: b.name, number: b.number ?? null, owner_number: b.owner_number ?? null,
                    plan: l?.plan || b.plan || 'free', expires_at: l?.expires_at ?? null,
                    status: l?.status || null, reachable: !!l
                };
            })
        });
    } catch (err) {
        console.error('[admin] bots gagal:', err?.message || err);
        res.status(500).json({ error: 'gagal memuat bot' });
    }
});

// body: { plan, days } — days 1..3650, 0/kosong = tanpa batas waktu. plan 'free' menghapus masa aktif.
app.post('/api/admin/bots/:id/plan', requireAdmin, async (req, res) => {
    const plan = String(req.body?.plan || '');
    if (!ADMIN_PLANS.includes(plan)) return res.status(400).json({ error: 'paket tidak valid' });
    const days = Math.floor(Number(req.body?.days) || 0);
    if (days < 0 || days > 3650) return res.status(400).json({ error: 'days harus 0..3650 (0 = tanpa batas)' });
    try {
        const known = await getBot(req.params.id);
        if (!known) return res.status(404).json({ error: 'bot tidak ditemukan' });
        const expires_at = plan === 'free' || !days ? null : new Date(Date.now() + days * 864e5).toISOString();
        try {
            await bot.setPlan(req.params.id, { plan, expires_at });
        } catch (err) {
            return res.status(err.statusCode || 502).json({ error: `bot tidak terjangkau: ${err.message}` });
        }
        await setBotPlan(req.params.id, plan);
        await bot.restartBot(req.params.id).catch(err => console.warn('[admin] restart bot gagal:', err?.message || err));
        console.log('[admin]', req.admin.username, 'set paket', plan, 'bot', req.params.id, 'exp', expires_at);
        res.json({ ok: true, plan, expires_at });
    } catch (err) {
        console.error('[admin] set plan error:', err?.message || err);
        res.status(500).json({ error: 'server error' });
    }
});

// ── Admin: VIP/VVIP Grup (pesanan dari !buyvip / !buyvvip, bayar manual via WA) ──
const botErr = (res, err) => res.status(err.statusCode || 502).json({ error: err.message });
app.get('/api/admin/group-orders', requireAdmin, async (req, res) => {
    try {
        const status = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : 'pending';
        res.json(await bot.groupOrders(status));
    } catch (err) { botErr(res, err); }
});
app.post('/api/admin/group-orders/:code/:action', requireAdmin, async (req, res) => {
    const { code, action } = req.params;
    if (!/^[A-Z0-9-]{4,20}$/.test(code) || !['approve', 'reject'].includes(action)) return res.status(400).json({ error: 'permintaan tidak valid' });
    try {
        const days = Math.floor(Number(req.body?.days) || 0);
        const out = await bot.decideGroupOrder(code, action, { days: days > 0 ? Math.min(days, 3650) : undefined, note: String(req.body?.note || '').slice(0, 200) });
        console.log('[admin]', req.admin.username, action, 'group order', code);
        res.json(out);
    } catch (err) { botErr(res, err); }
});
app.get('/api/admin/group-vips', requireAdmin, async (req, res) => {
    try { res.json(await bot.groupVips()); } catch (err) { botErr(res, err); }
});
app.delete('/api/admin/group-vips', requireAdmin, async (req, res) => {
    try { res.json(await bot.clearGroupVip(String(req.query.bot || ''), String(req.query.group || ''))); } catch (err) { botErr(res, err); }
});

// ── Admin: maintenance per command/plugin ──
app.get('/api/admin/plugins', requireAdmin, async (req, res) => {
    try {
        res.json(await bot.plugins());
    } catch (err) {
        res.status(err.statusCode || 502).json({ error: err.message });
    }
});

app.put('/api/admin/plugins/:key/maintenance', requireAdmin, async (req, res) => {
    try {
        const out = await bot.setPluginMaintenance(req.params.key, !!req.body?.on);
        console.log('[admin]', req.admin.username, 'maintenance', req.params.key, !!req.body?.on);
        res.json(out);
    } catch (err) {
        res.status(err.statusCode || 502).json({ error: err.message });
    }
});

// ── Cron Vercel (terlindungi secret) ──────────────────────
// Penjadwal masa aktif tetap DI BOT (jalan tiap jam). Endpoint ini hanya
// untuk sinkronisasi ringan berkala kalau mau dipasang (opsional).
app.post('/api/cron/sync', async (req, res) => {
    if (!CRON_SECRET) return res.status(404).json({ error: 'cron tidak dikonfigurasi' });
    const auth = req.headers.authorization || '';
    if (!safeEqual(auth, `Bearer ${CRON_SECRET}`)) return res.status(401).json({ error: 'unauthorized' });
    try {
        const { bots } = await bot.listBots();
        res.json({ ok: true, bots: bots?.length ?? 0 });
    } catch (err) {
        res.status(err.statusCode || 502).json({ error: err.message });
    }
});

// ── Static (Vercel menyajikan public/ sebagai aset; route berikut untuk
//    development lokal via dev-server.js) ─────────────────
const PUBLIC = path.resolve(import.meta.dirname, 'public');

app.get('/', (req, res) => res.sendFile(path.join(PUBLIC, 'index.html')));
app.get('/login', (req, res) => res.sendFile(path.join(PUBLIC, 'login.html')));
app.get('/dashboard', (req, res) => res.sendFile(path.join(PUBLIC, 'dashboard.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(PUBLIC, 'admin.html')));

app.use(express.static(PUBLIC, { extensions: ['html'] }));

app.use((req, res) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/internal')) {
        return res.status(404).json({ error: 'endpoint tidak ditemukan' });
    }
    res.status(404).sendFile(path.join(PUBLIC, '404.html'));
});

// Penangkap error terakhir: catat penyebab asli ke Runtime Logs Vercel
// (tanpa ini Express hanya menampilkan "Internal Server Error" tanpa petunjuk).
app.use((err, req, res, next) => {
    console.error('[unhandled]', req.method, req.path, err?.stack || err);
    if (res.headersSent) return next(err);
    if (req.path.startsWith('/auth/')) return res.redirect('/login?error=server_error');
    res.status(500).json({ error: 'internal server error' });
});

export default app;
