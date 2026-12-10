// Pembayaran MANUAL via WhatsApp. Tidak ada payment gateway / webhook.
// Alur: user buat order di dashboard -> dapat kode + link wa.me berisi pesan
// berformat -> user chat admin & kirim bukti bayar -> admin cek, lalu ACC di /admin.
// Semua fungsi di sini murni (dites langsung di test/).
import crypto from 'node:crypto';

// Perbandingan waktu-konstan; aman untuk panjang berbeda / nilai kosong.
export const safeEqual = (a, b) => {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const A = Buffer.from(a);
    const B = Buffer.from(b);
    return A.length === B.length && crypto.timingSafeEqual(A, B);
};

// Tanpa 0/O/1/I/L supaya mudah dibaca & diketik admin.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const makeOrderCode = () => {
    const bytes = crypto.randomBytes(6);
    let s = '';
    for (const b of bytes) s += CODE_ALPHABET[b % CODE_ALPHABET.length];
    return `NB-${s}`;
};

export const rupiah = n => `Rp${Number(n).toLocaleString('id-ID')}`;

export const PLAN_LABEL = {
    pro: 'Jadibot Pro (30 hari)',
    vip: 'VIP Grup (30 hari)',
    vvip: 'VVIP Grup (30 hari)',
    premium: 'Premium (30 hari)'
};

// Label paket dengan durasi aktual dari pengaturan harga (30 hari default).
export const planLabel = (plan, days) => {
    const base = { pro: 'Jadibot Pro', vip: 'VIP Grup', vvip: 'VVIP Grup', premium: 'Premium' }[plan] || plan;
    return `${base} (${days ?? 30} hari)`;
};

// Format pesan yang masuk ke chat admin. Format tetap (admin tinggal cari kode NB-xxxxxx).
// opts.base (harga normal) > amount = harga promo: tampilkan keduanya supaya admin
// langsung tahu nominal yang harus dibayar user.
export const buildOrderMessage = ({ code, plan, amount, base, days, botName, botNumber, email }) => [
    'Halo Admin NeyhraBot, saya mau beli paket.',
    '',
    `*Kode Order:* ${code}`,
    `*Paket:* ${days ? planLabel(plan, days) : (PLAN_LABEL[plan] || plan)}`,
    `*Bot:* ${botName}${botNumber ? ` (${botNumber})` : ''}`,
    `*Email Akun:* ${email}`,
    `*Nominal:* ${rupiah(amount)}${base > amount ? ` (harga promo, normal ${rupiah(base)})` : ''}`,
    '',
    'Saya akan kirim bukti pembayaran di chat ini.'
].join('\n');

export const buildWaLink = (adminNumber, message) =>
    `https://wa.me/${String(adminNumber).replace(/\D/g, '')}?text=${encodeURIComponent(message)}`;
