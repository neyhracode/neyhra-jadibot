// Test kontrak API GET /api/bots (laporan 4.6/5.3): fixture bot yatim dengan
// prefixes string JSON rusak, null, dan string valid + bot hidup — SETIAP
// elemen bots[].prefixes wajib Array. Ini kunci regresi bug produksi
// "b.prefixes.map is not a function" (K-01).
// Ditambah: PUT /api/bots/:id -> mirror Mongo menyimpan allow_self/paused/number (T-06).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';

import { createFakeMongo } from './fake-mongo.mjs';

// ── fake bot service ──
const live = new Map();
const putLog = [];
const botServer = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString() || '{}') : {};
    const send = (code, o) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
    let m;
    if ((m = req.url.match(/^\/internal\/bots\/([^\/]+)$/)) && req.method === 'PUT') {
        putLog.push({ id: m[1], body });
        const cur = live.get(m[1]) || { id: m[1], owner_user_id: 'u1' };
        live.set(m[1], { ...cur, ...body });
        return send(200, live.get(m[1]));
    }
    if (req.url.startsWith('/internal/bots') && req.method === 'GET') {
        const u = new URL(req.url, 'http://x');
        const owner = u.searchParams.get('owner');
        // bot hidup: prefixes ARRAY (bentuk API bot) — satu di antaranya sengaja jelek
        const all = [...live.values()].map(b => ({
            ...b,
            prefixes: b.__brokenPrefixes ?? ['.', '!'],
            owners: b.owners ?? ['628222222222'],
            owner: b.owner ?? '628222222222',
            status: 'connected', plan: b.plan ?? 'free',
            allow_self: b.allow_self ?? false, paused: b.paused ?? false
        }));
        return send(200, { bots: owner ? all.filter(b => b.owner_user_id === owner) : all });
    }
    send(404, { error: 'tidak ada' });
});
await new Promise(r => botServer.listen(0, r));

const fake = createFakeMongo(new Map());
process.env.SESSION_SECRET = 'test-session-secret';
process.env.INTERNAL_KEY = 'test-internal-key';
process.env.BOT_INTERNAL_URL = `http://127.0.0.1:${botServer.address().port}`;
process.env.WEB_DEV_INSECURE_COOKIE = '1';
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

    // ── fixture yatim: prefixes string JSON RUSAK / null / string valid / array ──
    await store.insertBot({ id: 'orphan-rusak', ownerUserId: 'u1', name: 'Yatim Rusak', number: '6281111111111', prefixes: '[".", "!" (rusak', ownerNumber: '6289999999999' });
    await store.insertBot({ id: 'orphan-null', ownerUserId: 'u1', name: 'Yatim Null', number: null, prefixes: null, ownerNumber: null });
    // insertBot tidak pernah menulis null (?? '["."]'); paksa dokumen legacy null seperti hasil migrasi rusak
    await store.updateBot('orphan-null', { prefixes: null });
    await store.insertBot({ id: 'orphan-valid-string', ownerUserId: 'u1', name: 'Yatim String Valid', prefixes: '["#"]', ownerNumber: '6289999999999' });
    await store.insertBot({ id: 'orphan-tanpa-prefixes', ownerUserId: 'u1', name: 'Yatim Tanpa Field', ownerNumber: '6289999999999' });
    // bot hidup di panel: satu punya prefixes string rusak dari "API" (pertahanan berlapis)
    live.set('hidup-sehat', { id: 'hidup-sehat', owner_user_id: 'u1', name: 'Hidup Sehat' });
    live.set('hidup-rusak', { id: 'hidup-rusak', owner_user_id: 'u1', name: 'Hidup Rusak', __brokenPrefixes: '["." (rusak' });
});
after(() => { webServer.close(); botServer.close(); });

const sign = p => crypto.createHmac('sha256', 'test-session-secret').update(p).digest('base64url');
const userCookie = uid => {
    const payload = Buffer.from(JSON.stringify({ uid, exp: Date.now() + 3600_000 })).toString('base64url');
    return `neyhra_session=${payload}.${sign(payload)}; neyhra_csrf=csrf-token-0123456789abcdef`;
};
const csrfOf = cookie => ({ 'x-csrf-token': /neyhra_csrf=([^;]+)/.exec(cookie || '')?.[1] ?? 'tanpa-cookie-csrf-0123456789' });
const req = async (method, path, { cookie, body } = {}) => {
    const r = await fetch(`${WEB}${path}`, {
        method,
        headers: {
            ...(cookie ? { Cookie: cookie } : {}),
            ...(body ? { 'Content-Type': 'application/json' } : {}),
            ...(body ? csrfOf(cookie) : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {})
    });
    return { status: r.status, json: await r.json().catch(() => null) };
};

test('GET /api/bots (scope=mine): SETIAP bots[].prefixes wajib Array — termasuk fixture yatim rusak', async () => {
    const r = await req('GET', '/api/bots', { cookie: userCookie('u1') });
    assert.equal(r.status, 200);
    assert.ok(r.json.bots.length >= 6, 'semua fixture harus masuk');
    for (const b of r.json.bots) {
        assert.ok(Array.isArray(b.prefixes), `prefixes ${b.id} harus array, dapat ${typeof b.prefixes}`);
    }
    const byId = Object.fromEntries(r.json.bots.map(b => [b.id, b]));
    assert.deepEqual(byId['orphan-rusak'].prefixes, []);          // string JSON rusak -> []
    assert.deepEqual(byId['orphan-null'].prefixes, []);           // null -> []
    assert.deepEqual(byId['orphan-valid-string'].prefixes, ['#']); // string JSON valid -> array
    // insertBot selalu menulis default '["."]' -> ['.']; kasus "field hilang" dikunci unit test toPrefixArray(undefined) -> []
    assert.deepEqual(byId['hidup-sehat'].prefixes, ['.', '!']);
    assert.deepEqual(byId['hidup-rusak'].prefixes, []);           // API bot jelek pun dinormalisasi
});

test('GET /api/bots: owner yatim (CSV) dinormalisasi ke owners[]/owner, plan di-whitelist', async () => {
    const r = await req('GET', '/api/bots', { cookie: userCookie('u1') });
    const byId = Object.fromEntries(r.json.bots.map(b => [b.id, b]));
    assert.deepEqual(byId['orphan-rusak'].owners, ['6289999999999']);
    assert.equal(byId['orphan-rusak'].owner, '6289999999999');
    assert.equal(byId['orphan-null'].owner, null);
    assert.equal(byId['orphan-rusak'].panel_missing, true);
    assert.equal(byId['hidup-sehat'].panel_missing, false);
    assert.equal(typeof byId['orphan-rusak'].created_at, 'string');
});

test('T-06: PUT /api/bots/:id -> mirror Mongo menyimpan allow_self/paused (number via repair/store)', async () => {
    const r = await req('PUT', '/api/bots/orphan-rusak', {
        cookie: userCookie('u1'),
        body: { allow_self: true, paused: true, name: 'Yatim Baru' }
    });
    assert.equal(r.status, 200);
    const mirror = await store.getBot('orphan-rusak');
    assert.equal(mirror.allow_self, true, 'allow_self harus tersimpan di Mongo');
    assert.equal(mirror.paused, true, 'paused harus tersimpan di Mongo');
    assert.equal(mirror.name, 'Yatim Baru');
    // patch diteruskan ke bot service (patch.allow_self boolean)
    assert.equal(putLog.at(-1).body.allow_self, true);
    assert.equal(putLog.at(-1).body.paused, true);
    // number dikirim oleh route repair; kunci pemetaan di store.updateBot (dulu dibuang)
    await store.updateBot('orphan-rusak', { number: '6281234567890' });
    const mirror2 = await store.getBot('orphan-rusak');
    assert.equal(mirror2.number, '6281234567890', 'number harus tersimpan di Mongo');
});

test('T-06: allow_self/paused yatim ikut keluar sebagai boolean di API', async () => {
    const r = await req('GET', '/api/bots', { cookie: userCookie('u1') });
    const byId = Object.fromEntries(r.json.bots.map(b => [b.id, b]));
    assert.equal(byId['orphan-rusak'].allow_self, true);
    assert.equal(byId['orphan-rusak'].paused, true);
    assert.equal(byId['orphan-null'].allow_self, false); // default boolean, bukan undefined
});
