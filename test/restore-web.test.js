// Integrasi restore-from-web: data panel terhapus -> bot yatim muncul di
// daftar (panel_missing) -> POST /api/bots/:id/recreate -> dokumen Mongo
// diteruskan ke bot service (fake HTTP) -> baris dibuat ulang.
// App Express sungguhan + fake Mongo in-memory + fake bot service lokal.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';

import { createFakeMongo } from './fake-mongo.mjs';

// ── fake bot service:GET /internal/bots -> hanya bot hidup; recreate tercatat ──
const live = new Map();   // id -> bot "hidup di panel"
const recCreated = [];   // dokumen yang diterima POST /internal/bots/:id/recreate
let botDown = false;
const botServer = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks).toString() : '';
    const send = (code, o) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
    const m = req.url.match(/^\/internal\/bots\/([^\/]+)\/recreate$/);
    if (m && req.method === 'POST') {
        recCreated.push({ id: m[1], body: JSON.parse(body || '{}') });
        const doc = JSON.parse(body || '{}');
        if (!doc.owner_user_id) return send(400, { ok: false, error: 'dokumen tidak valid (id/owner_user_id wajib)' });
        if (live.has(m[1])) return send(200, { ok: true, skipped: true, id: m[1], reason: 'bot sudah ada di panel' });
        live.set(m[1], doc);
        return send(201, { ok: true, inserted: true, id: m[1] });
    }
    if (req.url.startsWith('/internal/bots') && req.method === 'GET') {
        if (botDown) return send(503, { error: 'bot mati' });
        const u = new URL(req.url, 'http://x');
        const owner = u.searchParams.get('owner');
        const all = [...live.values()].map(b => ({ id: b.id, owner_user_id: b.owner_user_id, name: b.name, status: 'connected' }));
        return send(200, { bots: owner ? all.filter(b => b.owner_user_id === owner) : all });
    }
    send(404, { error: 'bot tidak ada' });
});
await new Promise(r => botServer.listen(0, r));

const fake = createFakeMongo(new Map());
const SECRET = 'test-session-secret';

process.env.SESSION_SECRET = SECRET;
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
    await store.insertBot({ id: 'b1', ownerUserId: 'u1', name: 'Bot Korban', number: '6281111111111', mode: 'store', ownerNumber: '6289999999999' });
    await store.insertBot({ id: 'b2', ownerUserId: 'u1', name: 'Bot Sehat', number: '6281111111112' });
    // panel "terhapus": hanya b2 yang masih hidup di panel
    live.set('b2', { id: 'b2', owner_user_id: 'u1', name: 'Bot Sehat' });
});
after(() => { webServer.close(); botServer.close(); });

const sign = p => crypto.createHmac('sha256', SECRET).update(p).digest('base64url');
const userCookie = uid => {
    const payload = Buffer.from(JSON.stringify({ uid, exp: Date.now() + 3600_000 })).toString('base64url');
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
    const json = await r.json().catch(() => null);
    return { status: r.status, json };
};

test('GET /api/bots menampilkan bot yatim (panel_missing) setelah data panel terhapus', async () => {
    const r = await req('GET', '/api/bots', { cookie: userCookie('u1') });
    assert.equal(r.status, 200);
    const orphan = r.json.bots.find(b => b.id === 'b1');
    const sehat = r.json.bots.find(b => b.id === 'b2');
    assert.ok(orphan, 'bot b1 harus muncul sebagai yatim');
    assert.equal(orphan.panel_missing, true);
    assert.equal(orphan.status, 'disconnected');
    assert.equal(orphan.name, 'Bot Korban');
    assert.ok(!sehat.panel_missing, 'bot sehat tidak boleh ditandai yatim');
});

test('POST /api/bots/:id/recreate milik orang lain -> 404', async () => {
    await store.upsertUser({ id: 'u2', email: 'sari@example.com', name: 'Sari', picture: null });
    const r = await req('POST', '/api/bots/b1/recreate', { cookie: userCookie('u2'), body: {} });
    assert.equal(r.status, 404);
    assert.equal(recCreated.length, 0, 'tidak boleh ada panggilan ke bot service');
});

test('POST /api/bots/:id/recreate pemilik -> dokumen Mongo diteruskan, ID lama', async () => {
    const r = await req('POST', '/api/bots/b1/recreate', { cookie: userCookie('u1'), body: {} });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.inserted, true);

    assert.equal(recCreated.length, 1);
    const sent = recCreated[0];
    assert.equal(sent.id, 'b1');                       // ID lama dipakai
    assert.equal(sent.body.id, 'b1');
    assert.equal(sent.body.owner_user_id, 'u1');       // kepemilikan dari Mongo
    assert.equal(sent.body.name, 'Bot Korban');
    assert.equal(sent.body.mode, 'store');
    assert.equal(sent.body.number, '6281111111111');
    assert.equal(sent.body.owner_number, '6289999999999');
});

test('setelah recreate, bot tidak lagi yatim di daftar', async () => {
    const r = await req('GET', '/api/bots', { cookie: userCookie('u1') });
    const orphan = r.json.bots.find(b => b.id === 'b1');
    assert.ok(!orphan.panel_missing, 'b1 sekarang hidup di panel (fake live map)');
    assert.equal(orphan.status, 'connected');
});

test('recreate kedua kali -> bot service membalas skipped (idempotent)', async () => {
    const r = await req('POST', '/api/bots/b1/recreate', { cookie: userCookie('u1'), body: {} });
    assert.equal(r.status, 200);
    assert.equal(r.json.skipped, true);
});

test('GET /api/bots saat bot service mati -> yatim tetap terlihat (merge dari Mongo)', async () => {
    botDown = true;
    try {
        const r = await req('GET', '/api/bots', { cookie: userCookie('u1') });
        assert.equal(r.status, 200);
        assert.ok(r.json.bots.some(b => b.id === 'b1'), 'merge Mongo tetap jalan walau panel tak terjangkau');
    } finally {
        botDown = false;
    }
});
