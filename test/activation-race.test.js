// Test race T-04 + S-02 (laporan 4.6/5.3, diminta user):
//  - checkout concurrent -> hanya SATU order pending (unique partial index)
//  - approve concurrent  -> hanya SATU aktivasi (klaim activated_at sebagai gerbang)
// App Express sungguhan + fake Mongo (menegakkan index partial unik) + bot palsu.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';

import { createFakeMongo } from './fake-mongo.mjs';
import { hashPassword } from '../lib/admin-auth.js';

// ── bot service palsu: menghitung pemanggilan /plan dan /restart ──
const bots = new Map();
const calls = [];
const botServer = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString() || '{}') : null;
    const send = (code, o) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
    let m;
    if ((m = req.url.match(/^\/internal\/bots\/([^\/]+)(\/plan|\/restart)?$/))) {
        if (!bots.has(m[1])) return send(404, { error: 'bot tidak ada' });
        calls.push({ method: req.method, path: req.url, body });
        if (req.method === 'GET' && !m[2]) return send(200, { id: m[1], ...bots.get(m[1]) });
        if (m[2] === '/plan') { Object.assign(bots.get(m[1]), { plan: body.plan, expires_at: body.expires_at }); return send(200, { ok: true }); }
        if (m[2] === '/restart') return send(200, { ok: true });
    }
    if (req.url.startsWith('/internal/bots') && req.method === 'GET') {
        return send(200, { bots: [...bots.values()] });
    }
    send(404, { error: 'tidak ada' });
});
await new Promise(r => botServer.listen(0, r));

const fake = createFakeMongo(new Map());
const SECRET = 'test-session-secret';
process.env.SESSION_SECRET = SECRET;
process.env.INTERNAL_KEY = 'test-internal-key';
process.env.BOT_INTERNAL_URL = `http://127.0.0.1:${botServer.address().port}`;
process.env.ADMIN_WA_NUMBER = '+62 812-3456-7890';
process.env.WEB_DEV_INSECURE_COOKIE = '1';
process.env.MONGODB_URI ||= 'mongodb://test-local';
process.env.ADMIN_USERNAME = 'boss';
process.env.ADMIN_PASSWORD_HASH = hashPassword('password-admin-panjang');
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
    await store.insertBot({ id: 'b1', ownerUserId: 'u1', name: 'Bot Budi', number: '6281111111111' });
    bots.set('b1', { id: 'b1', owner_user_id: 'u1', name: 'Bot Budi', plan: 'free', expires_at: null });
});
after(() => { webServer.close(); botServer.close(); });

const sign = p => crypto.createHmac('sha256', SECRET).update(p).digest('base64url');
const userCookie = uid => {
    const payload = Buffer.from(JSON.stringify({ uid, exp: Date.now() + 3600_000 })).toString('base64url');
    return `neyhra_session=${payload}.${sign(payload)}; neyhra_csrf=csrf-token-0123456789abcdef`;
};
const csrfOf = cookie => ({ 'x-csrf-token': /neyhra_csrf=([^;]+)/.exec(cookie || '')?.[1] ?? 'x' });
const req = async (method, path, { cookie, body } = {}) => {
    const r = await fetch(`${WEB}${path}`, {
        method,
        headers: {
            ...(cookie ? { Cookie: cookie } : {}),
            ...(method !== 'GET' ? csrfOf(cookie) : {}),
            ...(body ? { 'Content-Type': 'application/json' } : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {})
    });
    return { status: r.status, json: await r.json().catch(() => null) };
};

test('S-02: checkout concurrent -> hanya SATU order pending', async () => {
    // dua klik checkout bersamaan untuk bot+paket yang sama
    const [a, b] = await Promise.all([
        req('POST', '/api/pro/checkout', { cookie: userCookie('u1'), body: { bot_id: 'b1' } }),
        req('POST', '/api/pro/checkout', { cookie: userCookie('u1'), body: { bot_id: 'b1' } })
    ]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    // tepat satu order pending (bukan dua nomor order untuk satu niat beli)
    const pendings = (await store.listOrders({ status: 'pending' })).filter(o => o.bot_id === 'b1' && o.user_id === 'u1');
    assert.equal(pendings.length, 1, `harus 1 order pending, dapat ${pendings.length}`);
    assert.equal(a.json.id, b.json.id, 'kedua request memakai order yang sama');
    const existingFlags = [a.json.existing, b.json.existing].sort().join(',');
    assert.equal(existingFlags, 'false,true', `satu pembuat, satu pemakai order lama (dapat ${existingFlags})`);
});

test('T-04: approve concurrent -> hanya SATU aktivasi (setPlan + restart sekali)', async () => {
    const pendings = (await store.listOrders({ status: 'pending' })).filter(o => o.bot_id === 'b1');
    assert.equal(pendings.length, 1);
    const orderId = pendings[0].id;

    calls.length = 0;
    // dua admin menekan ACC "bersamaan"; titik interleave: computeExpiry -> bot.getBot (HTTP)
    const [a, b] = await Promise.all([
        req('POST', `/api/admin/orders/${orderId}/approve`, { cookie: await adminCookie() }),
        req('POST', `/api/admin/orders/${orderId}/approve`, { cookie: await adminCookie() })
    ]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(a.json.ok, true);
    assert.equal(b.json.ok, true);

    const planCalls = calls.filter(c => c.method === 'PUT' && c.path.endsWith('/plan'));
    const restartCalls = calls.filter(c => c.path.endsWith('/restart'));
    assert.equal(planCalls.length, 1, `setPlan harus sekali, terpanggil ${planCalls.length}`);
    assert.equal(restartCalls.length, 1, `restart harus sekali, terpanggil ${restartCalls.length}`);
    assert.equal(bots.get('b1').plan, 'pro');

    const order = await store.getOrder(orderId);
    assert.equal(order.status, 'approved');
    assert.ok(order.activated_at, 'activated_at terisi');
    assert.ok(Date.parse(order.expires_at) > Date.now(), 'expires_at terisi saat ACC');
});

test('T-04: klaim basi (>2 menit) boleh diambil alih; klaim segar ditolak', async () => {
    // order baru untuk bot b1, di-ACC dulu (klaim bekerja atas order approved)
    const created = (await req('POST', '/api/pro/checkout', { cookie: userCookie('u1'), body: { bot_id: 'b1' } })).json;
    const okApprove = await req('POST', `/api/admin/orders/${created.id}/approve`, { cookie: await adminCookie() });
    assert.equal(okApprove.status, 200);
    const orderId = created.id;

    // klaim manual lalu ulang: yang kedua ditolak (masih segar).
    // approve route sudah mengisi activated_at (klaim saat aktivasi):
    assert.ok((await store.getOrder(orderId)).activated_at, 'approve route mengisi activated_at');
    assert.equal(await store.claimOrderActivation(orderId), false, 'klaim kedua dalam <2 menit harus ditolak');
    // lepas gerbang (simulasi aktivasi gagal): ACC bisa diulang
    assert.equal(await store.releaseOrderActivation(orderId), true);
    assert.equal((await store.getOrder(orderId)).activated_at, null);
    assert.equal(await store.claimOrderActivation(orderId), true, 'setelah dilepas bisa diklaim lagi');

    // klaim lama basi -> boleh diambil alih (proses sebelumnya mati di tengah).
    // Tulis stempel klaim "5 menit lalu" lewat opsi now, lalu klaim normal.
    await store.releaseOrderActivation(orderId);
    assert.equal(await store.claimOrderActivation(orderId, { now: Date.now() - 5 * 60_000 }), true);
    const stale = (await store.getOrder(orderId)).activated_at;
    assert.ok(Date.parse(stale) < Date.now() - 4 * 60_000, 'stempel klaim benar-benar basi');
    assert.equal(await store.claimOrderActivation(orderId), true, 'klaim basi harus bisa diambil alih (CAS)');
    assert.notEqual((await store.getOrder(orderId)).activated_at, stale, 'timestamp klaim diperbarui pengambil alih');
});

async function adminCookie() {
    adminCookie.c ??= (async () => {
        const r = await fetch(`${WEB}/api/admin/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-csrf-token': 'x' },
            body: JSON.stringify({ username: 'boss', password: 'password-admin-panjang' })
        });
        return r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
    })();
    return adminCookie.c;
}
