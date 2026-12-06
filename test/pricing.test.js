// Harga & promo: fungsi murni lib/pricing.js + endpoint /api/pricing (publik),
// /api/admin/pricing (admin, validasi + dorong ke bot), dan efeknya ke checkout.
// Alur sama dengan orders-admin.test.js: fake Mongo + bot service palsu.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';

import { createFakeMongo } from './fake-mongo.mjs';
import { hashPassword } from '../lib/admin-auth.js';
import {
    DEFAULT_PRICING, sanitizePricing, effectivePrice, promoActive, PLAN_KEYS
} from '../lib/pricing.js';

// ── bot service palsu (merekam panggilan /internal/pricing) ──
const bots = new Map();
const calls = [];
let failPricing = false;
const botServer = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    const send = (code, o) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
    if (req.url === '/internal/pricing' && req.method === 'PUT') {
        calls.push({ path: req.url, body });
        if (failPricing) return send(502, { error: 'bot mati' });
        return send(200, { ok: true, pricing: body?.plans, updated_at: new Date().toISOString(), updated_by: body?.updated_by });
    }
    const m = req.url.match(/^\/internal\/bots\/([^/]+)(\/plan|\/restart)?$/);
    if (!m || !bots.has(m[1])) return send(404, { error: 'bot tidak ada' });
    calls.push({ method: req.method, path: req.url, body });
    if (req.method === 'GET' && !m[2]) return send(200, { id: m[1], ...bots.get(m[1]) });
    if (m[2] === '/plan') {
        Object.assign(bots.get(m[1]), { plan: body.plan, expires_at: body.expires_at });
        return send(200, { ok: true });
    }
    if (m[2] === '/restart') return send(200, { ok: true });
    send(404, {});
});
await new Promise(r => botServer.listen(0, r));

const fake = createFakeMongo(new Map());
process.env.SESSION_SECRET = 'test-session-secret';
process.env.INTERNAL_KEY = 'test-internal-key';
process.env.BOT_INTERNAL_URL = `http://127.0.0.1:${botServer.address().port}`;
process.env.ADMIN_WA_NUMBER = '+62 812-3456-7890';
process.env.ADMIN_USERNAME = 'boss';
process.env.ADMIN_PASSWORD_HASH = hashPassword('password-admin-panjang');
process.env.WEB_DEV_INSECURE_COOKIE = '1';
// app.js menolak semua request saat env wajib kosong; Mongo asli tidak
// dipakai (fake client disuntik di bawah), cukup nilai apa pun.
process.env.MONGODB_URI ||= 'mongodb://test-local';

const store = await import('../lib/store.js');
store.setMongoClientForTests(fake);
const { default: app } = await import('../app.js');

let webServer, WEB, adminCookie;
// SATU before (hook before node:test bisa berjalan paralel kalau ada dua):
// nyalakan server dulu, baru login admin.
before(async () => {
    webServer = http.createServer(app);
    await new Promise(r => webServer.listen(0, r));
    WEB = `http://127.0.0.1:${webServer.address().port}`;
    await store.upsertUser({ id: 'u1', email: 'budi@example.com', name: 'Budi', picture: null });
    await store.insertBot({ id: 'b1', ownerUserId: 'u1', name: 'Bot Budi', number: '6281111111111' });
    bots.set('b1', { plan: 'free', expires_at: null });
    const r = await req('POST', '/api/admin/login', { body: { username: 'boss', password: 'password-admin-panjang' }, csrf: false });
    assert.equal(r.status, 200);
    adminCookie = r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
});
after(() => { webServer.close(); botServer.close(); });

const sign = p => crypto.createHmac('sha256', process.env.SESSION_SECRET).update(p).digest('base64url');
const mkUserCookie = () => {
    const payload = Buffer.from(JSON.stringify({ uid: 'u1', exp: Date.now() + 3600_000 })).toString('base64url');
    return `neyhra_session=${payload}.${sign(payload)}; neyhra_csrf=csrf-token-0123456789abcdef`;
};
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

// ── fungsi murni ──
test('pricing murni: default utuh, sanitize membuang nilai tak valid', () => {
    const clean = sanitizePricing(null);
    assert.deepEqual(Object.keys(clean).sort(), PLAN_KEYS.slice().sort());
    assert.equal(clean.pro.amount, 10000);
    assert.equal(clean.premium3.months, 3);

    const weird = sanitizePricing({ pro: { amount: -5, days: 0, promo: { price: 99999 } } });
    assert.equal(weird.pro.amount, 10000); // negatif -> default
    assert.equal(weird.pro.days, 30);
    assert.equal(weird.pro.promo, null);   // promo >= amount dibuang

    const partial = sanitizePricing({ vip: { amount: 25000, days: 45, promo: { price: 20000, label: 'PROMO' } } });
    assert.equal(partial.vip.amount, 25000);
    assert.equal(partial.vip.days, 45);
    assert.equal(partial.vip.promo.price, 20000);
    assert.equal(partial.pro.amount, 10000); // plan absen -> default
});

test('pricing murni: promoActive + batas akhir hari + effectivePrice', () => {
    const until = new Date(Date.now() + 864e5).toISOString();
    assert.equal(promoActive({ price: 1000, until }), true);
    assert.equal(promoActive({ price: 1000, until: new Date(Date.now() - 1000).toISOString() }), false);
    assert.equal(promoActive({ price: 1000 }), true);

    // tanggal polos berlaku sampai HABIS hari itu
    const day = new Date().toISOString().slice(0, 10);
    const p = sanitizePricing({ pro: { amount: 10000, promo: { price: 8000, until: day } } });
    assert.ok(promoActive(p.pro.promo), 'promo tanggal hari ini masih aktif sampai malam');

    const eff = effectivePrice(p.pro);
    assert.equal(eff.amount, 8000);
    assert.equal(eff.base, 10000);
    assert.equal(eff.days, 30);
    assert.equal(effectivePrice(DEFAULT_PRICING.pro).amount, 10000);
});

// ── endpoint ──
test('GET /api/pricing: publik, default saat belum diatur', async () => {
    const r = await req('GET', '/api/pricing');
    assert.equal(r.status, 200);
    assert.equal(r.json.plans.pro.amount, 10000);
    assert.equal(r.json.plans.pro.promo, null);
    assert.equal(r.json.plans.premium12.amount, 155000);
});

test('admin pricing: butuh admin; PUT validasi jelas', async () => {
    assert.equal((await req('GET', '/api/admin/pricing')).status, 401);
    assert.equal((await req('GET', '/api/admin/pricing', { cookie: mkUserCookie() })).status, 401);

    const noBody = await req('PUT', '/api/admin/pricing', { cookie: adminCookie, body: {} });
    assert.equal(noBody.status, 400);

    const badPromo = await req('PUT', '/api/admin/pricing', { cookie: adminCookie, body: { plans: { pro: { amount: 10000, promo: { price: 10000 } } } } });
    assert.equal(badPromo.status, 400);
    assert.match(badPromo.json.error, /harus di bawah harga normal/);

    const badDays = await req('PUT', '/api/admin/pricing', { cookie: adminCookie, body: { plans: { vip: { amount: 19000, days: 99999 } } } });
    assert.equal(badDays.status, 400);
    assert.match(badDays.json.error, /durasi/);
});

test('admin pricing: simpan + dorong ke bot; GET menunjukkan hasilnya', async () => {
    calls.length = 0;
    const r = await req('PUT', '/api/admin/pricing', { cookie: adminCookie, body: { plans: {
        pro: { amount: 12000, days: 7, promo: { price: 9000, label: 'PROMO RAMADHAN' } },
        vip: { amount: 22000 }
    } } });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.bot_synced, true);
    assert.equal(r.json.updated_by, 'boss');

    const pushed = calls.find(c => c.path === '/internal/pricing');
    assert.ok(pushed, 'harga didorong ke bot');
    assert.equal(pushed.body.plans.pro.promo.price, 9000);
    assert.equal(pushed.body.plans.vip.amount, 22000);
    assert.equal(pushed.body.plans.pro.amount, 12000);
    assert.equal(pushed.body.updated_by, 'boss');

    const pub = await req('GET', '/api/pricing');
    assert.equal(pub.json.plans.pro.amount, 9000);        // harga efektif
    assert.equal(pub.json.plans.pro.base, 12000);         // harga normal (dicoret)
    assert.equal(pub.json.plans.pro.promo.label, 'PROMO RAMADHAN');
    assert.equal(pub.json.plans.pro.days, 7);
    assert.equal(pub.json.plans.vip.amount, 22000);
    assert.equal(pub.json.plans.vvip.amount, 30000);      // tidak dikirim -> tetap

    const adm = await req('GET', '/api/admin/pricing', { cookie: adminCookie });
    assert.equal(adm.json.plans.pro.amount, 12000); // admin lihat harga normal + promo
    assert.equal(adm.json.updated_by, 'boss');
});

test('checkout: order memakai harga promo + snapshot base/days', async () => {
    const r = await req('POST', '/api/pro/checkout', { cookie: mkUserCookie(), body: { bot_id: 'b1' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.amount, 9000);
    assert.equal(r.json.base_amount, 12000);
    assert.equal(r.json.days, 7);
    assert.equal(r.json.promo_label, 'PROMO RAMADHAN');
    const text = decodeURIComponent(r.json.wa_url.split('?text=')[1]);
    assert.ok(text.includes('Rp9.000'), 'nominal promo');
    assert.ok(text.includes('harga promo, normal Rp12.000'));
    assert.ok(text.includes('Jadibot Pro (7 hari)'));
});

test('approve: masa aktif mengikuti days dari pengaturan (7 hari)', async () => {
    const created = await req('POST', '/api/pro/checkout', { cookie: mkUserCookie(), body: { bot_id: 'b1' } });
    const r = await req('POST', `/api/admin/orders/${created.json.id}/approve`, { cookie: adminCookie });
    assert.equal(r.status, 200);
    const days = (Date.parse(r.json.order.expires_at) - Date.now()) / 864e5;
    assert.ok(days > 6.9 && days <= 7.1, `masa aktif ~7 hari (dapat ${days})`);
});

test('admin pricing: bot offline -> tetap tersimpan, bot_synced false', async () => {
    failPricing = true;
    const r = await req('PUT', '/api/admin/pricing', { cookie: adminCookie, body: { plans: { vvip: { amount: 27000, promo: { price: 25000 } } } } });
    failPricing = false;
    assert.equal(r.status, 200);
    assert.equal(r.json.bot_synced, false);
    const pub = await req('GET', '/api/pricing');
    assert.equal(pub.json.plans.vvip.amount, 25000); // tetap tersimpan di Mongo
});

test('promo kedaluwarsa otomatis tidak tampil di /api/pricing', async () => {
    const yesterday = new Date(Date.now() - 864e5).toISOString();
    const r = await req('PUT', '/api/admin/pricing', { cookie: adminCookie, body: { plans: { vvip: { amount: 27000, promo: { price: 20000, until: yesterday } } } } });
    assert.equal(r.status, 200);
    const pub = await req('GET', '/api/pricing');
    assert.equal(pub.json.plans.vvip.promo, null);
    assert.equal(pub.json.plans.vvip.amount, 27000);
    // admin tetap melihat promo tersimpan (bisa diperpanjang)
    const adm = await req('GET', '/api/admin/pricing', { cookie: adminCookie });
    assert.equal(adm.json.plans.vvip.promo.price, 20000);
});
