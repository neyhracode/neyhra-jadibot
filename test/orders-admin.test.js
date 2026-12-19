// Alur pembayaran manual + admin, lewat app Express sungguhan (web/app.js) dengan
// fake Mongo in-memory dan bot service palsu (HTTP lokal). Tanpa jaringan eksternal.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';

import { createFakeMongo } from './fake-mongo.mjs';
import { hashPassword } from '../lib/admin-auth.js';

// ── bot service palsu ──
const bots = new Map(); // id -> { plan, expires_at }
const calls = [];       // { method, path, body }
let failPlan = false;
const botServer = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    const m = req.url.match(/^\/internal\/bots\/([^/]+)(\/plan|\/restart)?$/);
    const send = (code, o) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
    // T-01: agregat ringan untuk /api/admin/bots (satu panggilan, bukan N+1)
    if (req.url === '/internal/bots/summary' && req.method === 'GET') {
        calls.push({ method: req.method, path: req.url, body });
        return send(200, {
            bots: [...bots.entries()].map(([id, b]) => ({
                id, name: b.name || id, number: b.number || null,
                plan: b.plan, expires_at: b.expires_at, status: 'connected'
            }))
        });
    }
    if (!m || !bots.has(m[1])) return send(404, { error: 'bot tidak ada' });
    calls.push({ method: req.method, path: req.url, body });
    if (req.method === 'GET' && !m[2]) return send(200, { id: m[1], ...bots.get(m[1]) });
    if (m[2] === '/plan') {
        if (failPlan) return send(502, { error: 'bot mati' });
        Object.assign(bots.get(m[1]), { plan: body.plan, expires_at: body.expires_at });
        return send(200, { ok: true });
    }
    if (m[2] === '/restart') return send(200, { ok: true });
    send(404, {});
});
await new Promise(r => botServer.listen(0, r));

const fake = createFakeMongo(new Map());
const SECRET = 'test-session-secret';
const ADMIN_PW = 'password-admin-panjang';

process.env.SESSION_SECRET = SECRET;
process.env.INTERNAL_KEY = 'test-internal-key';
process.env.BOT_INTERNAL_URL = `http://127.0.0.1:${botServer.address().port}`;
process.env.ADMIN_WA_NUMBER = '+62 812-3456-7890';
process.env.PAYMENT_INFO = 'DANA 0812 a.n. Admin';
process.env.WEB_DEV_INSECURE_COOKIE = '1';
// app.js menolak semua request saat env wajib kosong; Mongo asli tidak
// dipakai (fake client disuntik di bawah), cukup nilai apa pun.
process.env.MONGODB_URI ||= 'mongodb://test-local';
delete process.env.ADMIN_USERNAME;
delete process.env.ADMIN_PASSWORD_HASH;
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
    await store.upsertUser({ id: 'u2', email: 'sari@example.com', name: 'Sari', picture: null });
    await store.insertBot({ id: 'b1', ownerUserId: 'u1', name: 'Bot Budi', number: '6281111111111' });
    await store.insertBot({ id: 'b2', ownerUserId: 'u1', name: 'Bot Dua', number: '6281111111112' });
    await store.insertBot({ id: 'b3', ownerUserId: 'u2', name: 'Bot Sari', number: '6282222222222' });
    for (const id of ['b1', 'b2', 'b3']) bots.set(id, { plan: 'free', expires_at: null });
});
after(() => { webServer.close(); botServer.close(); });

// ── helper ──
const sign = p => crypto.createHmac('sha256', SECRET).update(p).digest('base64url');
const userCookie = uid => {
    const payload = Buffer.from(JSON.stringify({ uid, exp: Date.now() + 3600_000 })).toString('base64url');
    return `neyhra_session=${payload}.${sign(payload)}; neyhra_csrf=csrf-token-0123456789abcdef`;
};
// double-submit: header harus sama dengan cookie neyhra_csrf yang ikut dikirim
const csrfOf = cookie => ({ 'x-csrf-token': /neyhra_csrf=([^;]+)/.exec(cookie || '')?.[1] ?? 'tanpa-cookie-csrf-0123456789' });

const req = async (method, path, { cookie, body, csrf = true } = {}) => {
    const r = await fetch(`${WEB}${path}`, {
        method,
        headers: {
            ...(cookie ? { Cookie: cookie } : {}),
            ...(body ? { 'Content-Type': 'application/json' } : {}),
            ...(csrf && method !== 'GET' ? csrfOf(cookie) : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {})
    });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch { /* bukan JSON */ }
    return { status: r.status, json, headers: r.headers };
};

let adminCookie;
const adminLogin = async (username, password) => {
    const r = await req('POST', '/api/admin/login', { body: { username, password }, csrf: false });
    if (r.status === 200) {
        adminCookie = r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
    }
    return r;
};

// ── admin: login dari env ──
test('admin: belum dikonfigurasi -> 503, endpoint admin 401', async () => {
    assert.equal((await adminLogin('admin', 'apa saja')).status, 503);
    assert.equal((await req('GET', '/api/admin/orders')).status, 401);
});

test('admin: login hash env, salah ditolak, sesi cookie HttpOnly', async () => {
    process.env.ADMIN_USERNAME = 'boss';
    process.env.ADMIN_PASSWORD_HASH = hashPassword(ADMIN_PW);
    assert.equal((await adminLogin('boss', 'salah-salah-salah')).status, 401);
    assert.equal((await adminLogin('bukan-boss', ADMIN_PW)).status, 401);
    const ok = await adminLogin('boss', ADMIN_PW);
    assert.equal(ok.status, 200);
    const setCookie = ok.headers.getSetCookie().join('\n');
    assert.match(setCookie, /neyhra_admin=[^;]+;.*HttpOnly/);
    assert.equal((await req('GET', '/api/admin/me', { cookie: adminCookie })).json.username, 'boss');
});

test('admin: sesi user biasa BUKAN admin', async () => {
    assert.equal((await req('GET', '/api/admin/orders', { cookie: userCookie('u1') })).status, 401);
});

test('admin: ganti password di env menggugurkan sesi lama', async () => {
    const old = process.env.ADMIN_PASSWORD_HASH;
    process.env.ADMIN_PASSWORD_HASH = hashPassword('password-baru-panjang');
    assert.equal((await req('GET', '/api/admin/me', { cookie: adminCookie })).status, 401);
    process.env.ADMIN_PASSWORD_HASH = old;
    assert.equal((await req('GET', '/api/admin/me', { cookie: adminCookie })).status, 200);
});

test('admin: S-09 — password polos DITOLAK, hash wajib', async () => {
    const h = process.env.ADMIN_PASSWORD_HASH;
    delete process.env.ADMIN_PASSWORD_HASH;
    process.env.ADMIN_PASSWORD = 'polos-polos-1234';
    // tanpa hash: login admin tidak tersedia (503), bukan menerima plaintext
    assert.equal((await adminLogin('boss', 'polos-polos-1234')).status, 503);
    delete process.env.ADMIN_PASSWORD;
    process.env.ADMIN_PASSWORD_HASH = h;
    assert.equal((await adminLogin('boss', ADMIN_PW)).status, 200);
});

// ── user: order ──
let order1;
test('checkout: butuh login & CSRF', async () => {
    assert.equal((await req('POST', '/api/pro/checkout', { cookie: 'neyhra_csrf=csrf-token-0123456789abcdef', body: { bot_id: 'b1' } })).status, 401);
    assert.equal((await req('POST', '/api/pro/checkout', { cookie: userCookie('u1'), body: { bot_id: 'b1' }, csrf: false })).status, 403);
});

test('checkout: bot milik orang lain -> 404', async () => {
    assert.equal((await req('POST', '/api/pro/checkout', { cookie: userCookie('u1'), body: { bot_id: 'b3' } })).status, 404);
});

test('checkout: buat order pending + link WhatsApp berformat', async () => {
    const r = await req('POST', '/api/pro/checkout', { cookie: userCookie('u1'), body: { bot_id: 'b1' } });
    assert.equal(r.status, 200);
    order1 = r.json;
    assert.match(order1.code, /^NB-[A-Z2-9]{6}$/);
    assert.equal(order1.status, 'pending');
    assert.equal(order1.amount, 10000);
    assert.equal(order1.existing, false);
    assert.equal(order1.payment_info, 'DANA 0812 a.n. Admin');
    assert.ok(order1.wa_url.startsWith('https://wa.me/6281234567890?text='));
    const text = decodeURIComponent(order1.wa_url.split('?text=')[1]);
    for (const part of [order1.code, 'Jadibot Pro', 'Bot Budi (6281111111111)', 'budi@example.com', 'Rp10.000']) {
        assert.ok(text.includes(part), `pesan WA memuat "${part}"`);
    }
});

test('checkout: klik ulang memakai order pending yang sama', async () => {
    const r = await req('POST', '/api/pro/checkout', { cookie: userCookie('u1'), body: { bot_id: 'b1' } });
    assert.equal(r.json.id, order1.id);
    assert.equal(r.json.existing, true);
});

test('GET /api/orders: hanya milik sendiri', async () => {
    const mine = await req('GET', '/api/orders', { cookie: userCookie('u1') });
    assert.equal(mine.json.orders.length, 1);
    assert.equal((await req('GET', '/api/orders', { cookie: userCookie('u2') })).json.orders.length, 0);
});

// ── admin: ACC ──
test('admin list: order pending tampil lengkap dengan data user & bot', async () => {
    const r = await req('GET', '/api/admin/orders?status=pending', { cookie: adminCookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.counts.pending, 1);
    const o = r.json.orders[0];
    assert.equal(o.code, order1.code);
    assert.equal(o.user_email, 'budi@example.com');
    assert.equal(o.bot_name, 'Bot Budi');
});

test('approve: perlu CSRF; sukses memasang paket di bot + restart; ulang = idempotent', async () => {
    const path = `/api/admin/orders/${order1.id}/approve`;
    assert.equal((await req('POST', path, { cookie: adminCookie, csrf: false })).status, 403);

    calls.length = 0;
    const r = await req('POST', path, { cookie: adminCookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.order.status, 'approved');
    assert.ok(r.json.order.activated_at);
    const plan = calls.find(c => c.method === 'PUT' && c.path.endsWith('/plan'));
    assert.equal(plan.body.plan, 'pro');
    const days = (Date.parse(plan.body.expires_at) - Date.now()) / 864e5;
    assert.ok(days > 29.9 && days <= 30.01, `masa aktif ~30 hari (dapat ${days})`);
    assert.ok(calls.some(c => c.path.endsWith('/restart')));
    assert.equal(bots.get('b1').plan, 'pro');

    calls.length = 0;
    const again = await req('POST', path, { cookie: adminCookie });
    assert.equal(again.json.idempotent, true);
    assert.equal(calls.filter(c => c.path.endsWith('/plan')).length, 0, 'tidak memasang paket dua kali');

    // user melihat statusnya
    const mine = await req('GET', '/api/orders', { cookie: userCookie('u1') });
    assert.equal(mine.json.orders[0].status, 'approved');
    assert.equal(mine.json.orders[0].wa_url, null);
});

test('approve: bot mati -> 502, order tersimpan; coba lagi tidak menggeser tanggal', async () => {
    const created = (await req('POST', '/api/pro/checkout', { cookie: userCookie('u1'), body: { bot_id: 'b2' } })).json;
    failPlan = true;
    const path = `/api/admin/orders/${created.id}/approve`;
    const bad = await req('POST', path, { cookie: adminCookie });
    assert.equal(bad.status, 502);
    const stuck = await store.getOrder(created.id);
    assert.equal(stuck.status, 'approved');
    assert.equal(stuck.activated_at, null);

    failPlan = false;
    await new Promise(r => setTimeout(r, 20));
    const ok = await req('POST', path, { cookie: adminCookie });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.order.expires_at, stuck.expires_at, 'expires_at tetap sama setelah retry');
    assert.equal(bots.get('b2').plan, 'pro');
});

test('approve: perpanjangan menyambung dari masa aktif yang tersisa', async () => {
    const left = new Date(Date.now() + 10 * 864e5).toISOString();
    bots.set('b1', { plan: 'pro', expires_at: left });
    const created = (await req('POST', '/api/pro/checkout', { cookie: userCookie('u1'), body: { bot_id: 'b1' } })).json;
    const r = await req('POST', `/api/admin/orders/${created.id}/approve`, { cookie: adminCookie });
    const days = (Date.parse(r.json.order.expires_at) - Date.now()) / 864e5;
    assert.ok(days > 39.9 && days < 40.1, `10 hari sisa + 30 = ~40 (dapat ${days})`);
});

// ── admin: tolak ──
test('reject: simpan alasan, tidak menyentuh bot, tidak bisa di-ACC setelahnya', async () => {
    const created = (await req('POST', '/api/pro/checkout', { cookie: userCookie('u2'), body: { bot_id: 'b3' } })).json;
    calls.length = 0;
    const r = await req('POST', `/api/admin/orders/${created.id}/reject`, { cookie: adminCookie, body: { note: 'bukti belum masuk' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.order.status, 'rejected');
    assert.equal(calls.length, 0);
    assert.equal((await req('POST', `/api/admin/orders/${created.id}/approve`, { cookie: adminCookie })).status, 409);
    assert.equal((await req('POST', `/api/admin/orders/${created.id}/reject`, { cookie: adminCookie })).status, 409);
    const mine = await req('GET', '/api/orders', { cookie: userCookie('u2') });
    assert.equal(mine.json.orders[0].note, 'bukti belum masuk');
    assert.equal(bots.get('b3').plan, 'free');
});

test('approve/reject: id tidak ada -> 404; tanpa admin -> 401', async () => {
    assert.equal((await req('POST', '/api/admin/orders/ord_nope/approve', { cookie: adminCookie })).status, 404);
    assert.equal((await req('POST', '/api/admin/orders/ord_nope/approve', { cookie: userCookie('u1') })).status, 401);
});

test('checkout: nomor admin dari env dipakai di link (spasi, + dibuang)', async () => {
    const r = await req('POST', '/api/pro/checkout', { cookie: userCookie('u2'), body: { bot_id: 'b3' } });
    assert.ok(r.json.wa_url.includes('wa.me/6281234567890'));
});

// ── admin: atur paket bot langsung (tanpa order) ──
test('admin bots: butuh admin; daftar bisa dicari; paket live dari bot service', async () => {
    assert.equal((await req('GET', '/api/admin/bots')).status, 401);
    const all = await req('GET', '/api/admin/bots', { cookie: adminCookie });
    assert.equal(all.status, 200);
    assert.ok(all.json.bots.length >= 3);
    const q = await req('GET', '/api/admin/bots?q=sari', { cookie: adminCookie });
    assert.deepEqual(q.json.bots.map(b => b.id), ['b3']);
});

test('admin set paket: vip 30 hari tanpa order; tanpa batas; free; validasi', async () => {
    const path = '/api/admin/bots/b2/plan';
    assert.equal((await req('POST', path, { body: { plan: 'vip', days: 30 }, cookie: adminCookie, csrf: false })).status, 403);
    assert.equal((await req('POST', path, { body: { plan: 'dewa' }, cookie: adminCookie })).status, 400);
    assert.equal((await req('POST', path, { body: { plan: 'vip', days: 99999 }, cookie: adminCookie })).status, 400);
    assert.equal((await req('POST', '/api/admin/bots/nope/plan', { body: { plan: 'vip' }, cookie: adminCookie })).status, 404);

    calls.length = 0;
    const r = await req('POST', path, { body: { plan: 'vip', days: 30 }, cookie: adminCookie });
    assert.equal(r.status, 200);
    assert.equal(bots.get('b2').plan, 'vip');
    const days = (Date.parse(bots.get('b2').expires_at) - Date.now()) / 864e5;
    assert.ok(days > 29.9 && days <= 30.01);
    assert.ok(calls.some(c => c.path.endsWith('/restart')));
    assert.equal((await store.getBot('b2')).plan, 'vip');
    assert.equal((await req('GET', '/api/admin/orders', { cookie: adminCookie })).json.counts.pending >= 0, true);

    await req('POST', path, { body: { plan: 'vvip', days: 0 }, cookie: adminCookie });
    assert.equal(bots.get('b2').plan, 'vvip');
    assert.equal(bots.get('b2').expires_at, null);

    await req('POST', path, { body: { plan: 'free', days: 30 }, cookie: adminCookie });
    assert.equal(bots.get('b2').plan, 'free');
    assert.equal(bots.get('b2').expires_at, null);
});

test('admin set paket: bot mati -> 502 dan mirror tidak berubah', async () => {
    failPlan = true;
    const r = await req('POST', '/api/admin/bots/b3/plan', { body: { plan: 'vip', days: 30 }, cookie: adminCookie });
    failPlan = false;
    assert.equal(r.status, 502);
    assert.notEqual((await store.getBot('b3')).plan, 'vip');
});
