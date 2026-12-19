// Migrasi sekali jalan (Fase 2): kolom `prefixes` koleksi `bots` di MongoDB
// dari STRING JSON ('[".","!"]') menjadi ARRAY asli ['.','!'] — menghapus
// representasi ganda yang jadi akar bug K-01.
//
// Idempoten: dokumen yang prefixes-nya sudah array dilewati; aman dijalankan
// berulang. Jalankan SEKALI setelah deploy web versi baru:
//   MONGODB_URI=mongodb+srv://... node scripts/migrate-prefixes-array.mjs
//
// String rusak yang tidak terparse -> ['.'] (default paling umum) + peringatan;
// string valid tapi isinya tidak layak -> [] via toPrefixArray — dicek ulang.
import { toPrefixArray } from '../lib/serializers.js';

async function main() {
    const { connectMongo, getDb } = await import('../lib/mongo.js');
    await connectMongo();
    const db = await getDb();
    const all = await db.collection('bots').find({}, { projection: { _id: 0, id: 1, prefixes: 1 } }).toArray();
    let migrated = 0, skipped = 0, fixed = 0;
    for (const doc of all) {
        if (Array.isArray(doc.prefixes)) { skipped++; continue; }
        const parsed = toPrefixArray(doc.prefixes);
        // toPrefixArray([]) untuk string rusak; jangan tinggalkan bot tanpa prefix
        // aktif sama sekali -> default ['.'] supaya command tetap bisa dipakai.
        const next = parsed.length ? parsed : ['.'];
        if (!parsed.length && doc.prefixes != null) {
            console.warn(`[migrate] prefixes bot ${doc.id} tidak terbaca (${JSON.stringify(doc.prefixes).slice(0, 40)}) -> default ['.']`);
            fixed++;
        }
        await db.collection('bots').updateOne({ id: doc.id }, { $set: { prefixes: next } });
        migrated++;
    }
    console.log(`[migrate] selesai: ${migrated} dokumen dikonversi, ${skipped} sudah array (dilewati), ${fixed} diberi default ['.']).`);
    console.log('[migrate] jalankan ulang bebas — idempoten.');
    process.exit(0);
}

main().catch(err => {
    console.error('[migrate] gagal:', err?.message || err);
    process.exit(1);
});
