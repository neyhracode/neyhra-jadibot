// Coin & work: sistem coin sederhana (wallet). !mycoin cek saldo, !work
// kerja tergantung cooldown config. Dipakai untuk ekonomi bot (Fase 2).
import { COOLDOWN } from './consts.js';

export default {
    key: 'coin',
    name: 'Coin & Work',
    tier: null,
    commands: ['mycoin', 'work'],
    async handler(ctx) {
        const cmd = ctx.cmdName;
        if (cmd === 'mycoin') {
            const coin = await ctx.getWallet?.() ?? 0;
            return { text: `Saldo coin kamu: ${coin}` };
        }
        // work: reward acak + cooldown per user (disimpan runner)
        const last = await ctx.getLastWork?.();
        // config web: cooldown dalam MENIT; default bawaan dalam detik
        const cd = ctx.pluginConfig?.cooldown != null ? ctx.pluginConfig.cooldown * 60_000 : COOLDOWN.work * 1000;
        const cur = ctx.pluginConfig?.currency || 'coin';
        if (last && Date.now() - last < cd) {
            return { text: `Kamu baru saja kerja. Tunggu ${Math.ceil((cd - (Date.now() - last)) / 1000)} detik.` };
        }
        const jobs = ctx.pluginConfig?.jobs || [
            { name: 'Kurir', pay: 500 },
            { name: 'Petani', pay: 300 },
            { name: 'Programmer', pay: 1500 }
        ];
        const job = jobs[Math.floor(Math.random() * jobs.length)];
        await ctx.setLastWork?.(Date.now());
        await ctx.addCoin?.(job.pay);
        return { text: `Kamu bekerja sebagai ${job.name} dan dibayar ${job.pay} ${cur}. Saldo: ${await ctx.getWallet?.() ?? job.pay}` };
    }
};
