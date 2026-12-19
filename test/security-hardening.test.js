// Test pengerasan keamanan Fase 1: S-03 (rate limit fail-closed + fallback
// in-memory), S-04 (export HMAC), S-08 (cookie __Host-, TTL 2 hari, versi sesi).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';

import { createFakeMongo } from './fake-mongo.mjs';
import { hashPassword } from '../lib/admin-auth.js';

// CATATAN: WEB_DEV_INSECURE_COOKIE sengaja TIDAK diset -> mode Secure aktif ->
// nama cookie sesi harus __Host-neyhra_session (S-08).
delete process.env.WEB_DEV_INSECURE_COOKIE;

const fake = createFakeMongo(new Map());
// S-03: simulasikan Atlas bermasalah — koleksi rate_buckets melempar.
const rawDb = fake.db();
const origColl = rawDb.collection;
rawDb.collection = name => {
    const coll = origColl(name);
    if (name === 'rate_buckets') {
        return { ...coll, findOneAndUpdate: async () => { throw new Error('Atlas down (simulasi)'); } };
    }
    return coll;
};

const SECRET = 'test-session-secret';
process.env.SESSION_SECRET = SECRET;
process.env.INTERNAL_KEY = 'test-internal-key';
process.env.BOT_INTERNAL_URL = 'http://127.0.0.1:1'; // bot tidak terjangkau
process.env.MONGODB_URI ||= 'mongodb://test-local';
process.env.ADMIN_USERNAME = 'boss';
process.env.ADMIN_PASSWORD_HASH = hashPassword('password-admin-panjang');
process.env.ADMIN_WA_NUMBER = '+6281234567890';
delete process.env.ADMIN_PASSWORD;

const store = await import('../lib/store.js');
store.setMongoClientForTests(fake);
const { default: app } = await import('../app.js');

let webServer, WEB;
before(async () => {
    webServer = http.createServer(app);
    await new Promise(r => webServer.listen(0, r));
    WEB = `http://127.0.0.1:${webServer.address().port}`;
    await store.upsertUser({ id: 'u1', email: 'budi@example.com', name: 'Budi', picture: null });
    await store.insertBot({ id: 'b1', ownerUserId: 'u1', name: 'Bot', number: '6281111111111', prefixes: '["."]', ownerNumber: '6289999999999', plan: 'pro' });
});
after(() => { webServer.close(); });

const sign = p => crypto.createHmac('sha256', SECRET).update(p).digest('base64url');
// nama cookie sesi mengikuti mode Secure (S-08): __Host-neyhra_session
const SESS = '__Host-neyhra_session';
const userCookie = (uid, sv = 0, ttlMs = 3600_000) => {
    const payload = Buffer.from(JSON.stringify({ uid, sv, exp: Date.now() + ttlMs })).toString('base64url');
    return `${SESS}=${payload}.${sign(payload)}; neyhra_csrf=csrf-token-0123456789abcdef`;
};
const csrfOf = cookie => ({ 'x-csrf-token': /neyhra_csrf=([^;]+)/.exec(cookie || '')?.[1] ?? 'x' });
const req = async (method, path, { cookie, body, headers = {} } = {}) => {
    const r = await fetch(`${WEB}${path}`, {
        method,
        headers: {
            ...(cookie ? { Cookie: cookie } : {}),
            ...(body ? { 'Content-Type': 'application/json', ...csrfOf(cookie) } : {}),
            ...headers
        },
        ...(body ? { body: JSON.stringify(body) } : {})
    });
    return { status: r.status, json: await r.json().catch(() => null), headers: r.headers };
};

// ── S-08: cookie __Host- + TTL 2 hari + pencabutan ──
test('S-08: cookie sesi memakai prefix __Host- di mode Secure', async () => {
    const r = await req('POST', '/api/me/wa/request', { cookie: userCookie('u1'), body: { phone: '628123456789' }, headers: { 'x-bot': '1' } });
    // cukup pastikan middleware sesi membaca nama __Host- (401/429/2xx bukan 500)
    assert.ok([200, 401, 429, 502].includes(r.status));
    // bukti nama cookie benar: cookie lama bernama neyhra_session TIDAK dikenali
    const payload = Buffer.from(JSON.stringify({ uid: 'u1', sv: 0, exp: Date.now() + 3600_000 })).toString('base64url');
    const oldName = `neyhra_session=${payload}.${sign(payload)}`;
    const r2 = await req('GET', '/api/me', { cookie: oldName });
    assert.equal(r2.status, 401, 'cookie bernama lama harus ditolak (nama kini __Host-)');
    const r3 = await req('GET', '/api/me', { cookie: userCookie('u1') });
    assert.equal(r3.status, 200, 'cookie __Host- dikenali');
});

test('S-08: TTL sesi 2 hari (Max-Age=172800) di Set-Cookie', async () => {
    // Set-Cookie dari silent refresh: sesi tersisa < setengah TTL
    const ttl = 2 * 864e5;
    const r = await req('GET', '/api/me', { cookie: userCookie('u1', 0, ttl / 2 - 1000) });
    assert.equal(r.status, 200);
    const setCookie = (r.headers.getSetCookie?.() || []).join('\n');
    assert.match(setCookie, /__Host-neyhra_session=/, 'silent refresh mengeluarkan cookie baru');
    assert.match(setCookie, /Max-Age=172800/, 'TTL 2 hari');
});

test('S-08: logout-all mencabut SEMUA sesi (versi sesi naik)', async () => {
    const before = await req('GET', '/api/me', { cookie: userCookie('u1') });
    assert.equal(before.status, 200);
    const out = await req('POST', '/api/me/logout-all', { cookie: userCookie('u1'), body: {} });
    assert.equal(out.status, 200);
    assert.equal(out.json.ok, true);
    // cookie lama (sv 0) langsung gugur di semua "perangkat"
    assert.equal((await req('GET', '/api/me', { cookie: userCookie('u1') })).status, 401);
    assert.equal((await req('GET', '/api/me', { cookie: userCookie('u1', 1) })).status, 200, 'cookie sv baru diterima');
});

// ── S-03: fail-closed + fallback in-memory ──
test('S-03: Mongo mati -> login admin tetap dibatasi (fallback in-memory), 403/401 bukan bebas', async () => {
    // rate_buckets sengaja melempar; login salah tidak boleh lewat tanpa batas.
    // limit 8/15 menit; 9 percobaan ke atas harus 429.
    let last = 0;
    for (let i = 0; i < 9; i++) {
        const r = await req('POST', '/api/admin/login', { body: { username: 'boss', password: 'salah-total-' + i }, headers: { 'x-csrf-token': 'x' } });
        last = r.status;
        assert.ok([401, 429, 503].includes(r.status), `percobaan ${i + 1}: ${r.status}`);
        if (i === 7) assert.equal(r.status, 401, '8 pertama lolos lewat fallback');
    }
    assert.equal(last, 429, 'percobaan ke-9 ditolak meski Mongo mati');
});

test('S-03: endpoint biasa tetap fail-open saat Mongo mati (checkout lewat limiter)', async () => {
    // limiter checkout melempar -> fail-open -> request lanjut (401 krn tanpa cookie),
    // TIDAK 429: kegagalan infra tidak memblokir pengguna biasa.
    for (let i = 0; i < 12; i++) {
        // tanpa cookie sesi: lolos limiter lalu ditolak handler (401/403 CSRF) —
        // pokoknya BUKAN 429: kegagalan Atlas tidak memblokir pengguna biasa.
        const r = await req('POST', '/api/pro/checkout', { body: { bot_id: 'b1' }, headers: { 'x-csrf-token': 'x' } });
        assert.ok([401, 403].includes(r.status), `permintaan ${i + 1} harus lanjut ke handler, bukan 429 (dapat ${r.status})`);
    }
});

// ── S-04: export terlindungi HMAC ──
const signExport = (ts, path = '/api/internal/bots/export', method = 'GET') => {
    const bodyHash = crypto.createHash('sha256').update('').digest('hex');
    return crypto.createHmac('sha256', 'test-internal-key')
        .update(`${ts}${method}${path}${bodyHash}`).digest('hex');
};

test('S-04: GET /api/internal/bots/export — signature benar -> daftar bot', async () => {
    const ts = String(Date.now());
    const r = await req('GET', '/api/internal/bots/export', { headers: { 'x-timestamp': ts, 'x-signature': signExport(ts) } });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.ok(r.json.bots.length >= 1);
    const b = r.json.bots.find(x => x.id === 'b1');
    assert.ok(b);
    assert.equal(b.plan, 'pro'); // dokumen mentah Mongo untuk skrip restore
    assert.equal(typeof b.prefixes, typeof '["."]', 'bentuk asli tersimpan (string JSON) tetap dikirim utuh');
});

test('S-04: signature salah / tanpa header -> 401', async () => {
    const ts = String(Date.now());
    const bad = await req('GET', '/api/internal/bots/export', { headers: { 'x-timestamp': ts, 'x-signature': 'deadbeef'.repeat(8) } });
    assert.equal(bad.status, 401);
    const none = await req('GET', '/api/internal/bots/export');
    assert.equal(none.status, 401);
    const stale = await req('GET', '/api/internal/bots/export', { headers: { 'x-timestamp': String(Date.now() - 10 * 60_000), 'x-signature': signExport(String(Date.now() - 10 * 60_000)) } });
    assert.equal(stale.status, 401, 'timestamp basi >5 menit ditolak');
});
