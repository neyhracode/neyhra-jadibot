// Klien ke bot service dari web (Vercel function, sisi server — bukan browser).
// HTTP biasa ke IP:PORT (tidak ada masalah mixed content karena bukan dari browser).
//
// Prompt A6 + B6:
//  - Kunci TIDAK dikirim: x-timestamp + x-signature = HMAC-SHA256(INTERNAL_KEY,
//    timestamp + method + path + sha256(body)).
//  - timeout pendek ~8 detik, satu retry untuk GET.
//  - pesan error jelas ke dashboard kalau bot tidak terjangkau.
//  - link.code / link.qr dari bot terenkripsi AES-256-GCM (HKDF dari kunci sama)
//    -> didekripsi di sini, diteruskan ke browser lewat HTTPS Vercel.
import crypto from 'node:crypto';

import { decryptLink } from './bot-crypto.js';

// Pesan umum untuk user kalau panel bot mati; detail teknis hanya di log server.
export const MAINTENANCE_MSG = 'Lagi maintenance, coba lagi sebentar lagi ya.';

const signRequest = (key, { timestamp, method, path, body }) =>
    crypto.createHmac('sha256', key)
        .update(`${timestamp}${method.toUpperCase()}${path}${crypto.createHash('sha256').update(body || '').digest('hex')}`)
        .digest('hex');

export const createBotClient = ({
    baseUrl = process.env.BOT_INTERNAL_URL,
    internalKey = process.env.INTERNAL_KEY,
    timeoutMs = 8_000,
    fetchImpl = fetch
} = {}) => {
    if (!baseUrl) {
        const e = new Error('BOT_INTERNAL_URL belum diset di env Vercel');
        e.statusCode = 500;
        throw e;
    }
    // normalisasi: tanpa slash di akhir (format http://IP:PORT)
    const base = String(baseUrl).replace(/\/+$/, '');

    const one = async (method, urlPath, body, opts = {}) => {
        const reqTimeout = opts.timeoutMs || timeoutMs;
        const timestamp = String(Date.now());
        const bodyStr = body !== undefined ? JSON.stringify(body) : '';
        // path LENGKAP termasuk query ikut ditandatangani (bot memeriksa req.url utuh)
        const signature = signRequest(internalKey, { timestamp, method, path: urlPath, body: bodyStr });

        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), reqTimeout);
        try {
            const res = await fetchImpl(`${base}${urlPath}`, {
                method,
                signal: ctrl.signal,
                headers: {
                    'x-timestamp': timestamp,
                    'x-signature': signature,
                    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
                },
                ...(body !== undefined ? { body: bodyStr } : {})
            });
            if (res.status === 204) return null;
            const json = await res.json().catch(() => null);
            if (!res.ok) {
                const err = new Error(json?.error || `bot service merespon ${res.status}`);
                err.statusCode = res.status;
                throw err;
            }
            return json;
        } catch (err) {
            if (err.name === 'AbortError' || err.name === 'TimeoutError') {
                console.warn(`[bot-client] timeout ${reqTimeout / 1000}s (${base})`);
                const e = new Error(MAINTENANCE_MSG);
                e.statusCode = 504;
                throw e;
            }
            if (err.statusCode) throw err;
            // fetch TypeError = koneksi ditolak/tidak sampai
            console.warn(`[bot-client] tidak terjangkau (${base}): ${err?.message || err}`);
            const e = new Error(MAINTENANCE_MSG);
            e.statusCode = 502;
            throw e;
        } finally {
            clearTimeout(timer);
        }
    };

    const oneBinary = async (urlPath, opts = {}) => {
        const reqTimeout = opts.timeoutMs || timeoutMs;
        const timestamp = String(Date.now());
        const signature = signRequest(internalKey, { timestamp, method: 'GET', path: urlPath, body: '' });
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), reqTimeout);
        try {
            const res = await fetchImpl(`${base}${urlPath}`, {
                method: 'GET',
                signal: ctrl.signal,
                headers: { 'x-timestamp': timestamp, 'x-signature': signature }
            });
            if (res.status === 404) return null;
            if (!res.ok) {
                const err = new Error(`bot service merespon ${res.status}`);
                err.statusCode = res.status;
                throw err;
            }
            const buffer = Buffer.from(await res.arrayBuffer());
            const contentType = res.headers.get('content-type') || 'image/jpeg';
            return { buffer, contentType };
        } catch (err) {
            if (err.name === 'AbortError' || err.name === 'TimeoutError') {
                const e = new Error(MAINTENANCE_MSG);
                e.statusCode = 504;
                throw e;
            }
            if (err.statusCode) throw err;
            const e = new Error(MAINTENANCE_MSG);
            e.statusCode = 502;
            throw e;
        } finally {
            clearTimeout(timer);
        }
    };

    const call = async (method, urlPath, body, opts) => {
        try {
            return await one(method, urlPath, body, opts);
        } catch (err) {
            // satu retry hanya untuk GET (aman diulang)
            if (method === 'GET' && (err.statusCode === 502 || err.statusCode === 504)) {
                return one(method, urlPath, body, opts);
            }
            throw err;
        }
    };

    // GET/POST/PUT/DELETE dengan dekripsi link otomatis di respons create/get bot
    const wrapped = {
        get: (p) => call('GET', p),
        post: (p, b) => call('POST', p, b),
        put: (p, b) => call('PUT', p, b),
        del: (p) => call('DELETE', p)
    };

    // helper khusus yang juga mendekripsi link (bot / internal bots)
    const unwrapBot = out => (out?.link ? { ...out, link: decryptLink(internalKey, out.link) } : out);

    return {
        ...wrapped,
        createBot: async (body) => unwrapBot(await call('POST', '/internal/bots', body)),
        getBot: async (id) => unwrapBot(await call('GET', `/internal/bots/${encodeURIComponent(id)}`)),
        updateBot: async (id, body) => unwrapBot(await call('PUT', `/internal/bots/${encodeURIComponent(id)}`, body)),
        listBots: async (owner) => call('GET', `/internal/bots${owner ? `?owner=${encodeURIComponent(owner)}` : ''}`),
        // T-01: agregat ringan seluruh bot (plan/expires/status) — satu panggilan.
        listBotsSummary: async () => call('GET', '/internal/bots/summary'),
        deleteBot: async (id) => call('DELETE', `/internal/bots/${encodeURIComponent(id)}`),
        setPlan: async (id, body) => call('PUT', `/internal/bots/${encodeURIComponent(id)}/plan`, body),
        plugins: async () => call('GET', '/internal/plugins'),
        setPluginMaintenance: async (key, on) => call('PUT', `/internal/plugins/${encodeURIComponent(key)}/maintenance`, { on: !!on }),
        restartBot: async (id, body) => unwrapBot(await call('POST', `/internal/bots/${encodeURIComponent(id)}/restart`, body || {})),
        // Pulihkan baris bot di panel yang terhapus: kirim dokumen Mongo (source
        // of truth kepemilikan) ke bot, bot membuat ulang baris dengan ID lama.
        recreateBot: async (id, body) => call('POST', `/internal/bots/${encodeURIComponent(id)}/recreate`, body),
        groups: async (id) => call('GET', `/internal/bots/${encodeURIComponent(id)}/groups`),
        refreshGroups: async (id) => call('POST', `/internal/bots/${encodeURIComponent(id)}/groups`, undefined, { timeoutMs: 25_000 }),
        groupPfp: async (id, gid) => oneBinary(`/internal/bots/${encodeURIComponent(id)}/groups/${encodeURIComponent(gid)}/pfp`),
        setAllGroups: async (id, body) => call('PUT', `/internal/bots/${encodeURIComponent(id)}/groups`, body),
        setGroupPluginsBulk: async (id, gid, body) =>
            call('PUT', `/internal/bots/${encodeURIComponent(id)}/groups/${encodeURIComponent(gid)}/plugins`, body),
        setGroup: async (id, gid, body) => call('PUT', `/internal/bots/${encodeURIComponent(id)}/groups/${encodeURIComponent(gid)}`, body),
        groupPlugins: async (id, gid) => call('GET', `/internal/bots/${encodeURIComponent(id)}/groups/${encodeURIComponent(gid)}/plugins`),
        setGroupPlugin: async (id, gid, key, body) =>
            call('PUT', `/internal/bots/${encodeURIComponent(id)}/groups/${encodeURIComponent(gid)}/plugins/${encodeURIComponent(key)}`, body),
        createGroupOrder: async (id, gid, tier) => call('POST', `/internal/bots/${encodeURIComponent(id)}/groups/${encodeURIComponent(gid)}/vip-order`, { tier }),
        groupOrders: async status => call('GET', `/internal/group-orders?status=${encodeURIComponent(status || 'pending')}`),
        decideGroupOrder: async (code, action, body) => call('POST', `/internal/group-orders/${encodeURIComponent(code)}/${action}`, body || {}),
        groupVips: async () => call('GET', '/internal/group-vips'),
        clearGroupVip: async (bot, group) => call('DELETE', `/internal/group-vips?bot=${encodeURIComponent(bot)}&group=${encodeURIComponent(group)}`),
        customCmds: async id => call('GET', `/internal/bots/${encodeURIComponent(id)}/commands`),
        setCustomCmd: async (id, body) => call('PUT', `/internal/bots/${encodeURIComponent(id)}/commands`, body),
        delCustomCmd: async (id, name) => call('DELETE', `/internal/bots/${encodeURIComponent(id)}/commands?name=${encodeURIComponent(name)}`),
        // harga & promo: dorong hasil simpanan admin ke bot (bot simpan di SQLite-nya)
        getPricing: async () => call('GET', '/internal/pricing'),
        putPricing: async body => call('PUT', '/internal/pricing', body),
        resetLeaderboard: async (id, group) => call('DELETE', `/internal/bots/${encodeURIComponent(id)}/leaderboard?group=${encodeURIComponent(group || 'global')}`),
        leaderboard: async (id, group) => call('GET', `/internal/bots/${encodeURIComponent(id)}/leaderboard?group=${encodeURIComponent(group || 'global')}`),
        // Mode Store: katalog, payment, tema, keamanan, QRIS (dukung scope Global / per-grup)
        getStore: async (id, group) => {
            const q = group ? `?group=${encodeURIComponent(group)}` : '';
            return call('GET', `/internal/bots/${encodeURIComponent(id)}/store${q}`);
        },
        setStoreProduct: async (id, body) => call('PUT', `/internal/bots/${encodeURIComponent(id)}/store/products`, body),
        delStoreProduct: async (id, category, group, alsoGlobal = false) => {
            const qs = new URLSearchParams({ category: String(category || '') });
            if (group) qs.set('group', String(group));
            if (alsoGlobal) qs.set('alsoGlobal', '1');
            return call('DELETE', `/internal/bots/${encodeURIComponent(id)}/store/products?${qs.toString()}`);
        },
        setStorePayment: async (id, body) => call('PUT', `/internal/bots/${encodeURIComponent(id)}/store/payments`, body),
        delStorePayment: async (id, name, group, alsoGlobal = false) => {
            const qs = new URLSearchParams({ name: String(name || '') });
            if (group) qs.set('group', String(group));
            if (alsoGlobal) qs.set('alsoGlobal', '1');
            return call('DELETE', `/internal/bots/${encodeURIComponent(id)}/store/payments?${qs.toString()}`);
        },
        setStoreSettings: async (id, body) => call('PUT', `/internal/bots/${encodeURIComponent(id)}/store/settings`, body),
        setStoreQris: async (id, body) => call('PUT', `/internal/bots/${encodeURIComponent(id)}/store/qris`, body, { timeoutMs: 15_000 }),
        getStoreQris: async (id) => oneBinary(`/internal/bots/${encodeURIComponent(id)}/store/qris`),
        setMenuImage: async (id, body) => call('PUT', `/internal/bots/${encodeURIComponent(id)}/menu-image`, body, { timeoutMs: 15_000 }),
        getMenuImage: async (id) => oneBinary(`/internal/bots/${encodeURIComponent(id)}/menu-image`),
        deleteMenuImage: async (id) => call('DELETE', `/internal/bots/${encodeURIComponent(id)}/menu-image`),
        // Console log terisolasi per bot
        getBotLogs: async (id, after = 0, limit = 150) =>
            call('GET', `/internal/bots/${encodeURIComponent(id)}/logs?after=${encodeURIComponent(after)}&limit=${encodeURIComponent(limit)}`),
        clearBotLogs: async (id) => call('DELETE', `/internal/bots/${encodeURIComponent(id)}/logs`),
        getStats: async () => call('GET', '/internal/stats'),
        getCatalog: async (opts = {}) => call('GET', '/internal/catalog', undefined, { timeoutMs: opts.timeoutMs || 5_000 }),
        sendOtp: async (phone, text) => call('POST', '/internal/send-otp', { phone, text }, { timeoutMs: 12_000 })
    };
};
