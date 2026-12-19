// Lapisan serializer terpusat sisi web (laporan audit bagian 5.1).
// Satu bentuk kanonik per entitas; dijamin di satu tempat; dikunci test kontrak.
//
// serializeBot() menerima entitas bot dari TIGA sumber sekaligus:
//   1. hasil API bot (prefixes sudah array, live),
//   2. dokumen Mongo / bot yatim (prefixes bisa string JSON, rusak, atau null),
//   3. payload buatan route (panel_missing, is_mine, ...).
// dan mengembalikan bentuk API final yang SELALU konsisten. Semua route
// /api/bots* wajib lewat sini sebelum keluar — pertahanan berlapis: bentuk
// dari jaringan pun tidak dipecaya mentah-mentah.

export const PLANS = new Set(['free', 'pro', 'vip']);
export const BOT_STATUSES = new Set(['connected', 'pending', 'disconnected']);

const isoOrNull = v => {
    if (typeof v !== 'string' || !v) return null;
    const t = Date.parse(v);
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

// Prefixes kanonik: array of string 1-5 karakter, tanpa duplikat, maks 5.
// Menerima: array, string JSON ('[".","!"]'), string biasa ('.'), null, undefined.
// String JSON rusak -> [] (bukan exception). Inilah pemusnah bug K-01.
export const toPrefixArray = (v, { max = 5, maxLen = 5 } = {}) => {
    let arr;
    if (Array.isArray(v)) arr = v;
    else if (typeof v === 'string' && v.trim()) {
        if (v.trim().startsWith('[')) {
            try {
                const parsed = JSON.parse(v);
                arr = Array.isArray(parsed) ? parsed : [];
            } catch {
                return [];
            }
        } else {
            arr = v.split(''); // string biasa: ".,!" -> ['.', ',', '!']
        }
    } else {
        return [];
    }
    const out = [];
    for (const p of arr ?? []) {
        const s = String(p ?? '').trim();
        if (s && s.length <= maxLen && !out.includes(s)) out.push(s);
        if (out.length >= max) break;
    }
    return out;
};

// Owners kanonik: array nomor 8-15 digit. Menerima: array, CSV ('6281,6282'),
// nomor tunggal, null. Dipakai untuk field `owners` + `owner` (nomor pertama).
export const toOwnersArray = v => {
    let arr;
    if (Array.isArray(v)) arr = v;
    else if (typeof v === 'string' && v.trim()) arr = v.split(/[,.\s]+/);
    else if (typeof v === 'number') arr = [v];
    else return [];
    const out = [];
    for (const item of arr) {
        const d = String(item ?? '').replace(/\D/g, '');
        if (d.length >= 8 && d.length <= 15 && !out.includes(d)) out.push(d);
    }
    return out.slice(0, 10);
};

// Bentuk API final satu bot. Field tambahan (is_mine, owner_info, link) ikut
// terbawa (spread) sehingga enrichment dashboard tidak hilang.
export const serializeBot = b => {
    if (!b || typeof b !== 'object') return null;
    const owners = toOwnersArray(b.owners ?? b.owner);
    return {
        ...b,
        prefixes: toPrefixArray(b.prefixes),
        owners,
        owner: owners[0] ?? null,
        plan: PLANS.has(b.plan) ? b.plan : 'free',
        status: BOT_STATUSES.has(b.status) ? b.status : 'disconnected',
        expires_at: isoOrNull(b.expires_at),
        panel_missing: b.panel_missing === true,
        number: b.number ?? null,
        mode: b.mode === 'store' ? 'store' : 'classic',
        allow_self: b.allow_self === true || b.allow_self === 1,
        paused: b.paused === true || b.paused === 1,
        created_at: isoOrNull(b.created_at)
    };
};

// Daftar bot: map + buang null. Satu item rusak tidak menjatuhkan yang lain.
export const serializeBots = list => (Array.isArray(list) ? list.map(serializeBot).filter(Boolean) : []);
