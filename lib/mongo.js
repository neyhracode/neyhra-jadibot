// MongoDB Atlas untuk web di Vercel (serverless: tanpa disk, tiap request bisa
// instance berbeda). MongoClient disimpan di variabel global modul supaya
// dipakai ulang antar invokasi lambda (jangan buat koneksi baru per request),
// maxPoolSize kecil. Dipakai lewat adapter db (getDb) supaya gampang dites:
// test menyuntik fake driver dengan antarmuka Mongo yang sama.
import { MongoClient } from 'mongodb';

const g = globalThis;

export const connectMongo = async (uri = process.env.MONGODB_URI) => {
    if (!uri) throw new Error('MONGODB_URI belum diset');
    if (g.__neyhraMongoClient) return g.__neyhraMongoClient;
    const client = new MongoClient(uri, {
        maxPoolSize: 5,
        minPoolSize: 0,
        serverSelectionTimeoutMS: 8_000,
        connectTimeoutMS: 8_000
    });
    await client.connect();
    g.__neyhraMongoClient = client;
    return client;
};

// db name dari connection string default 'neyhrabot'
export const getDb = async (client = g.__neyhraMongoClient) => {
    if (!client) client = await connectMongo();
    return client.db(process.env.MONGODB_DB || 'neyhrabot');
};

// Suntikan fake client (test) — semua fungsi lapisan data lewat getDb.
export const setMongoClientForTests = client => {
    g.__neyhraMongoClient = client;
};

// Index unik yang dibutuhkan (dijalankan sekali saat cold start):
//  - users: email unik
//  - orders: id & code unik; (status, created_at) untuk antrean admin
//  - oauth_states / rate_buckets: TTL index (expireAfterSeconds)
export const ensureIndexes = async db => {
    await db.collection('users').createIndex({ email: 1 }, { unique: true });
    await db.collection('users').createIndex({ id: 1 }, { unique: true });
    await db.collection('users').createIndex({ account_id: 1 }, { unique: true, sparse: true });
    await db.collection('wa_verifications').createIndex({ user_id: 1 }, { unique: true });
    await db.collection('wa_verifications').createIndex(
        { expiresAt: 1 }, { expireAfterSeconds: 0 }
    );
    await db.collection('bots').createIndex({ id: 1 }, { unique: true });
    await db.collection('bots').createIndex({ owner_user_id: 1 });
    await db.collection('orders').createIndex({ id: 1 }, { unique: true });
    await db.collection('orders').createIndex({ code: 1 }, { unique: true });
    await db.collection('orders').createIndex({ status: 1, created_at: -1 });
    await db.collection('orders').createIndex({ user_id: 1, created_at: -1 });
    // S-02: satu order pending per user+bot+paket — dua checkout bersamaan tidak bisa
    // membuat dua order pending (index partial unik; hanya dokumen pending yang diindeks).
    await db.collection('orders').createIndex(
        { user_id: 1, bot_id: 1, plan: 1 },
        { unique: true, partialFilterExpression: { status: 'pending' } }
    );
    // T-03: pengurutan daftar bot tanpa memindai seluruh koleksi.
    await db.collection('bots').createIndex({ created_at: -1 });
    await db.collection('oauth_states').createIndex(
        { expiresAt: 1 }, { expireAfterSeconds: 0 }
    );
    await db.collection('settings').createIndex({ id: 1 }, { unique: true });
    await db.collection('rate_buckets').createIndex({ key: 1 }, { unique: true });
    await db.collection('rate_buckets').createIndex(
        { expiresAt: 1 }, { expireAfterSeconds: 0 }
    );
};
