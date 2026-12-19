// Lapisan data web: users / bots / orders / oauth_states / rate_buckets di Mongo.
// Skema dipetakan dari tabel SQLite lama (field snake_case sama supaya migrasi 1:1).
//
// Serverless: SEMUA fungsi async lewat getDb() (client global reuse).
// Kepemilikan bot tetap di sini (source of truth ownership); STATUS koneksi
// tidak pernah disalin ke sini — status selalu dari bot service (prompt B8).
import crypto from 'node:crypto';

import { getDb, ensureIndexes, connectMongo, setMongoClientForTests } from './mongo.js';
import { DEFAULT_PRICING, sanitizePricing } from './pricing.js';

export { getDb, ensureIndexes, connectMongo, setMongoClientForTests };

// Harga paket default (kompatibilitas lama). Harga EFektif kini dibaca dari
// koleksi settings (dokumen id 'pricing') yang diatur admin di /admin.
export const PLAN_PRICE = DEFAULT_PRICING;

// ── settings: harga & promo (web = sumber kebenaran, d dorong ke bot) ──
// Satu dokumen { id:'pricing', plans:{...}, updated_at, updated_by }.
// Dokumen hilang/rusak -> default; sanitizePricing selalu mengembalikan
// struktur lengkap semua plan.
export async function getPricingDoc() {
    const db = await getDb();
    const doc = await db.collection('settings').findOne({ id: 'pricing' });
    return doc
        ? { plans: sanitizePricing(doc.plans), updated_at: doc.updated_at ?? null, updated_by: doc.updated_by ?? null }
        : { plans: DEFAULT_PRICING, updated_at: null, updated_by: null };
}

export async function savePricingDoc(plans, by = null) {
    const db = await getDb();
    const doc = { id: 'pricing', plans: sanitizePricing(plans), updated_at: new Date().toISOString(), updated_by: by };
    await db.collection('settings').updateOne({ id: 'pricing' }, { $set: doc }, { upsert: true });
    return doc;
}

// ── settings: katalog plugin & command (persisten di MongoDB untuk Vercel serverless) ──
// Satu dokumen { id:'plugin_catalog', catalog:{schemaVersion,plugins,commands,categories}, hash, updated_at, source }.
export const isValidCatalogPayload = data =>
    !!(data && typeof data === 'object'
        && Array.isArray(data.plugins)
        && Array.isArray(data.commands)
        && Array.isArray(data.categories));

export async function getCatalogDoc() {
    const db = await getDb();
    const doc = await db.collection('settings').findOne({ id: 'plugin_catalog' }, { projection: { _id: 0 } });
    if (!doc || !isValidCatalogPayload(doc.catalog)) return null;
    return {
        catalog: doc.catalog,
        hash: doc.hash || null,
        updated_at: doc.updated_at || null,
        source: doc.source || 'mongo'
    };
}

export async function saveCatalogDoc(catalog, source = 'bot-pull') {
    if (!isValidCatalogPayload(catalog)) {
        throw Object.assign(new Error('Format katalog plugin tidak valid'), { statusCode: 400 });
    }
    const clean = {
        schemaVersion: Number(catalog.schemaVersion || 1),
        plugins: catalog.plugins,
        commands: catalog.commands,
        categories: catalog.categories
    };
    const hash = crypto.createHash('sha256').update(JSON.stringify(clean)).digest('hex').slice(0, 16);
    const db = await getDb();
    const doc = {
        id: 'plugin_catalog',
        catalog: clean,
        hash,
        updated_at: new Date().toISOString(),
        source
    };
    await db.collection('settings').updateOne({ id: 'plugin_catalog' }, { $set: doc }, { upsert: true });
    return doc;
}

export const newId = prefix => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;

// ID akun acak non-sekuensial (tidak bisa ditebak / di-enumerate): NH-XXXXXXXX
const ACC_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const generateAccountId = () => {
    const bytes = crypto.randomBytes(8);
    let out = 'NH-';
    for (let i = 0; i < 8; i++) out += ACC_ALPHABET[bytes[i] % ACC_ALPHABET.length];
    return out;
};

// ── users ────────────────────────────────────────────────
export async function getUserById(id) {
    const db = await getDb();
    return db.collection('users').findOne({ id });
}

export async function getUsersByIds(ids) {
    const uniq = [...new Set((ids || []).filter(Boolean))];
    if (!uniq.length) return [];
    const db = await getDb();
    return db.collection('users')
        .find({ id: { $in: uniq } }, { projection: { _id: 0, id: 1, account_id: 1, name: 1, email: 1, wa_number: 1 } })
        .toArray();
}

export async function ensureUserAccountId(user) {
    if (!user?.id) return null;
    if (user.account_id) return user.account_id;
    const db = await getDb();
    for (let attempt = 0; attempt < 5; attempt++) {
        const candidate = generateAccountId();
        try {
            await db.collection('users').updateOne(
                { id: user.id, $or: [{ account_id: { $exists: false } }, { account_id: null }, { account_id: '' }] },
                { $set: { account_id: candidate } }
            );
            const fresh = await db.collection('users').findOne({ id: user.id }, { projection: { account_id: 1 } });
            if (fresh?.account_id) return fresh.account_id;
        } catch (err) {
            if (err?.code === 11000) continue; // tabrakan sangat langka -> ulangi
            throw err;
        }
    }
    throw new Error('gagal membuat ID akun unik');
}

export async function upsertUser({ id, email, name, picture }) {
    const db = await getDb();
    const accountId = generateAccountId();
    await db.collection('users').updateOne(
        { id },
        {
            $set: { id, email, name, picture },
            $setOnInsert: {
                account_id: accountId,
                tier: 'free',
                tier_until: null,
                wa_number: null,
                wa_verified_at: null,
                session_version: 0,
                created_at: new Date().toISOString()
            }
        },
        { upsert: true }
    );
    const existing = await db.collection('users').findOne({ id }, { projection: { id: 1, account_id: 1 } });
    if (existing && !existing.account_id) await ensureUserAccountId(existing);
}

export async function setUserWaNumber(userId, phone) {
    const db = await getDb();
    const now = new Date().toISOString();
    await db.collection('users').updateOne(
        { id: userId },
        { $set: { wa_number: phone, wa_verified_at: now } }
    );
    return { wa_number: phone, wa_verified_at: now };
}

export async function clearUserWaNumber(userId) {
    const db = await getDb();
    await db.collection('users').updateOne(
        { id: userId },
        { $set: { wa_number: null, wa_verified_at: null } }
    );
}

// ── wa_verifications (OTP tautan WhatsApp, TTL 5 menit di MongoDB) ──
export async function putWaVerification({ userId, phone, codeHash, expiresAt }) {
    const db = await getDb();
    const now = new Date();
    await db.collection('wa_verifications').updateOne(
        { user_id: userId },
        {
            $set: {
                user_id: userId,
                phone,
                code_hash: codeHash,
                attempts: 0,
                sent_at: now,
                expiresAt
            }
        },
        { upsert: true }
    );
}

export async function getWaVerification(userId) {
    const db = await getDb();
    return db.collection('wa_verifications').findOne({ user_id: userId }, { projection: { _id: 0 } });
}

export async function incWaVerificationAttempts(userId) {
    const db = await getDb();
    const doc = await db.collection('wa_verifications').findOneAndUpdate(
        { user_id: userId },
        { $inc: { attempts: 1 } },
        { returnDocument: 'after' }
    );
    return doc?.attempts ?? 1;
}

export async function deleteWaVerification(userId) {
    const db = await getDb();
    await db.collection('wa_verifications').deleteOne({ user_id: userId });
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
                mode: b.mode === 'store' ? 'store' : 'classic',
                number: b.number ?? null,
                prefixes: b.prefixes ?? ['.'], // Fase 2: array (migrasi dari string JSON)
                owner_number: b.ownerNumber ?? null,
                plan: b.plan || 'free',
                allow_self: b.allowSelf === true,
                paused: b.paused === true
            },
            $setOnInsert: { created_at: new Date().toISOString() }
        },
        { upsert: true }
    );
}

// Daftar bot untuk admin (cari nama/nomor/id), terbaru dulu.
// T-03: filter q dan owner dijalankan DI MONGO (index owner_user_id + created_at),
// bukan memindai 500 dokumen lalu memfilter di memori.
export async function listBotsAdmin({ q = '', ownerUserId = null, limit = 30 } = {}) {
    const db = await getDb();
    const needle = String(q).trim().toLowerCase();
    const query = {};
    if (ownerUserId) query.owner_user_id = ownerUserId;
    if (needle) {
        const rx = { $regex: needle, $options: 'i' };
        query.$or = [{ name: rx }, { number: rx }, { id: rx }, { owner_number: rx }];
    }
    return db.collection('bots')
        .find(query, { projection: { _id: 0 } })
        .sort({ created_at: -1 })
        .limit(Math.max(1, Math.min(Number(limit) || 30, 500)))
        .toArray();
}

export async function setBotPlan(id, plan) {
    const db = await getDb();
    await db.collection('bots').updateOne({ id }, { $set: { plan } });
}

// S-06: set plan + expires_at mirror sekaligus (dipakui /api/internal/bots/plan-sync).
export async function setBotPlanExpiry(id, plan, expiresAt) {
    const db = await getDb();
    await db.collection('bots').updateOne({ id }, { $set: { plan, expires_at: expiresAt ?? null } });
}

export async function updateBot(id, fields) {
    const db = await getDb();
    const $set = {};
    if (fields.name !== undefined) $set.name = fields.name;
    if (fields.mode !== undefined) $set.mode = fields.mode === 'store' ? 'store' : 'classic';
    if (fields.prefixes !== undefined) $set.prefixes = fields.prefixes;
    if (fields.ownerNumber !== undefined) $set.owner_number = fields.ownerNumber;
    // T-06: number/allow_self/paused sebelumnya dibuang diam-diam -> mirror Mongo
    // tidak pernah menerima pengaturan, dan hasil restore kehilangan pengaturannya.
    if (fields.number !== undefined) $set.number = fields.number ?? null;
    if (fields.allow_self !== undefined) $set.allow_self = fields.allow_self === true;
    if (fields.paused !== undefined) $set.paused = fields.paused === true;
    if (Object.keys($set).length) await db.collection('bots').updateOne({ id }, { $set });
}

export async function deleteBot(id) {
    const db = await getDb();
    await db.collection('bots').deleteOne({ id });
}

// ── orders (pembayaran manual via WhatsApp) ───────────────
// status: pending -> approved | rejected. `activated_at` kosong selama paket
// belum benar-benar terpasang di bot service (approve bisa diulang aman).
export async function insertOrder(o) {
    const db = await getDb();
    const doc = {
        id: o.id,
        code: o.code,
        user_id: o.userId,
        user_email: o.userEmail,
        user_name: o.userName ?? null,
        bot_id: o.botId,
        bot_name: o.botName,
        bot_number: o.botNumber ?? null,
        plan: o.plan,
        amount: o.amount,
        // snapshot harga saat order dibuat: harga normal (untuk tampilan promo
        // di coret) + durasi paket saat itu
        base_amount: o.baseAmount ?? null,
        days: o.days ?? null,
        status: 'pending',
        created_at: new Date().toISOString(),
        decided_at: null,
        decided_by: null,
        note: null,
        expires_at: null,
        activated_at: null
    };
    await db.collection('orders').insertOne(doc);
    return doc;
}

export async function getOrder(id) {
    const db = await getDb();
    return db.collection('orders').findOne({ id }, { projection: { _id: 0 } });
}

export async function findPendingOrder({ userId, botId, plan }) {
    const db = await getDb();
    return db.collection('orders').findOne({ user_id: userId, bot_id: botId, plan, status: 'pending' }, { projection: { _id: 0 } });
}

export async function countPendingOrders(userId) {
    const db = await getDb();
    return db.collection('orders').countDocuments({ user_id: userId, status: 'pending' });
}

// status: 'pending' | 'approved' | 'rejected' | undefined (semua)
export async function listOrders({ status, userId, limit = 100 } = {}) {
    const db = await getDb();
    const q = {};
    if (status) q.status = status;
    if (userId) q.user_id = userId;
    return db.collection('orders')
        .find(q, { projection: { _id: 0 } })
        .sort({ created_at: -1 })
        .limit(limit)
        .toArray();
}

export async function orderCounts() {
    const db = await getDb();
    const [pending, approved, rejected] = await Promise.all(
        ['pending', 'approved', 'rejected'].map(status => db.collection('orders').countDocuments({ status }))
    );
    return { pending, approved, rejected };
}

// pending -> approved, kondisional (race-safe: dua admin klik bersamaan, hanya satu menang).
export async function approveOrder(id, { by, expiresAt, at = new Date().toISOString() }) {
    const db = await getDb();
    const r = await db.collection('orders').updateOne(
        { id, status: 'pending' },
        { $set: { status: 'approved', decided_at: at, decided_by: by, expires_at: expiresAt } }
    );
    return r.modifiedCount === 1;
}

export async function rejectOrder(id, { by, note = null, at = new Date().toISOString() }) {
    const db = await getDb();
    const r = await db.collection('orders').updateOne(
        { id, status: 'pending' },
        { $set: { status: 'rejected', decided_at: at, decided_by: by, note } }
    );
    return r.modifiedCount === 1;
}

// Paket sudah benar-benar dipasang di bot service. Selama null, approve yang diulang
// akan mencoba aktivasi lagi (pembayaran tidak boleh hilang).
export async function markOrderActivated(id) {
    const db = await getDb();
    await db.collection('orders').updateOne(
        { id, activated_at: null },
        { $set: { activated_at: new Date().toISOString() } }
    );
}

// ── T-04: gerbang klaim aktivasi atomik ──
// Dua admin menekan ACC bersamaan dulu-duluan menjalankan aktivasi ganda
// (setPlan + restart 2x). activated_at dipakai sebagai kunci CAS:
//  - null            -> bebas diklaim (updateOne kondisional, hanya SATU yang menang)
//  - terisi & segar   -> ditolak (idempotent); pengambil alih menunggu klaim basi
//  - terisi & basi    -> boleh diambil alih (proses sebelumnya mati di tengah jalan)
// Klaim dilepas (release) bila aktivasi gagal supaya ACC bisa diulang.
const ACTIVATION_CLAIM_STALE_MS = 2 * 60_000;

export async function claimOrderActivation(id, { now = Date.now() } = {}) {
    const db = await getDb();
    const order = await getOrder(id);
    if (!order || order.status !== 'approved') return false;
    if (order.activated_at) {
        const age = now - Date.parse(order.activated_at);
        if (!Number.isFinite(age) || age < ACTIVATION_CLAIM_STALE_MS) return false; // masih segar: tolak
        // klaim basi: ambil alih dengan CAS atas nilai lama
        const r = await db.collection('orders').updateOne(
            { id, activated_at: order.activated_at },
            { $set: { activated_at: new Date(now).toISOString() } }
        );
        return r.modifiedCount === 1;
    }
    const r = await db.collection('orders').updateOne(
        { id, activated_at: null },
        { $set: { activated_at: new Date(now).toISOString() } }
    );
    return r.modifiedCount === 1;
}

// Aktivasi gagal -> lepas gerbang supaya ACC bisa dicoba ulang.
export async function releaseOrderActivation(id) {
    const db = await getDb();
    const r = await db.collection('orders').updateOne(
        { id, activated_at: { $ne: null } },
        { $set: { activated_at: null } }
    );
    return r.modifiedCount === 1;
}

// S-08: naikkan versi sesi — menggugurkan SEMUA cookie user itu (semua perangkat).
export async function bumpUserSessionVersion(id) {
    const db = await getDb();
    await db.collection('users').updateOne({ id }, { $inc: { session_version: 1 } });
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
// Jendela tetap per (key, slot waktu). Satu findOneAndUpdate upsert = atomik,
// jadi hitungan tidak hilang walau banyak instance Vercel menyentuh bucket yang
// sama. Index unik `key` + retry sekali menutup race upsert pertama.
export async function rateLimitHit(key, { limit, windowMs }, attempt = 0) {
    const db = await getDb();
    const now = Date.now();
    const slot = Math.floor(now / windowMs);
    try {
        const doc = await db.collection('rate_buckets').findOneAndUpdate(
            { key: `${key}:${slot}` },
            {
                $inc: { count: 1 },
                $setOnInsert: { created_at: new Date(now).toISOString(), expiresAt: new Date((slot + 1) * windowMs + 60_000) }
            },
            { upsert: true, returnDocument: 'after' }
        );
        return (doc?.count ?? 1) <= limit;
    } catch (err) {
        if (err?.code === 11000 && attempt < 1) return rateLimitHit(key, { limit, windowMs }, attempt + 1);
        throw err;
    }
}
