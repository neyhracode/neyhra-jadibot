// Plugin menu — satu command `.menu` (alias `.help`), dua tampilan yang dipilih
// per grup dari web (config `version`):
//   v1 (default)  daftar command per kategori, teks biasa.
//   v2            kartu bergambar: buttonsMessage + header lokasi (thumbnail =
//                 gambarnya), tombol MENU & OWNER, footer info bot.
// Config grup (semua teks bisa diubah dari web; variabel {user} {botName} {prefix} {total}
// {groupName}): { version: 'v1'|'v2', imageUrl?,
//   v1: header, footer, style ('list'|'box'), showDesc,
//   v2: body, cardFooter, menuLabel, ownerLabel, selectTitle, allLabel }.
// {total} = jumlah command AKTIF di grup itu (owner-only dihitung hanya utk owner).
// Gambar v2 diunduh BOT dari `imageUrl` (web hanya menyimpan URL-nya); kalau
// kosong/gagal dipakai assets/menu.png (atau .jpg/.jpeg).
// Tombol v2: MENU = dropdown kategori (type 1 + nativeFlowInfo `single_select`, pola
// "button card lama"); OWNER = quick reply biasa. Id baris/tombol berprefix bot, jadi pilihan
// terbaca sebagai command biasa (extractText di lib/command.js):
//   `<prefix>menu list` = semua kategori, `<prefix>menu <kategori>` = satu kategori.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withSponsor } from '../lib/gate.js';
import { cachedImage, isValidImageUrl } from '../lib/image-url.js';

const ASSETS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets');
const IMAGE_FILES = ['menu.png', 'menu.jpg', 'menu.jpeg'];
const THUMB_SIZE = 300;

// Thumbnail header: JPEG 300x300 (format yang diharapkan WhatsApp). Kalau sharp
// tidak ada / gagal, pakai byte apa adanya.
const toThumb = async raw => {
    try {
        const { default: sharp } = await import('sharp');
        return await sharp(raw).resize(THUMB_SIZE, THUMB_SIZE, { fit: 'cover' }).jpeg({ quality: 80 }).toBuffer();
    } catch {
        return raw;
    }
};

let localCache = null;
const loadLocalThumb = () => (localCache ??= (async () => {
    for (const name of IMAGE_FILES) {
        try {
            return await toThumb(await fs.readFile(path.join(ASSETS, name)));
        } catch { /* coba file berikutnya */ }
    }
    return null;
})());

// URL (kalau valid & bisa diunduh) -> gambar lokal -> null (kartu tanpa gambar).
export const loadThumb = async imageUrl => {
    if (isValidImageUrl(imageUrl)) {
        try {
            return await cachedImage(imageUrl, toThumb);
        } catch (err) {
            console.warn('[menu] gambar URL gagal, pakai gambar bawaan:', err?.message || err);
        }
    }
    return loadLocalThumb();
};

// ── Teks bawaan (dipakai kalau config kosong). Harus sama dengan DEFAULTS.menu di dashboard web. ──
export const DEFAULT_TEXT = {
    header: 'Halo {user}! Ini menu {botName}.',
    footer: 'Ketik {prefix}menu untuk membuka lagi.',
    style: 'list',
    showDesc: true,
    body: '☘️ Welcome to *{botName}*\n\nPrefix: `{prefix}` [ON]\nTotal Fitur: *{total}*\n\nPilih kategori dari dropdown di bawah:',
    cardFooter: '╼  *Info Bot*\n╭╼━┈━━━┈━━━⏬╼\n▆ Bot Name : *{botName}*\n▆ Total Fitur : *{total}*\n╰━╼━┈━━━┈━━━┈',
    menuLabel: '⌥ ᴍᴇɴᴜ',
    ownerLabel: '⎋ ᴏᴡɴᴇʀ',
    selectTitle: '☰ MENU',
    allLabel: 'Semua command'
};
export const TEXT_LIMITS = { header: 200, footer: 120, body: 600, cardFooter: 400, menuLabel: 30, ownerLabel: 30, selectTitle: 30, allLabel: 40 };

// Gabungkan config grup dengan bawaan; teks kosong/bukan string = bawaan, dipotong sesuai batas.
export const resolveText = cfg => {
    const out = { ...DEFAULT_TEXT };
    for (const [k, max] of Object.entries(TEXT_LIMITS)) {
        const v = cfg?.[k];
        if (typeof v === 'string' && v.trim()) out[k] = v.slice(0, max);
    }
    if (cfg?.style === 'box') out.style = 'box';
    if (typeof cfg?.showDesc === 'boolean') out.showDesc = cfg.showDesc;
    return out;
};

const VAR_ALIAS = { nama: 'user', grup: 'groupName' };
export const fillVars = (tpl, vars) =>
    String(tpl).replace(/\{(\w+)\}/g, (m, k) => {
        const v = vars[VAR_ALIAS[k] || k];
        return v == null ? m : String(v);
    });

// Plugin yang boleh tampil: yang tidak diaktifkan di grup ini disembunyikan (ctx.isEnabled dari runner).
export const visibleModules = ctx => ctx.registry.modules.filter(p => ctx.isEnabled?.(p.key) ?? true);

// Jumlah FITUR (plugin ber-command) yang aktif & terlihat oleh pemanggil; alias (.help) tidak dihitung.
// Command owner disembunyikan dari non-owner.
export const countFeatures = (modules, isOwner) =>
    modules.reduce((n, p) => (p.commands?.length && !(p.ownerOnly && !isOwner) ? n + 1 : n), 0);

// Kategori yang terlihat oleh pemanggil: { 'Nama': [plugin, ...] }.
export const groupByCategory = (modules, isOwner) => {
    const cats = {};
    for (const p of modules) {
        if (!p.commands?.length || (p.ownerOnly && !isOwner)) continue;
        (cats[p.category || 'Lainnya'] ??= []).push(p);
    }
    return cats;
};

export const menuVars = ctx => ({
    user: ctx.userName,
    botName: ctx.botName,
    prefix: ctx.prefix,
    groupName: ctx.groupName || '',
    total: countFeatures(visibleModules(ctx), ctx.isOwner)
});

// v1: daftar teks per kategori. `only` = nama kategori (huruf besar/kecil bebas) untuk satu kategori.
export const buildListText = (ctx, only) => {
    const t = resolveText(ctx.pluginConfig);
    const vars = menuVars(ctx);
    let cats = groupByCategory(visibleModules(ctx), ctx.isOwner);
    const wanted = only && Object.keys(cats).find(c => c.toLowerCase() === String(only).toLowerCase());
    if (wanted) cats = { [wanted]: cats[wanted] };
    const lines = [fillVars(t.header, vars), ''];
    for (const cat of Object.keys(cats).sort()) {
        const rows = cats[cat].map(p => {
            const cc = ctx.customCmds || [];
            const shown = (p.commands || []).filter(c => !cc.some(x => x.replace_orig && x.target === c));
            for (const x of cc) if ((p.commands || []).includes(x.target) && !shown.includes(x.name)) shown.push(x.name);
            const cmds = shown.map(c => `${ctx.prefix}${c}`).join(', ');
            return t.showDesc ? `${cmds} — ${p.name}` : cmds;
        });
        if (t.style === 'box') {
            lines.push(`┌─ ${cat.toUpperCase()}`, ...rows.map(r => `│ ${r}`), '└─────');
        } else {
            lines.push(`▸ ${cat.toUpperCase()}`, ...rows.map(r => `  ${r}`));
        }
        lines.push('');
    }
    lines.push(fillVars(t.footer, vars));
    return lines.join('\n');
};

// v2: payload kartu. Murni (tanpa I/O) supaya gampang dites.
// categories: [{ name, count }] (kategori aktif beserta jumlah command-nya).
export const buildMenuPayload = ({ botName, prefix, total, plan, thumb, categories = [], text = DEFAULT_TEXT, vars, proAmount }) => {
    const v = vars || { botName, prefix, total };
    const contentText = withSponsor(fillVars(text.body, v), plan, proAmount);
    const footerText = fillVars(text.cardFooter, v);

    return {
        buttonsMessage: {
            buttons: [
                // Pola "button card lama" (terbukti jalan di klien WA): tombol TYPE 1 yang
                // membawa nativeFlowInfo single_select. Jangan type 2/4: kartu jadi
                // "pesan tidak tersedia".
                {
                    buttonId: 'kategori',
                    buttonText: { displayText: fillVars(text.menuLabel, v) },
                    type: 1,
                    nativeFlowInfo: {
                        name: 'single_select',
                        paramsJson: JSON.stringify({
                            title: fillVars(text.selectTitle, v),
                            sections: [
                                {
                                    title: 'Umum',
                                    highlight_label: '',
                                    rows: [{ header: '', title: fillVars(text.allLabel, v), description: `Lihat semua ${total} command`, id: `${prefix}menu list` }]
                                },
                                {
                                    title: 'Kategori fitur',
                                    highlight_label: '',
                                    rows: categories.slice(0, 20).map(c => {
                                        const name = typeof c === 'string' ? c : c.name;
                                        return {
                                            header: '', title: name,
                                            description: typeof c === 'string' ? `Command kategori ${name}` : `Berisi ${c.count} command`,
                                            id: `${prefix}menu ${name.toLowerCase()}`
                                        };
                                    })
                                }
                            ]
                        })
                    }
                },
                // tombol owner terpisah (quick reply biasa)
                { buttonId: `${prefix}owner`, buttonText: { displayText: fillVars(text.ownerLabel, v) }, type: 1 }
            ],
            ...(thumb
                ? { locationMessage: { degreesLatitude: 0, degreesLongitude: 0, name: botName, jpegThumbnail: thumb } }
                : {}),
            contentText,
            footerText,
            headerType: thumb ? 6 : 1 // 6 = LOCATION (gambar), 1 = EMPTY
        }
    };
};

export default {
    key: 'menu',
    name: 'Menu',
    tier: null,
    commands: ['menu', 'help'],
    async handler(ctx) {
        const arg = String(ctx.args || '').trim().toLowerCase();
        if (arg || ctx.pluginConfig?.version !== 'v2') {
            return { text: buildListText(ctx, arg === 'list' ? null : arg) };
        }

        const vars = menuVars(ctx);
        const cats = groupByCategory(visibleModules(ctx), ctx.isOwner);
        const payload = buildMenuPayload({
            botName: ctx.botName,
            prefix: ctx.prefix,
            total: vars.total,
            plan: ctx.plan,
            thumb: await loadThumb(ctx.pluginConfig.imageUrl),
            categories: Object.keys(cats).sort().map(name => ({ name, count: cats[name].length })),
            text: resolveText(ctx.pluginConfig),
            vars,
            proAmount: ctx.planPrice?.('pro')?.amount
        });
        try {
            // tanpa { key }: send() menyisipkan contextInfo di level atas content,
            // sedangkan pesan proto mentah tidak punya field itu.
            await ctx.send(ctx.remoteJid, payload);
        } catch (err) {
            console.error('[menu]', err?.message || err);
            return { text: buildListText(ctx) }; // kartu gagal: tetap tampilkan daftar
        }
        return null;
    }
};
