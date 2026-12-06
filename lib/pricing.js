// Harga paket & promo — modul MURNI (tanpa I/O) supaya bisa dipakai web dan bot
// sekaligus serta dites langsung. File ini identik di web/lib/pricing.js dan
// bot/lib/pricing.js; ubah keduanya bersamaan kalau ada perubahan.
//
// Bentuk dokumen harga (disimpan utuh, web = sumber kebenaran, d dorong ke bot):
//   {
//     pro:      { amount: 10000, days: 30,  promo: null | { price, label, until } },
//     vip:      { amount: 19000, days: 30,  promo: ... },
//     vvip:     { amount: 30000, days: 30,  promo: ... },
//     premium:  { amount: 15000, days: 30,  promo: ... },   // bulanan
//     premium3: { amount: 45000, months: 3, promo: ... },   // hanya tampilan web
//     premium12:{ amount: 155000, months: 12, promo: ... }
//   }
//   promo.price  = harga jual efektif (WAJIB < amount, kalau tidak promo dibuang)
//   promo.label  = teks badge, mis. "PROMO RILIS" (maks 40 karakter)
//   promo.until  = ISO date opsional; habis masa itu promo otomatis mati.
// premium3/premium12 hanya tampilan harga di web (command !buypremium ada di bot);
// durasinya tetap (3/12 bulan) dan tidak diedit admin.

export const PLAN_KEYS = ['pro', 'vip', 'vvip', 'premium', 'premium3', 'premium12'];

export const PLAN_NAME = {
    pro: 'Jadibot Pro',
    vip: 'VIP Grup',
    vvip: 'VVIP Grup',
    premium: 'Premium Bulanan',
    premium3: 'Premium 3 Bulan',
    premium12: 'Premium 1 Tahun'
};

// Nilai bawaan = harga yang sebelumnya hard-code di kode (jangan berubah diam-diam).
export const DEFAULT_PRICING = {
    pro: { amount: 10000, days: 30 },
    vip: { amount: 19000, days: 30 },
    vvip: { amount: 30000, days: 30 },
    premium: { amount: 15000, days: 30 },
    premium3: { amount: 45000, months: 3 },
    premium12: { amount: 155000, months: 12 }
};

const AMOUNT_MAX = 100_000_000; // seratus juta rupiah per paket, cukup longgar
const LABEL_MAX = 40;

const int = v => {
    const n = Math.floor(Number(v));
    return Number.isFinite(n) ? n : null;
};

// Tanggal "2026-12-31" dianggap berlaku SAMPAI HABIS hari itu (23:59:59.999),
// bukan tepat tengah malam awal hari. Input ISO lengkap dipakai apa adanya.
const parseUntil = raw => {
    if (raw == null || raw === '') return null;
    const t = Date.parse(raw);
    if (Number.isNaN(t)) return null;
    const endOfDay = typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.trim()) ? t + 864e5 - 1 : t;
    return new Date(endOfDay).toISOString();
};

// Promo valid: harga 1..amount-1. until yang tidak terbaca dibuang (promo jalan tanpa batas).
const sanitizePromo = (raw, amount) => {
    if (!raw || typeof raw !== 'object') return null;
    const price = int(raw.price);
    if (price == null || price < 1 || price >= amount) return null;
    const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim().slice(0, LABEL_MAX) : 'PROMO';
    return { price, label, until: parseUntil(raw.until) };
};

export const promoActive = (promo, now = Date.now()) =>
    !!promo && (!promo.until || Date.parse(promo.until) > now);

// Normalisasi + validasi dokumen harga dari input bebas (body admin / baris DB):
// plan tak dikenal dibuang, plan yang absen pakai default, nilai tak valid jatuh
// ke default plan itu. Hasil selalu bentuk rapi & aman dipakai.
export const sanitizePricing = raw => {
    const out = {};
    const src = raw && typeof raw === 'object' ? raw : {};
    for (const key of PLAN_KEYS) {
        const def = DEFAULT_PRICING[key];
        const p = src[key] && typeof src[key] === 'object' ? src[key] : def;
        const amount = int(p.amount);
        const o = {
            amount: amount != null && amount >= 0 && amount <= AMOUNT_MAX ? amount : def.amount
        };
        if (def.days != null) {
            const days = int(p.days);
            o.days = days != null && days >= 1 && days <= 3650 ? days : def.days;
        } else {
            o.months = def.months; // durasi paket 3/12 bulan: tetap, bukan milik admin
        }
        o.promo = sanitizePromo(p.promo, o.amount); // promo kedaluwarsa tetap disimpan; tampilan yang menyaring
        out[key] = o;
    }
    return out;
};

// Harga efektif sebuah plan: promo aktif -> harga promo, selain itu harga normal.
// { amount, base, days?, months?, promo: {price,label,until} | null }
export const effectivePrice = (def, now = Date.now()) => {
    const promo = def && promoActive(def.promo, now) ? def.promo : null;
    const out = { amount: promo ? promo.price : def.amount, base: def.amount, promo };
    if (def.days != null) out.days = def.days;
    if (def.months != null) out.months = def.months;
    return out;
};

export const rupiah = n => `Rp${Number(n).toLocaleString('id-ID')}`;
