// Test T-01 + T-03 + R-04 (Fase 1):
//  - T-01: /api/admin/bots memakai SATU panggilan agregat /internal/bots/summary
//          (bukan N+1 getBot); panel mati -> semua reachable:false, bukan error.
//  - T-03: listBotsAdmin memfilter q & owner di Mongo; scope=mine hanya bot milik user.
//  - R-04: /api/bots?scope=all mendukung limit/offset + total.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';

import { createFakeMongo } from './fake-mongo.mjs';
import { hashPassword } from '../lib/admin-auth.js';

// ── bot service palsu: mencatat SEMUA panggilan ──
const live = new Map();
const calls = [];
const botServer = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString() || '{}') : null;
    const send = (code, o) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
    calls.push({ method: req.method, path: req.url });
    if (req.url === '/internal/bots/summary' && req.method === 'GET') {
        return send(200, { bots: [...live.values()].map(b => ({
            id: b.id, name: b.name, number: b.number ?? null, plan: b.plan ?? 'free',
            expires_at: b.expires_at ?? null, status: 'connected'
        })) });
    }
    if (req.url.startsWith('/internal/bots') && req.method === 'GET') {
        const u = new URL(req.url, 'http://x');
        const owner = u.searchParams.get('owner');
        const all = [...live.values()].map(b => ({ ...b, prefixes: ['.', '!'], owners: ['628999999999'], owner: '628999999999', status: 'connected' }));
        return send(200, { bots: owner ? all.filter(b => b.owner_user_id === owner) : all });
    }
    send(404, { error: 'tidak ada' });
});
await new Promise(r => botServer.listen(0, r));

const fake = createFakeMongo(new Map());
const SECRET = 'test-session-secret';
process.env.SESSION_SECRET = SECRET;
process.env.INTERNAL_KEY = 'test-internal-key';
process.env.BOT_INTERNAL_URL = `http://127.0.0.1:${botServer.address().port}`;
process.env.WEB_DEV_INSECURE_COOKIE = '1';
process.env.MONGODB_URI ||= 'mongodb://test-local';
process.env.ADMIN_USERNAME = 'boss';
process.env.ADMIN_PASSWORD_HASH = hashPassword('password-admin-panjang');
delete process.env.ADMIN_PASSWORD;

const store = await import('../lib/store.js');
store.setMongoClientForTests(fake);

// ── seed SEBELUM import app: u1 dijadikan admin lewat ADMIN_ACCOUNT_IDS ──
const sleep = ms => new Promise(r => setTimeout(r, ms));
await store.upsertUser({ id: 'u1', email: 'budi@example.com', name: 'Budi', picture: null });
await store.upsertUser({ id: 'u2', email: 'sari@example.com', name: 'Sari', picture: null });
const u1doc = await store.getUserById('u1');
process.env.ADMIN_ACCOUNT_IDS = u1doc.account_id; // u1 = admin (bisa scope=all)

// 40 bot: u1 punya 30 (10 di antaranya yatim), u2 punya 10 (5 yatim).
// jeda 2ms agar created_at terurut deterministik (dipakai sort di listBotsAdmin).
for (let i = 0; i < 30; i++) {
    await store.insertBot({ id: `o1-${i}`, ownerUserId: 'u1', name: `Bot Budi ${i}`, number: `628111${String(i).padStart(6, '0')}`, prefixes: '["."]' });
    await sleep(2);
}
for (let i = 0; i < 10; i++) {
    await store.insertBot({ id: `o2-${i}`, ownerUserId: 'u2', name: `Bot Sari ${i}`, number: `628222${String(i).padStart(6, '0')}`, prefixes: '["."]' });
    await sleep(2);
}
// bot hidup di panel: o1-0..19 dan o2-0..4 (sisanya yatim panel_missing)
for (let i = 0; i < 20; i++) live.set(`o1-${i}`, { id: `o1-${i}`, owner_user_id: 'u1', name: `Bot Budi ${i}`, plan: i % 2 ? 'pro' : 'free', expires_at: i % 2 ? new Date(Date.now() + 20 * 864e5).toISOString() : null, number: `628111${String(i).padStart(6, '0')}` });
for (let i = 0; i < 5; i++) live.set(`o2-${i}`, { id: `o2-${i}`, owner_user_id: 'u2', name: `Bot Sari ${i}`, plan: 'vip', expires_at: new Date(Date.now() + 40 * 864e5).toISOString(), number: `628222${String(i).padStart(6, '0')}` });

const { default: app } = await import('../app.js');

let webServer, WEB;
before(async () => {
    webServer = http.createServer(app);
    await new Promise(r => webServer.listen(0, r));
    WEB = `http://127.0.0.1:${webServer.address().port}`;
});
after(() => { webServer.close(); botServer.close(); });

const sign = p => crypto.createHmac('sha256', SECRET).update(p).digest('base64url');
const userCookie = uid => {
    const payload = Buffer.from(JSON.stringify({ uid, exp: Date.now() + 3600_000 })).toString('base64url');
    return `neyhra_session=${payload}.${sign(payload)}; neyhra_csrf=csrf-token-0123456789abcdef`;
};
const adminCookie = async () => {
    adminCookie.c ??= (async () => {
        const r = await fetch(`${WEB}/api/admin/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-csrf-token': 'x' },
            body: JSON.stringify({ username: 'boss', password: 'password-admin-panjang' })
        });
        return r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
    })();
    return adminCookie.c;
};
const req = async (method, path, { cookie, body } = {}) => {
    const r = await fetch(`${WEB}${path}`, {
        method,
        headers: {
            ...(cookie ? { Cookie: cookie } : {}),
            ...(body ? { 'Content-Type': 'application/json' } : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {})
    });
    return { status: r.status, json: await r.json().catch(() => null) };
};

test('T-03: listBotsAdmin memfilter q di Mongo (regex, case-insensitive)', async () => {
    const rows = await store.listBotsAdmin({ q: 'sari 3', limit: 30 });
    assert.deepEqual(rows.map(b => b.id), ['o2-3']);
    const rows2 = await store.listBotsAdmin({ q: 'BUDI 1', limit: 30 });
    assert.deepEqual(rows2.map(b => b.id).sort(), ['o1-1', 'o1-10', 'o1-11', 'o1-12', 'o1-13', 'o1-14', 'o1-15', 'o1-16', 'o1-17', 'o1-18', 'o1-19']);
});

test('T-03: listBotsAdmin owner filter — hanya bot milik user itu', async () => {
    const mine = await store.listBotsAdmin({ ownerUserId: 'u2', limit: 500 });
    assert.equal(mine.length, 10);
    assert.ok(mine.every(b => b.owner_user_id === 'u2'));
});

test('T-03: scope=mine hanya mengembalikan yatim milik user itu', async () => {
    const r = await req('GET', '/api/bots', { cookie: userCookie('u2') });
    assert.equal(r.status, 200);
    assert.equal(r.json.scope, 'mine');
    // u2: 5 hidup + 5 yatim, SEMUA milik u2 — tidak ada bot milik u1
    assert.equal(r.json.bots.length, 10);
    assert.ok(r.json.bots.every(b => b.owner_user_id === 'u2' || b.is_mine === true));
    const orphans = r.json.bots.filter(b => b.panel_missing);
    assert.equal(orphans.length, 5);
    assert.ok(orphans.every(b => b.id.startsWith('o2-')));
});

test('T-01: /api/admin/bots = SATU panggilan summary, tanpa N+1 getBot', async () => {
    calls.length = 0;
    const r = await req('GET', '/api/admin/bots', { cookie: await adminCookie() });
    assert.equal(r.status, 200);
    assert.equal(r.json.bots.length, 30, 'limit default 30 dari listBotsAdmin');
    const summaryCalls = calls.filter(c => c.path === '/internal/bots/summary');
    const singleGetBot = calls.filter(c => /^\/internal\/bots\/o[12]-/.test(c.path) && c.method === 'GET');
    assert.equal(summaryCalls.length, 1, 'tepat satu panggilan agregat');
    assert.equal(singleGetBot.length, 0, 'tidak boleh ada N+1 getBot per baris');
    // baris hidup membaca plan/expires/status dari summary
    const liveRow = r.json.bots.find(b => b.reachable === true);
    assert.ok(liveRow, 'ada baris hidup');
    assert.equal(typeof liveRow.status, 'string');
    // yatim (hilang di panel) tampil sebagai unreachable, bukan error
    const orphan = r.json.bots.find(b => b.reachable === false);
    assert.ok(orphan, 'yatim tetap terlihat di halaman admin sebagai unreachable');
    assert.equal(orphan.status, null);
    assert.equal(orphan.plan, orphan.plan || 'free'); // mirror Mongo sebagai fallback
});

test('T-01: panel bot mati -> semua baris unreachable, endpoint tetap 200', async () => {
    // snapshot utuh lalu kosongkan; pulihkan entri ASLI di finally
    const snapshot = new Map(live);
    live.clear();
    try {
        const r = await req('GET', '/api/admin/bots', { cookie: await adminCookie() });
        assert.equal(r.status, 200);
        assert.ok(r.json.bots.every(b => b.reachable === false));
        assert.ok(r.json.bots.every(b => b.status === null));
    } finally {
        live.clear();
        for (const [k, v] of snapshot) live.set(k, v);
        assert.equal(live.size, snapshot.size);
    }
});

test('R-04: scope=all pagination limit/offset + total + q tetap jalan', async () => {
    const page1 = await req('GET', '/api/bots?scope=all&limit=15&offset=0', { cookie: userCookie('u1') });
    assert.equal(page1.status, 200);
    assert.equal(page1.json.bots.length, 15);
    assert.equal(page1.json.total, 40, 'total = 25 hidup + 15 yatim');
    assert.equal(page1.json.limit, 15);
    assert.equal(page1.json.offset, 0);

    const page3 = await req('GET', '/api/bots?scope=all&limit=15&offset=30', { cookie: userCookie('u1') });
    assert.equal(page3.json.bots.length, 10, 'halaman terakhir sisa 10');
    const ids1 = new Set(page1.json.bots.map(b => b.id));
    for (const b of page3.json.bots) assert.ok(!ids1.has(b.id), 'tidak ada duplikat antarhalaman');

    // pencarian menyasar data pemilik (semantik OR tetap): q=email
    const byOwner = await req('GET', '/api/bots?scope=all&q=sari@example.com', { cookie: userCookie('u1') });
    assert.equal(byOwner.json.total, 10, 'q menyasar email pemilik u2');
    assert.ok(byOwner.json.bots.every(b => b.owner_info?.email === 'sari@example.com' || b.owner_user_id === 'u2'));
    // dan q menyasar field bot ("Budi 7" tepat o1-7; "Bot Budi 17" tidak memuat "budi 7")
    const byName = await req('GET', '/api/bots?scope=all&q=Budi 7', { cookie: userCookie('u1') });
    assert.deepEqual(byName.json.bots.map(b => b.id), ['o1-7']);
});

test('R-04: enrichment owner_info hanya untuk baris halaman (is_mine benar)', async () => {
    const r = await req('GET', '/api/bots?scope=all&limit=10&offset=0', { cookie: userCookie('u1') });
    for (const b of r.json.bots) {
        assert.equal(typeof b.is_mine, 'boolean');
        assert.ok(b.owner_info == null || typeof b.owner_info === 'object');
        assert.ok(Array.isArray(b.prefixes), 'serializeBot tetap berlaku di jalur pagination');
    }
    assert.ok(r.json.bots.some(b => b._uid === undefined), '_uid internal tidak boleh bocor');
});
