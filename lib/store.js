// Lapisan data web: users / bots / invoices / oauth_states / rate_buckets di Mongo.
// Skema dipetakan dari tabel SQLite lama (field snake_case sama supaya migrasi 1:1).
//
// Serverless: SEMUA fungsi async lewat getDb() (client global reuse).
// Kepemilikan bot tetap di sini (source of truth ownership); STATUS koneksi
// tidak pernah disalin ke sini — status selalu dari bot service (prompt B8).
import crypto from 'node:crypto';

import { getDb, ensureIndexes, connectMongo, setMongoClientForTests } from './mongo.js';

export { getDb, ensureIndexes, connectMongo, setMongoClientForTests };

export const PLAN_PRICE = {
    pro: { amount: 10000, days: 30 },
    vip: { amount: 19000, days: 30 },
    vvip: { amount: 30000, days: 30 },
    premium: { amount: 15000, days: 30 }
};

export const newId = prefix => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;

// ── users ────────────────────────────────────────────────
export async function getUserById(id) {
    const db = await getDb();
    return db.collection('users').findOne({ id });
}

export async function upsertUser({ id, email, name, picture }) {
    const db = await getDb();
    await db.collection('users').updateOne(
        { id },
        {
            $set: { id, email, name, picture },
            $setOnInsert: { tier: 'free', tier_until: null, created_at: new Date().toISOString() }
        },
        { upsert: true }
    );
}

// ── bots (mirror kepemilikan saja; tanpa status koneksi) ──
export async function getBot(id) {
    const db = await getDb();
    return db.collection('bots').findOne({ id }, { projection: { _id: 0 } });
}

export async function insertBot(b) {
    const db = await getDb();
    await db.collection('bots').updateOne(
        { id: b.id },
        {
            $set: {
                id: b.id,
                owner_user_id: b.ownerUserId,
                name: b.name,
                number: b.number ?? null,
                prefixes: b.prefixes ?? '["."]',
                owner_number: b.ownerNumber ?? null,
                plan: b.plan || 'free'
            },
            $setOnInsert: { created_at: new Date().toISOString() }
        },
        { upsert: true }
    );
}

export async function deleteBot(id) {
    const db = await getDb();
    await db.collection('bots').deleteOne({ id });
}

// ── invoices ─────────────────────────────────────────────
export async function insertInvoice(inv) {
    const db = await getDb();
    await db.collection('invoices').insertOne({
        id: inv.id,
        user_id: inv.userId,
        bot_id: inv.botId,
        plan: inv.plan,
        amount: inv.amount,
        status: inv.status || 'pending',
        qr_image: inv.qrImage ?? null,
        payment_url: inv.paymentUrl ?? null,
        created_at: new Date().toISOString(),
        paid_at: null
    });
}

export async function getInvoice(id) {
    const db = await getDb();
    return db.collection('invoices').findOne({ id });
}

// Idempotensi webhook: updateOne kondisional (hanya dari pending -> paid),
// race-safe lintas instance berkat kondisi status; index unik di `id`.
export async function markInvoicePaid(id, paidAt) {
    const db = await getDb();
    const r = await db.collection('invoices').updateOne(
        { id, status: 'pending' },
        { $set: { status: 'paid', paid_at: paidAt } }
    );
    return r.modifiedCount === 1;
}

export async function markInvoiceFailed(id) {
    const db = await getDb();
    await db.collection('invoices').updateOne(
        { id, status: 'pending' },
        { $set: { status: 'failed' } }
    );
}

// ── oauth_states (serverless: tidak boleh Map di memori) ──
// Disimpan sebagai { state, verifier, created_at, expiresAt } dengan TTL index.
export async function putOauthState(state, verifier) {
    const db = await getDb();
    await db.collection('oauth_states').insertOne({
        state,
        verifier,
        created_at: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 10 * 60_000)
    });
}

export async function takeOauthState(state) {
    const db = await getDb();
    const doc = await db.collection('oauth_states').findOneAndDelete({ state });
    return doc ?? null;
}

// ── rate limit lintas instance (tanpa Redis) ────────────
// findOneAndUpdate $inc: atomik, jadi limit berlaku lintas instance Vercel.
// Bucket diberi expiresAt jendela; TTL index membersihkan otomatis.
export async function rateLimitHit(key, { limit, windowMs }) {
    const db = await getDb();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + windowMs);
    // coba bucket yang masih hidup; kalau tidak ada, insert baru dengan jendela penuh
    const existing = await db.collection('rate_buckets').findOneAndUpdate(
        { key, expiresAt: { $gt: now } },
        { $inc: { count: 1 } },
        { returnDocument: 'after' }
    );
    if (existing) return existing.count <= limit;

    await db.collection('rate_buckets').replaceOne(
        { key },
        { key, count: 1, created_at: now.toISOString(), expiresAt },
        { upsert: true }
    );
    return 1 <= limit;
}
