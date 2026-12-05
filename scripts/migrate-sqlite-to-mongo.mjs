// Migrasi SQLite lama (data/web.db) -> MongoDB Atlas. Sekali jalan, opsional.
// Butuh: npm i --no-save better-sqlite3   (tidak ada di dependencies web agar Vercel ringan)
// Jalankan sekali sebelum deploy Vercel:
//   MONGODB_URI="mongodb+srv://..." node scripts/migrate-sqlite-to-mongo.mjs
//
// Yang dipindah: users, bots (mirror kepemilikan). Invoice Tripay lama TIDAK dipindah
// (sistem pembayaran sekarang manual via WhatsApp, collection `orders`). Skema field
// dipertahankan (snake_case) seperti definisi lweb/lib/store.js.
// oauth_states & rate_buckets tidak perlu dimigrasi (efemeral, TTL).
import Database from 'better-sqlite3';
import fs from 'node:fs';
import { MongoClient } from 'mongodb';

const uri = process.env.MONGODB_URI;
const SRC = process.env.SQLITE_WEB_DB || 'data/web.db';
const DB_NAME = process.env.MONGODB_DB || 'neyhrabot';

if (!uri) {
    console.error('Set MONGODB_URI dulu (lihat .env.web.example)');
    process.exit(1);
}
if (!fs.existsSync(SRC)) {
    console.error(`File SQLite tidak ada: ${SRC} (jalankan di folder web yang punya data/web.db lama)`);
    process.exit(1);
}

const sqlite = new Database(SRC, { readonly: true });
const client = new MongoClient(uri, { maxPoolSize: 5 });
await client.connect();
const db = client.db(DB_NAME);

// index unik dulu supaya upsert aman
await db.collection('users').createIndex({ id: 1 }, { unique: true });
await db.collection('users').createIndex({ email: 1 }, { unique: true });
await db.collection('bots').createIndex({ id: 1 }, { unique: true });
await db.collection('bots').createIndex({ owner_user_id: 1 });
await db.collection('oauth_states').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
await db.collection('rate_buckets').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const users = sqlite.prepare('SELECT * FROM users').all();
const bots = sqlite.prepare('SELECT * FROM bots').all();

// upsert berdasarkan id supaya skrip aman dijalankan ulang
for (const u of users) {
    await db.collection('users').updateOne(
        { id: u.id },
        { $set: { id: u.id, email: u.email, name: u.name, picture: u.picture, tier: u.tier, tier_until: u.tier_until, created_at: u.created_at } },
        { upsert: true }
    );
}
for (const b of bots) {
    await db.collection('bots').updateOne(
        { id: b.id },
        { $set: { id: b.id, owner_user_id: b.owner_user_id, name: b.name, number: b.number, prefixes: b.prefixes, owner_number: b.owner_number, plan: b.plan, expires_at: b.expires_at, created_at: b.created_at } },
        { upsert: true }
    );
}

console.log(`migrasi selesai: users=${users.length} bots=${bots.length}`);
console.log(`SQLITE LAMA (${SRC}) TIDAK dihapus — hapus manual kalau sudah yakin.`);
sqlite.close();
await client.close();
