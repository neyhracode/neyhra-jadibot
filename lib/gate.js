// Gate command: pengecekan berurutan per pesan (Fase 2, aturan prompt):
//   sesi aktif -> grup diaktifkan -> plugin aktif utk grup -> tier cukup ->
//   limit harian -> cooldown per user.
// Semua logika murni (tanpa I/O) supaya bisa dites dengan node --test.

export const LIMITS_PER_DAY = { free: 20, pro: 100, vip: 200, vvip: 100000, premium: 100000 };
export const COOLDOWN_SECONDS = { free: 3, pro: 2, vip: 1, vvip: 0, premium: 0 };

// tier plugin: null/undefined = semua tier boleh. Umumnya tier plugin menunjuk
// paket yang DIJUAL fitur itu, jadi "cukup" = plan >= tier plugin. Premium
// (akun pribadi) dianggap setara vvip untuk fitur bot.
export const pluginRank = tier => (tier == null ? 0 : ({ free: 0, pro: 1, vip: 2, vvip: 3, premium: 4 }[tier] ?? 0));
export const planRankOf = plan => (plan === 'premium' ? 3 : ({ free: 0, pro: 1, vip: 2, vvip: 3 }[plan] ?? 0));

// Custom command (alias / ganti nama) khusus VIP ke atas.
export const customEligible = plan => ['vip', 'vvip', 'premium'].includes(plan);

export const checkTier = (plan, requiredTier) => {
    if (requiredTier == null) return { ok: true };
    // Premium (akun pribadi) membuka SEMUA fitur bot; selain itu "cukup" =
    // plan >= rank tier yang disyaratkan fitur.
    if (plan === 'premium') return { ok: true };
    if (planRankOf(plan) >= pluginRank(requiredTier)) return { ok: true };
    return { ok: false, reason: `fitur ini butuh paket ${requiredTier} atau lebih` };
};

export const checkLimit = (plan, usedToday) => {
    if (plan === 'premium') return { ok: true }; // premium bebas limit
    const max = LIMITS_PER_DAY[plan] ?? LIMITS_PER_DAY.free;
    if (usedToday >= max) return { ok: false, reason: `limit harian ${max} command sudah habis (paket ${plan})` };
    return { ok: true };
};

// Cooldown: lastAt = epoch ms command terakhir user itu; now = epoch ms.
export const checkCooldown = (plan, lastAt, now = Date.now()) => {
    const cd = (COOLDOWN_SECONDS[plan] ?? COOLDOWN_SECONDS.free) * 1000;
    if (lastAt && now - lastAt < cd) {
        return { ok: false, reason: `tunggu ${Math.ceil((cd - (now - lastAt)) / 1000)} detik` };
    }
    return { ok: true };
};

// Gate lengkap sesuai urutan prompt. ctx = {
//   plan, sessionConnected, groupEnabled, pluginEnabled, pluginTier,
//   usedToday, lastAt, now
// }
export const gate = ctx => {
    if (!ctx.sessionConnected) return { ok: false, reason: 'sesi bot sedang tidak aktif', code: 'offline' };
    if (ctx.isGroup && ctx.groupEnabled === false) return { ok: false, reason: 'bot tidak diaktifkan di grup ini', code: 'group_disabled' };
    if (ctx.isGroup && ctx.pluginEnabled === false) return { ok: false, reason: 'command tidak diaktifkan di grup ini', code: 'plugin_disabled' };
    const tier = checkTier(ctx.plan, ctx.pluginTier);
    if (!tier.ok) return { ...tier, code: 'tier' };
    const limit = checkLimit(ctx.plan, ctx.usedToday ?? 0);
    if (!limit.ok) return { ...limit, code: 'limit' };
    const cd = checkCooldown(ctx.plan, ctx.lastAt, ctx.now ?? Date.now());
    if (!cd.ok) return { ...cd, code: 'cooldown' };
    return { ok: true };
};

// Teks sponsor untuk paket gratis (hilang di pro ke atas). Harga Pro dinamis
// (diatur admin dari web); tanpa argumen pakai default Rp10.000.
export const sponsorText = (proAmount = 10000) =>
    `\n\n—\nKamu pakai paket *Gratis* NeyhraBot. Dukung bot ini + hilangkan pesan ini: jadibot.neyhraplayground.my.id (Jadibot Pro Rp${Number(proAmount).toLocaleString('id-ID')}/bln, QRIS instan).`;
export const SPONSOR_TEXT = sponsorText();
export const withSponsor = (text, plan, proAmount) =>
    (plan === 'free' ? `${text}${sponsorText(proAmount)}` : text);
