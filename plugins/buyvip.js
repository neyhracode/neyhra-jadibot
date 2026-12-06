// !buyvip / !buyvvip — VIP/VVIP GRUP. Dipakai DI DALAM grup yang mau didaftarkan.
// Alur (pembayaran MANUAL via WhatsApp):
//   1. user ketik !buyvip di grup -> bot membuat pesanan (kode GV-xxxxxx) untuk grup itu
//   2. bot membalas info + link chat admin berisi kode pesanan
//   3. user kirim bukti bayar ke admin; admin ACC di panel /admin (tab "Grup VIP")
//   4. bot mengaktifkan tier di grup itu & mengabari grup. Tier melekat ke grup (tidak bisa dipindah).
// alwaysOn: bisa dipakai di grup mana pun tanpa perlu diaktifkan di dashboard.
// Harga dibaca dinamis dari settings (diatur admin di web, lihat lib/pricing.js):
// promo aktif -> harga normal dicoret (~Rp19.000~) lalu harga promo.
import { DEFAULT_PRICING } from '../lib/pricing.js';

const rupiah = n => `Rp${Number(n).toLocaleString('id-ID')}`;
const fmtDate = iso => new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });

const PERKS = {
    vip: ['• Seluruh anggota grup: limit 200 command/hari', '• Cooldown 1 detik', '• Tanpa pesan sponsor', '• Custom command (alias / ganti nama)'],
    vvip: ['• Seluruh anggota grup: tanpa limit harian', '• Tanpa cooldown', '• Tanpa pesan sponsor', '• Custom command (alias / ganti nama)']
};

export default {
    key: 'buyvip',
    name: 'Beli VIP/VVIP Grup',
    category: 'Info',
    tier: null,
    alwaysOn: true,
    commands: ['buyvip', 'buyvvip'],
    async handler(ctx) {
        const tier = ctx.cmdName === 'buyvvip' ? 'vvip' : 'vip';
        if (!ctx.isGroup) {
            return { text: `Command ini dipakai di DALAM grup yang mau didaftarkan.\nMasukkan bot ke grupnya, lalu ketik ${ctx.prefix}${ctx.cmdName} di sana.` };
        }
        // harga efektif (fallback ke default kalau runner lama tanpa ctx.planPrice)
        const p = ctx.planPrice?.(tier) || { ...DEFAULT_PRICING[tier], base: DEFAULT_PRICING[tier].amount, promo: null };
        const label = tier.toUpperCase();
        const priceText = p.promo
            ? `~${rupiah(p.base)}~ *${rupiah(p.amount)}*${p.promo.label ? ` (${p.promo.label})` : ''}`
            : `*${rupiah(p.amount)}*`;
        const lines = [`⭐ *${label} Grup* — ${priceText} / ${p.days} hari`, ...PERKS[tier], ''];
        if (ctx.groupTier?.until) {
            lines.push(`ℹ️ Grup ini sedang ${ctx.groupTier.tier.toUpperCase()} sampai ${fmtDate(ctx.groupTier.until)}. Memesan ${tier === ctx.groupTier.tier ? 'akan memperpanjang' : 'akan mengganti ke ' + label}.`, '');
        }
        const order = ctx.createGroupOrder?.(tier);
        const admin = String(process.env.ADMIN_WA_NUMBER || '').replace(/\D/g, '');
        if (!order) return { text: lines.join('\n') + 'Pesanan belum bisa dibuat, coba lagi sebentar.' };
        if (!admin) {
            // nomor admin belum diset di bot: pesanan tetap tercatat, user cukup kirim kodenya ke admin
            lines.push(`Pesanan dibuat. Kode pesanan: *${order.code}*`, `Kirim kode ini + bukti bayar ke admin NeyhraBot, lalu tunggu konfirmasi. ${label} otomatis aktif di grup ini.`);
            return { text: lines.join('\n') };
        }
        const msg = [
            `Halo Admin NeyhraBot, saya mau beli ${label} Grup.`, '',
            `*Kode Pesanan:* ${order.code}`,
            `*Grup:* ${order.group_name || '-'}`,
            `*Bot:* ${ctx.botName} (${ctx.botId})`,
            `*Nominal:* ${rupiah(order.amount ?? p.amount)}`, '',
            'Saya akan kirim bukti pembayaran di chat ini.'
        ].join('\n');
        const waUrl = `https://wa.me/${admin}?text=${encodeURIComponent(msg)}`;
        const note = `Kirim bukti bayar di chat admin. Setelah dikonfirmasi, ${label} otomatis aktif di grup ini (tidak bisa dipindah ke grup lain).`;
        // Tombol link (cta_url) — pola nativeFlowInfo yang sama dengan tombol menu v2.
        try {
            await ctx.send(ctx.remoteJid, {
                buttonsMessage: {
                    buttons: [{
                        buttonId: `${ctx.prefix}${ctx.cmdName}`,
                        buttonText: { displayText: 'Chat Admin' },
                        type: 1,
                        nativeFlowInfo: {
                            name: 'cta_url',
                            paramsJson: JSON.stringify({ display_text: 'Chat Admin', url: waUrl, merchant_url: waUrl })
                        }
                    }],
                    contentText: [...lines, `Kode pesanan: *${order.code}*`, '', note].join('\n'),
                    footerText: 'NeyhraBot',
                    headerType: 1
                }
            });
            return null;
        } catch (err) {
            console.error('[buyvip] tombol gagal, kirim teks:', err?.message || err);
        }
        lines.push(`Kode pesanan: *${order.code}*`, 'Chat admin (kirim bukti bayar di sana):', waUrl, '', note);
        return { text: lines.join('\n') };
    }
};
