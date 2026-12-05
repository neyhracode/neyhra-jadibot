// Aplikasi web NeyhraBot untuk VERCEL (serverless) — dipakai tanpa app.listen.
// Entry point function: web/api/index.js. Untuk development lokal jalankan
// web/dev-server.js (tetap bisa `npm run web`).
//
// Perubahan dari versi Express+SQLite (prompt bagian B):
//  - MongoDB Atlas (client global reuse, lihat lib/mongo.js) — tanpa disk.
//  - oauthStates pindah ke cookie HttpOnly bertanda tangan umur pendek
//    (callback bisa jatuh ke instance lain; Map memori tidak reliabel).
//  - rateBuckets pindah ke Mongo findOneAndUpdate $inc + TTL (lintas instance).
//  - webhook idempotent lewat updateOne kondisional + index unik `id`.
//  - panggilan bot lewat lib/bot-client.js: timeout 8s, retry GET sekali,
//    signature HMAC (kunci tidak pernah dikirim), link didekripsi di sini.
//  - scheduler TIDAK ada di web; penjadwal masa aktif tetap di bot.
//    Sinkronisasi berkala (kalau perlu) lewat /api/cron/sync yang dipanggil
//    Vercel Cron dengan secret.
import crypto from 'node:crypto';
import path from 'node:path';
import { Buffer } from 'node:buffer';

import express from 'express';

import {
    getDb, ensureIndexes, getUserById, upsertUser,
    getBot, insertBot, deleteBot,
    insertInvoice, getInvoice, markInvoicePaid, markInvoiceFailed,
    putOauthState, takeOauthState, rateLimitHit,
    PLAN_PRICE, newId
} from './lib/store.js';
import { createBotClient } from './lib/bot-client.js';

const env = k => process.env[k]?.trim();
const digits = v => String(v || '').replace(/\D/g, '');

const BASE_URL = env('WEB_BASE_URL') || (env('VERCEL_URL') ? `https://${env('VERCEL_URL')}` : '');
const BOT_INTERNAL_URL = env('BOT_INTERNAL_URL') || 'http://localhost:3100';
const INTERNAL_KEY = env('INTERNAL_KEY');
const SESSION_SECRET = env('SESSION_SECRET');
const GOOGLE_CLIENT_ID = env('GOOGLE_CLIENT_ID');
const GOOGLE_CLIENT_SECRET = env('GOOGLE_CLIENT_SECRET');
const TRIPAY_API_KEY = env('TRIPAY_API_KEY'); // kosong -> sandbox
const TRIPAY_BASE = 'https://tripay.co.id/api';
const CRON_SECRET = env('CRON_SECRET');

if (!SESSION_SECRET || !INTERNAL_KEY) {
    throw new Error('Missing env: SESSION_SECRET / INTERNAL_KEY');
}

// bot client tunggal per instance
const bot = createBotClient({ baseUrl: BOT_INTERNAL_URL, internalKey: INTERNAL_KEY });

// pastikan index Mongo siap (sekali per cold start; murah kalau sudah ada)
let indexesReady = null;
const readyIndexes = () => (indexesReady ??= getDb().then(ensureIndexes).catch(err => {
    console.error('[mongo] index gagal:', err?.message || err);
    indexesReady = null; // coba lagi di invokasi berikutnya
}));

// ── Sesi cookie (HMAC-signed, tanpa state di server) ─────
const COOKIE_NAME = 'neyhra_session';
const CSRF_COOKIE = 'neyhra_csrf';
const OAUTH_STATE_COOKIE = 'neyhra_oauth_state';
const SESSION_TTL_MS = 7 * 864e5;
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
    if (sign(payload) !== sig) return null;
    try { return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); }
    catch { return null; }
};

const createSession = userId => packSigned({ uid: userId, exp: Date.now() + SESSION_TTL_MS });
const verifySession = cookie => {
    const d = unpackSigned(cookie);
    return d?.uid && d.exp > Date.now() ? d : null;
};

const parseCookies = req => {
    const out = {};
    for (const part of String(req.headers.cookie || '').split(';')) {
        const i = part.indexOf('=');
        if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
};

// Cookie Secure: di Vercel selalu HTTPS. Untuk dev lokal (http) biarkan Secure
// kecuali env WEB_DEV_INSECURE_COOKIE=1.
const cookieSecure = env('WEB_DEV_INSECURE_COOKIE') ? '' : ' Secure;';
const cookie = (name, value, maxAgeMs, extra = '') =>
    `${name}=${encodeURIComponent(value)}; Path=/;${cookieSecure} SameSite=Lax; Max-Age=${Math.floor(maxAgeMs / 1000)}${extra}`;

// ── App ─────────────────────────────────────────────────
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true); // di belakang Vercel proxy

// webhook pembacaan raw (signature dari byte mentah) — sebelum json global
app.use('/webhook/', express.raw({ type: '*/*', limit: '64kb' }));
app.use(express.json({
    limit: '64kb',
    type: req => !req.path.startsWith('/webhook/')
}));

// CSRF double-submit untuk POST/PUT/DELETE /api/*
app.use((req, res, next) => {
    if (['POST', 'PUT', 'DELETE'].includes(req.method) && req.path.startsWith('/api/') && !req.path.startsWith('/api/cron/')) {
        const cookies = parseCookies(req);
        const cookieToken = cookies[CSRF_COOKIE];
        const headerToken = req.headers['x-csrf-token'];
        if (!cookieToken || cookieToken !== headerToken || headerToken.length < 16) {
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
            if (u) {
                req.user = {
                    id: u.id, email: u.email, name: u.name,
                    picture: u.picture, tier: u.tier, tierUntil: u.tier_until
                };
            }
        }
        next();
    } catch (err) {
        console.error('[session] mongo error:', err?.message || err);
        next(); // biarkan 401/502 di route, bukan crash middleware
    }
});

// rate limit lintas instance lewat Mongo (ganti Map memori)
const rateLimit = (name, limit, windowMs) => async (req, res, next) => {
    try {
        await readyIndexes();
        const ok = await rateLimitHit(`${name}:${req.ip}`, { limit, windowMs });
        if (!ok) return res.status(429).json({ error: 'terlalu banyak permintaan, coba lagi nanti' });
        next();
    } catch (err) {
        console.error('[ratelimit] mongo error:', err?.message || err);
        next(); // kalau Mongo bermasalah jangan blokir pengguna
    }
};

// ── OAuth Google (PKCE): state di cookie bertanda tangan ──
// Serverless: callback bisa dilayani instance lain -> state TIDAK boleh di
// memori. Cookie HttpOnly umur 10 menit, berisi {state, verifier} bertanda
// tangan HMAC; sekali pakai (cek + hapus di callback).
app.get('/auth/google', (req, res) => {
    if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
        return res.redirect('/login?error=server_error');
    }
    const state = crypto.randomBytes(16).toString('hex');
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');

    // duplikat state ke Mongo juga (utk pengguna tanpa cookie pihak ketiga
    // diblokir) — cookie tetap jalan utk mayoritas kasus; Mongo jaga-jaga.
    putOauthState(state, verifier).catch(() => {});

    res.setHeader('Set-Cookie', cookie(OAUTH_STATE_COOKIE, packSigned({ state, verifier }), OAUTH_STATE_TTL_MS, ' HttpOnly;'));
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.searchParams.set('client_id', GOOGLE_CLIENT_ID);
    url.searchParams.set('redirect_uri', `${BASE_URL}/auth/google/callback`);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'openid email profile');
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('prompt', 'select_account');
    res.redirect(url);
});

app.get('/auth/google/callback', async (req, res) => {
    const { code, error, state } = req.query;
    if (error === 'access_denied') return res.redirect('/login?error=access_denied');
    if (!code || !state) return res.redirect('/login?error=server_error');

    const stateCookie = unpackSigned(parseCookies(req)[OAUTH_STATE_COOKIE]);
    let verifier = null;
    if (stateCookie && stateCookie.state === String(state) && Date.now() - (stateCookie.iat || 0) < OAUTH_STATE_TTL_MS + 60_000) {
        verifier = stateCookie.verifier;
    } else {
        // fallback: state di Mongo (kalau cookie tidak sampai)
        try {
            const doc = await takeOauthState(String(state));
            if (doc) verifier = doc.verifier;
        } catch { /* abaikan */ }
    }
    if (!verifier) return res.redirect('/login?error=invalid_state');
    if (stateCookie && stateCookie.state !== String(state)) return res.redirect('/login?error=invalid_state');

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

        const csrf = crypto.randomBytes(24).toString('hex');
        res.setHeader('Set-Cookie', [
            cookie(COOKIE_NAME, createSession(claims.sub), SESSION_TTL_MS, ' HttpOnly;'),
            cookie(CSRF_COOKIE, csrf, SESSION_TTL_MS),
            `${OAUTH_STATE_COOKIE}=; Path=/;${cookieSecure} SameSite=Lax; Max-Age=0` // state sekali pakai
        ]);
        res.redirect('/dashboard');
    } catch (err) {
        console.error('[oauth] gagal:', err?.message || err);
        res.redirect('/login?error=server_error');
    }
});

// ── API: me / logout ────────────────────────────────────
app.get('/api/me', (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'belum login' });
    res.json({
        name: req.user.name, email: req.user.email, picture: req.user.picture,
        tier: req.user.tier, tier_until: req.user.tierUntil
    });
});

app.post('/api/logout', (req, res) => {
    res.setHeader('Set-Cookie', [
        `${COOKIE_NAME}=; Path=/;${cookieSecure} SameSite=Lax; Max-Age=0`,
        `${CSRF_COOKIE}=; Path=/; SameSite=Lax; Max-Age=0`
    ]);
    res.status(204).end();
});

// ── API: bots ───────────────────────────────────────────
app.get('/api/bots', async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'belum login' });
    try {
        const { bots } = await bot.listBots(req.user.id);
        res.json({ bots });
    } catch (err) {
        res.status(err.statusCode || 502).json({ error: err.message });
    }
});

app.post('/api/bots', rateLimit('create-bot', 10, 3600_000), async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'belum login' });
    const body = req.body || {};
    const name = String(body.name || '').trim();
    if (!name || name.length > 60) return res.status(400).json({ error: 'nama bot 1-60 karakter' });
    const prefixes = Array.isArray(body.prefixes) ? body.prefixes.map(String).filter(Boolean) : ['.'];
    if (!prefixes.length || prefixes.some(p => p.length > 3)) return res.status(400).json({ error: 'prefix tidak valid' });
    const method = body.method === 'qr' ? 'qr' : 'pairing';
    const number = digits(body.number);
    const owner = digits(body.owner);
    if (method === 'pairing' && (number.length < 8 || number.length > 15)) {
        return res.status(400).json({ error: 'nomor tidak valid' });
    }
    if (owner && (owner.length < 8 || owner.length > 15)) {
        return res.status(400).json({ error: 'nomor owner tidak valid' });
    }
    try {
        const out = await bot.createBot({
            owner_user_id: req.user.id,
            name,
            number: number || null,
            prefixes,
            owner_number: owner || null,
            method,
            pairing_code: digits(body.pairing_code) || null
        });
        // simpan kepemilikan di Mongo (source of truth ownership; tanpa status)
        const b = out.bot;
        await insertBot({
            id: b.id, ownerUserId: req.user.id, name,
            number: b.number || number || null,
            prefixes: JSON.stringify(prefixes),
            ownerNumber: owner || null, plan: 'free'
        });
        res.json(out);
    } catch (err) {
        res.status(err.statusCode || 502).json({ error: err.message });
    }
});

// ownership dicek dari Mongo; data teknis/status dari bot service (prompt B8)
async function requireOwnBot(req, res) {
    const local = await getBot(req.params.id);
    if (!local || local.owner_user_id !== req.user.id) {
        res.status(404).json({ error: 'bot tidak ditemukan' });
        return null;
    }
    return local;
}

app.get('/api/bots/:id', async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'belum login' });
    if (!(await requireOwnBot(req, res))) return;
    try {
        res.json(await bot.getBot(req.params.id));
    } catch (err) {
        if (err.statusCode === 404) return res.status(404).json({ error: 'bot tidak ditemukan' });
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
        res.status(err.statusCode || 502).json({ error: err.message });
    }
};

app.get('/api/bots/:id/groups', forward(req => bot.groups(req.params.id)));
app.post('/api/bots/:id/groups/refresh', forward(req => bot.refreshGroups(req.params.id)));
app.put('/api/bots/:id/groups/:gid', forward(req => bot.setGroup(req.params.id, req.params.gid, { enabled: !!req.body?.enabled })));
app.get('/api/bots/:id/groups/:gid/plugins', forward(req => bot.groupPlugins(req.params.id, req.params.gid)));
app.put('/api/bots/:id/groups/:gid/plugins/:key', forward(req => bot.setGroupPlugin(req.params.id, req.params.gid, req.params.key, req.body)));
app.get('/api/bots/:id/leaderboard', forward(req => bot.leaderboard(req.params.id, req.query.group)));

// ── API: checkout QRIS (kontrak dashboard.html tetap) ────
app.post('/api/pro/checkout', rateLimit('checkout', 10, 3600_000), async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'belum login' });
    const botId = String(req.body?.bot_id || '');
    const local = await getBot(botId);
    if (!local || local.owner_user_id !== req.user.id) {
        return res.status(404).json({ error: 'bot tidak ditemukan' });
    }
    const price = PLAN_PRICE.pro;
    const invoiceId = newId('inv');

    let qrImage = null;
    let paymentUrl = null;

    if (TRIPAY_API_KEY) {
        try {
            const payload = {
                method: 'QR2',
                merchant_ref: invoiceId,
                amount: price.amount,
                customer_name: req.user.name || 'NeyhraBot user',
                customer_email: req.user.email,
                order_items: [{ name: 'Jadibot Pro 30 hari', price: price.amount, quantity: 1 }],
                callback_url: `${BASE_URL}/webhook/payment`,
                return_url: `${BASE_URL}/dashboard`
            };
            const sign2 = crypto.createHmac('sha256', TRIPAY_API_KEY)
                .update(payload.merchant_ref + String(payload.amount))
                .digest('hex');
            const r = await fetch(`${TRIPAY_BASE}/transaction/create`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${TRIPAY_API_KEY}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...payload, signature: sign2 })
            });
            const j = await r.json();
            if (!r.ok || j.success === false) throw new Error(j.message || 'Tripay gagal membuat tagihan');
            qrImage = j.data?.qr_url || null;
            paymentUrl = j.data?.checkout_url || null;
        } catch (err) {
            console.error('[checkout] tripay gagal:', err?.message || err);
            return res.status(502).json({ error: 'payment gateway gagal membuat tagihan, coba lagi' });
        }
    } // tanpa TRIPAY_API_KEY -> mode sandbox (dipertahankan sesuai aturan main)

    await insertInvoice({ id: invoiceId, userId: req.user.id, botId, plan: 'pro', amount: price.amount, qrImage, paymentUrl });
    res.json({
        amount: price.amount,
        invoice_id: invoiceId,
        ...(qrImage ? { qr_image: qrImage } : {}),
        ...(paymentUrl ? { payment_url: paymentUrl } : {}),
        ...(TRIPAY_API_KEY ? {} : { sandbox: true })
    });
});

// ── Webhook pembayaran (idempotent lintas instance) ──────
const webhookSecret = () => env('WEBHOOK_SECRET') || SESSION_SECRET;

app.post('/webhook/payment', async (req, res) => {
    let body;
    try {
        const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '{}');
        body = JSON.parse(raw.toString('utf8') || '{}');
    } catch {
        return res.status(400).json({ error: 'body bukan JSON' });
    }

    const invoiceId = body.merchant_ref || body.invoice_id;
    const status = body.status;
    if (!invoiceId) return res.status(400).json({ error: 'merchant_ref kosong' });

    const inv = await getInvoice(invoiceId);
    if (!inv) return res.status(404).json({ error: 'invoice tidak ditemukan' });

    if (TRIPAY_API_KEY) {
        const expected = crypto.createHmac('sha256', TRIPAY_API_KEY)
            .update(String(invoiceId) + String(inv.amount) + String(status))
            .digest('hex');
        const given = req.headers['x-callback-signature'];
        if (given !== expected) return res.status(401).json({ error: 'signature tidak valid' });
    } else {
        const expected = crypto.createHmac('sha256', webhookSecret()).update(String(invoiceId)).digest('hex');
        const given = req.headers['x-sandbox-signature'];
        if (given !== expected) return res.status(401).json({ error: 'signature sandbox tidak valid' });
    }

    if (inv.status === 'paid') return res.json({ ok: true, idempotent: true });

    if (status === 'PAID') {
        // race-safe: hanya satu instance yang berhasil pending->paid
        const won = await markInvoicePaid(invoiceId, new Date().toISOString());
        if (won) {
            const price = PLAN_PRICE[inv.plan] || PLAN_PRICE.pro;
            const expiresAt = new Date(Date.now() + price.days * 864e5).toISOString();
            try {
                await bot.setPlan(inv.bot_id, { plan: inv.plan, expires_at: expiresAt });
                await bot.restartBot(inv.bot_id);
            } catch (err) {
                console.error('[webhook] gagal set plan/restart di bot service:', err?.message || err);
            }
        } else {
            return res.json({ ok: true, idempotent: true });
        }
    } else if (status === 'EXPIRED' || status === 'FAILED') {
        await markInvoiceFailed(invoiceId);
    }
    res.json({ ok: true });
});

// ── Cron Vercel (terlindungi secret) ──────────────────────
// Penjadwal masa aktif tetap DI BOT (jalan tiap jam). Endpoint ini hanya
// untuk sinkronisasi ringan berkala kalau mau dipasang (opsional).
app.post('/api/cron/sync', async (req, res) => {
    if (!CRON_SECRET) return res.status(404).json({ error: 'cron tidak dikonfigurasi' });
    const auth = req.headers.authorization || '';
    if (auth !== `Bearer ${CRON_SECRET}`) return res.status(401).json({ error: 'unauthorized' });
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

app.use((req, res, next) => {
    res.setHeader('Content-Security-Policy',
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
});
app.use(express.static(PUBLIC, { extensions: ['html'] }));

app.use((req, res) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/internal')) {
        return res.status(404).json({ error: 'endpoint tidak ditemukan' });
    }
    res.status(404).sendFile(path.join(PUBLIC, '404.html'));
});

export default app;
