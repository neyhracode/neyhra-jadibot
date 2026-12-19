// Test bagian web yang diubah untuk serverless (prompt B + aturan main):
// oauth state tanpa memori, rate limit lintas instance (fake Mongo share-state).
// Ditest lewat lapisan data (web/lib/store.js) dengan client fake yang
// datanya di Map GLOBAL — dua "instance" melihat bucket yang sama.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.__fakeMongoStore = new Map();
const { createFakeMongo } = await import('./fake-mongo.mjs');
const fake = createFakeMongo(globalThis.__fakeMongoStore);

const store = await import('../lib/store.js');
store.setMongoClientForTests(fake);

test('oauth state: simpan lalu ambil sekali (satu pakai)', async () => {
    await store.putOauthState('state-abc', 'verifier-xyz');
    const doc = await store.takeOauthState('state-abc');
    assert.equal(doc.verifier, 'verifier-xyz');
    // kedua kali tidak ada lagi (sekali pakai)
    assert.equal(await store.takeOauthState('state-abc'), null);
});

test('oauth state: state salah tidak pernah cocok', async () => {
    await store.putOauthState('state-ok', 'v');
    assert.equal(await store.takeOauthState('state-lain'), null);
    await store.takeOauthState('state-ok'); // bersihkan
});

test('rate limit: limit berlaku LINTAS INSTANCE (bucket share)', async () => {
    // instance A dan instance B memakai client berbeda tapi store global sama
    const fakeA = createFakeMongo(globalThis.__fakeMongoStore);
    store.setMongoClientForTests(fakeA);
    const key = 'checkout:1.2.3.4';
    const cfg = { limit: 3, windowMs: 60_000 };
    assert.equal(await store.rateLimitHit(key, cfg), true);   // 1
    assert.equal(await store.rateLimitHit(key, cfg), true);   // 2

    const fakeB = createFakeMongo(globalThis.__fakeMongoStore); // "instance lain"
    store.setMongoClientForTests(fakeB);
    assert.equal(await store.rateLimitHit(key, cfg), true);   // 3
    assert.equal(await store.rateLimitHit(key, cfg), false);  // 4 -> ditolak
    globalThis.__fakeMongoStore.delete('rate_buckets');
});

test('order: ACC hanya sekali (pending->approved kondisional, race-safe)', async () => {
    await store.insertOrder({ id: 'ord_t1', code: 'NB-AAAAAA', userId: 'u1', userEmail: 'a@b.c', botId: 'b1', botName: 'Bot', plan: 'pro', amount: 10000 });
    const exp = new Date(Date.now() + 30 * 864e5).toISOString();
    assert.equal(await store.approveOrder('ord_t1', { by: 'admin', expiresAt: exp }), true);
    // dua admin klik bersamaan / klik ulang: tidak menang lagi
    assert.equal(await store.approveOrder('ord_t1', { by: 'admin2', expiresAt: 'x' }), false);
    const o = await store.getOrder('ord_t1');
    assert.equal(o.status, 'approved');
    assert.equal(o.decided_by, 'admin');
    assert.equal(o.expires_at, exp);
});

test('order: tolak hanya dari pending; yang sudah di-ACC tidak bisa ditolak', async () => {
    await store.insertOrder({ id: 'ord_t2', code: 'NB-BBBBBB', userId: 'u1', userEmail: 'a@b.c', botId: 'b1', botName: 'Bot', plan: 'pro', amount: 10000 });
    assert.equal(await store.rejectOrder('ord_t2', { by: 'admin', note: 'tidak ada bukti' }), true);
    assert.equal(await store.approveOrder('ord_t2', { by: 'admin', expiresAt: 'x' }), false);
    assert.equal((await store.getOrder('ord_t2')).status, 'rejected');
    assert.equal(await store.rejectOrder('ord_t1', { by: 'admin' }), false);
});

test('order id unik: duplikat ditolak', async () => {
    await store.insertOrder({ id: 'ord_dup', code: 'NB-CCCCCC', userId: 'u1', userEmail: 'a@b.c', botId: 'b1', botName: 'Bot', plan: 'pro', amount: 10000 });
    await assert.rejects(() => store.insertOrder({ id: 'ord_dup', code: 'NB-DDDDDD', userId: 'u1', userEmail: 'a@b.c', botId: 'b1', botName: 'Bot', plan: 'pro', amount: 10000 }), err => err.code === 11000);
});

test('order: hitung & daftar per status', async () => {
    const c = await store.orderCounts();
    assert.equal(c.approved, 1);
    assert.equal(c.rejected, 1);
    assert.equal(c.pending, 1);
    assert.equal((await store.listOrders({ status: 'pending' })).length, 1);
    assert.equal(await store.countPendingOrders('u1'), 1);
});

test('users/bots: upsert kepemilikan tanpa status koneksi', async () => {
    await store.upsertUser({ id: 'u9', email: 'a@b.c', name: 'A', picture: null });
    const u = await store.getUserById('u9');
    assert.equal(u.email, 'a@b.c');
    assert.equal(u.tier, 'free');

    await store.insertBot({ id: 'b9', ownerUserId: 'u9', name: 'Bot', prefixes: '["."]' });
    const b = await store.getBot('b9');
    assert.equal(b.owner_user_id, 'u9');
    assert.equal('status' in b, false); // status koneksi TIDAK disalin (prompt B8)
    await store.deleteBot('b9');
    assert.equal(await store.getBot('b9'), null);
});

test('order aktivasi: activated_at kosong sampai ditandai (ACC bisa diulang)', async () => {
    // S-02: satu order pending per user+bot+paket — pakai bot berbeda dari ord_dup
    await store.insertOrder({ id: 'ord_act', code: 'NB-EEEEEE', userId: 'u1', userEmail: 'a@b.c', botId: 'b_act', botName: 'Bot', plan: 'pro', amount: 10000 });
    await store.approveOrder('ord_act', { by: 'admin', expiresAt: 'x' });
    // sudah di-ACC tapi bot service belum berhasil dipasang -> belum "aktif"
    assert.equal((await store.getOrder('ord_act')).activated_at, null);
    await store.markOrderActivated('ord_act');
    const first = (await store.getOrder('ord_act')).activated_at;
    assert.ok(first);
    // ditandai ulang tidak menggeser waktu aktivasi pertama
    await store.markOrderActivated('ord_act');
    assert.equal((await store.getOrder('ord_act')).activated_at, first);
});

test('rate limit: key berbeda tidak saling mengganggu', async () => {
    const cfg = { limit: 1, windowMs: 60_000 };
    assert.equal(await store.rateLimitHit('x:1.1.1.1', cfg), true);
    assert.equal(await store.rateLimitHit('x:1.1.1.1', cfg), false);
    assert.equal(await store.rateLimitHit('x:2.2.2.2', cfg), true); // IP lain tetap boleh
    globalThis.__fakeMongoStore.delete('rate_buckets');
});
