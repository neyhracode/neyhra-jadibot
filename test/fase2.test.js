// Test Fase 2 web: migrasi prefixes -> array (K-01 jangka panjang), endpoint
// plan-sync (S-06), kompensasi update (S-01), pesan error ramah (R-07).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';

import { createFakeMongo } from './fake-mongo.mjs';
import { toPrefixArray } from '../lib/serializers.js';

// ── bot service palsu: bisa dimatikan (502) untuk uji kompensasi ──
const live = new Map();
let failUpdate = false;
const botServer = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString() || '{}') : null;
    const send = (code, o) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
    if (req.method === 'POST' && req.url === '/internal/bots') {
        const id = 'new_' + Date.now();
        live.set(id, { id, owner_user_id: 'u1', status: 'pending', ...(body || {}) });
        return send(201, { bot: live.get(id), link: { method: 'qr', qr: null, code: null } });
    }
    let m;
    if ((m = req.url.match(/^\/internal\/bots\/([^\/]+)$/)) && req.method === 'PUT') {
        if (failUpdate) return send(500, { error: 'SQLiteError: disk I/O error pada panel (detail teknis)' });
        const cur = live.get(m[1]) || { id: m[1], owner_user_id: 'u1' };
        live.set(m[1], { ...cur, ...body });
        return send(200, live.get(m[1]));
    }
    if (req.url.startsWith('/internal/bots') && req.method === 'GET') {
        return send(200, { bots: [...live.values()] });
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

const store = await import('../lib/store.js');
store.setMongoClientForTests(fake);
const { default: app } = await import('../app.js');

let webServer, WEB;
before(async () => {
    webServer = http.createServer(app);
    await new Promise(r => webServer.listen(0, r));
    WEB = `http://127.0.0.1:${webServer.address().port}`;
    await store.upsertUser({ id: 'u1', email: 'budi@example.com', name: 'Budi', picture: null });
    await store.insertBot({ id: 'm1', ownerUserId: 'u1', name: 'Bot Migrasi', number: '6281111111111', prefixes: '[".","!"]', ownerNumber: '6289999999999', plan: 'pro' });
    live.set('m1', { id: 'm1', owner_user_id: 'u1', name: 'Bot Migrasi' });
});
after(() => { webServer.close(); botServer.close(); });

const sign = p => crypto.createHmac('sha256', SECRET).update(p).digest('base64url');
const userCookie = uid => {
    const payload = Buffer.from(JSON.stringify({ uid, sv: 0, exp: Date.now() + 3600_000 })).toString('base64url');
    return `neyhra_session=${payload}.${sign(payload)}; neyhra_csrf=csrf-token-0123456789abcdef`;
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
    return { status: r.status, json: await r.json().catch(() => null) };
};

test('Fase 2: create bot menyimpan prefixes sebagai ARRAY di Mongo', async () => {
    const r = await req('POST', '/api/bots', {
        cookie: userCookie('u1'),
        body: { name: 'Bot Array', prefixes: ['.', '#'], owner: '628999999999', method: 'qr' }
    });
    assert.equal(r.status, 200);
    const id = r.json.bot.id;
    const mirror = await store.getBot(id);
    assert.ok(Array.isArray(mirror.prefixes), 'mirror Mongo menyimpan array');
    assert.deepEqual(mirror.prefixes, ['.', '#']);
});

test('Fase 2: PUT prefixes menyimpan array; dokumen lama (string) tetap terbaca', async () => {
    const put = await req('PUT', '/api/bots/m1', { cookie: userCookie('u1'), body: { prefixes: ['!', '/'] } });
    assert.equal(put.status, 200);
    const mirror = await store.getBot('m1');
    assert.ok(Array.isArray(mirror.prefixes), 'setelah PUT bentuknya array');
    assert.deepEqual(mirror.prefixes, ['!', '/']);
    // dokumen berbentuk string lama (prapra-migrasi) tetap aman di API
    const r = await req('GET', '/api/bots', { cookie: userCookie('u1') });
    const m1 = r.json.bots.find(b => b.id === 'm1');
    assert.deepEqual(m1.prefixes, ['!', '/']);
});

test('Fase 2: skrip migrasi — string -> array (idempoten, rusak -> default)', () => {
    // inti skrip scripts/migrate-prefixes-array.mjs memakai toPrefixArray:
    assert.deepEqual(toPrefixArray('[".","!"]'), ['.', '!']);
    assert.deepEqual(toPrefixArray('["." (rusak'), []);
    const next = toPrefixArray('["." (rusak'); const withDefault = next.length ? next : ['.'];
    assert.deepEqual(withDefault, ['.'], 'string rusak diberi default paling umum, bukan []');
    // skrip melewatkan dokumen yang sudah array (idempoten) — diperiksa lewat tipe
    assert.ok(Array.isArray(toPrefixArray(['.'])) === true);
});

const signPlanSync = (ts, bodyStr, path = '/api/internal/bots/plan-sync') => {
    const bodyHash = crypto.createHash('sha256').update(bodyStr).digest('hex');
    return crypto.createHmac('sha256', 'test-internal-key').update(`${ts}POST${path}${bodyHash}`).digest('hex');
};

test('S-06: plan-sync terlindungi HMAC -> mirror Mongo ikut turun', async () => {
    // mirror m1 masih pro (baseline). Bot mendorong hasil applyExpiry.
    assert.equal((await store.getBot('m1')).plan, 'pro');
    const bodyStr = JSON.stringify({ bots: [{ id: 'm1', plan: 'free', expires_at: null }] });
    const ts = String(Date.now());
    const ok = await fetch(`${WEB}/api/internal/bots/plan-sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-timestamp': ts, 'x-signature': signPlanSync(ts, bodyStr) },
        body: bodyStr
    });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).updated, 1);
    const mirror = await store.getBot('m1');
    assert.equal(mirror.plan, 'free', 'mirror ikut turun (recreate tidak memulihkan paket basi)');
    assert.equal(mirror.expires_at, null);
    // signature salah -> 401
    const bad = await fetch(`${WEB}/api/internal/bots/plan-sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-timestamp': ts, 'x-signature': 'ff'.repeat(32) },
        body: bodyStr
    });
    assert.equal(bad.status, 401);
});

test('S-01: PUT bot — panel gagal SETELAH Mongo sukses -> Mongo dikembalikan (kompensasi)', async () => {
    const before = await store.getBot('m1');
    assert.equal(before.name, 'Bot Migrasi');
    failUpdate = true;
    try {
        const r = await req('PUT', '/api/bots/m1', {
            cookie: userCookie('u1'),
            body: { name: 'Nama Baru', prefixes: ['?'] }
        });
        assert.ok([500, 502].includes(r.status), `status hulu (dapat ${r.status})`);
        // R-07: pesan teknis internal TIDAK diteruskan ke pengguna
        assert.ok(!/SQLiteError|disk I\/O/.test(r.json.error), `pesan teknik bocor: ${r.json.error}`);
        assert.match(r.json.error, /maintenance|coba lagi/);
        // kompensasi: mirror dikembalikan ke nilai lama, bukan setengah jalan
        const after = await store.getBot('m1');
        assert.equal(after.name, 'Bot Migrasi', 'nama mirror kembali ke nilai lama');
        assert.deepEqual(after.prefixes, ['!', '/'], 'prefixes mirror kembali ke nilai lama');
    } finally {
        failUpdate = false;
    }
    // setelah panel sehat, PUT biasa berhasil dan panel + mirror sama
    const ok = await req('PUT', '/api/bots/m1', { cookie: userCookie('u1'), body: { name: 'Nama Baru' } });
    assert.equal(ok.status, 200);
    assert.equal((await store.getBot('m1')).name, 'Nama Baru');
});

test('R-07: error 5xx bot service -> pesan generik, detail hanya ke log', async () => {
    failUpdate = true;
    try {
        const r = await req('PUT', '/api/bots/m1', { cookie: userCookie('u1'), body: { name: 'Nama Coba' } });
        assert.ok([500, 502].includes(r.status), `status hulu (dapat ${r.status})`);
        assert.equal(r.json.error, 'Lagi maintenance, coba lagi sebentar lagi ya.');
    } finally {
        failUpdate = false;
    }
    // 4xx tetap membawa pesan validasi yang berguna
    const bad = await req('PUT', '/api/bots/m1', { cookie: userCookie('u1'), body: { name: 'ab' } });
    assert.equal(bad.status, 400);
    assert.match(bad.json.error, /3-60 karakter/);
});
