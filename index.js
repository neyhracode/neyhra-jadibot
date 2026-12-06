// NeyhraBot — bot service (Fase 1 + 2 + 4).
//
// Tetap menjaga perilaku lama (aturan prompt): POST /send-text, POST /send-video,
// GET /health tidak berubah, ditambah API internal /internal/* untuk web backend.
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { inspect } from 'node:util';

import { config } from 'dotenv';
import { WebSocket } from 'ws';
import { createPinoLogger, createStore } from 'zapo-js';
import { createSqliteStore } from '@zapo-js/store-sqlite';

import { hasFfmpeg, prepareVideo, ffmpegInfo } from './lib/video.js';
import { parseSessions } from './lib/sessions.js';
import * as D from './lib/db.js';
import { createBotManager, seedEnvBots } from './lib/bot-manager.js';
import { verifySigned, encryptLink, createIpRateLimit, parseAllowedIps, ipAllowed } from './lib/security.js';
import { buildRegistry, loadPlugins } from './lib/registry.js';
import { attachRunner } from './lib/runner.js';
import { customEligible } from './lib/gate.js';
import { createSendQueue } from './lib/send-queue.js';
import { isValidImageUrl } from './lib/image-url.js';
import { TEXT_LIMITS } from './plugins/menu.js';

config();
globalThis.WebSocket = WebSocket;

// ── Config ──────────────────────────────────────────────
const env = k => process.env[k]?.trim();
const digits = v => String(v || '').replace(/\D/g, '');

const INTERNAL_KEY = env('INTERNAL_KEY');
const API_KEY = env('SEND_API_KEY');
// Pterodactyl menyuntik SERVER_PORT; fallback SEND_API_PORT lalu 3100
const PORT = Number(env('SERVER_PORT') || env('SEND_API_PORT') || 3100);
const MAX_BYTES = Number(env('SEND_API_MAX_BYTES') || 64 * 1024 * 1024);
const MAX_SESSIONS = Number(env('MAX_SESSIONS') || 10);
const ALLOWED_IPS = parseAllowedIps(env('ALLOWED_IPS')); // kosong = nonaktif
const MAX_CUSTOM_CMDS = 20;
const ipLimit = createIpRateLimit({ limit: Number(env('IP_RATE_LIMIT') || 300), windowMs: 60_000 });

const AUTH_DB = path.resolve(import.meta.dirname, 'data', 'auth.db');       // zapo (JANGAN disentuh)
const NEYHRA_DB = path.resolve(import.meta.dirname, 'data', 'neyhra.db');  // milik kita
const TMP_DIR = path.resolve(env('TMP_DIR') || path.join(import.meta.dirname, 'data', 'tmp'));

await fs.mkdir(path.dirname(AUTH_DB), { recursive: true });
await fs.rm(TMP_DIR, { recursive: true, force: true });
await fs.mkdir(TMP_DIR, { recursive: true });
process.env.TMPDIR = TMP_DIR;

const freeBytes = async () => {
    try {
        const s = await fs.statfs(TMP_DIR);
        return s.bavail * s.bsize;
    } catch {
        return Infinity;
    }
};

const store = createStore({
    backends: { sqlite: createSqliteStore({ path: AUTH_DB, driver: 'auto' }) },
    providers: {
        auth: 'sqlite', signal: 'sqlite', preKey: 'sqlite', session: 'sqlite',
        identity: 'sqlite', senderKey: 'sqlite', appState: 'sqlite', privacyToken: 'sqlite',
        messages: 'none', threads: 'none', contacts: 'none'
    }
});

const logger = await createPinoLogger({ level: 'error' });
const db = D.openDb(NEYHRA_DB);

// ── Media processor (thumbnail video) ────────────────────
let mediaOption;
try {
    const { createMediaProcessor } = await import('@zapo-js/media-utils');
    mediaOption = { processor: createMediaProcessor(), generateThumbnail: true };
    console.log('[media] processor aktif');
} catch (err) {
    console.warn('[media] @zapo-js/media-utils belum terpasang:', err.code || err.message);
}
const ffinfo = await ffmpegInfo();
if (ffinfo.available) console.log(`[media] ffmpeg siap (${ffinfo.source}: ${ffinfo.ffmpeg})`);
else console.warn(`[media] ffmpeg/ffprobe TIDAK ditemukan (env, static, PATH) — fitur video jalan tanpa normalisasi, bot tetap hidup`);

// ── Antrean kirim (anti-ban) + registry plugin ──────────
const queue = createSendQueue({
    minDelayMs: Number(env('SEND_MIN_DELAY_MS') || 1200),
    maxDelayMs: Number(env('SEND_MAX_DELAY_MS') || 2800),
    perMinute: Number(env('SEND_PER_MINUTE') || 20),
    perDay: Number(env('SEND_PER_DAY') || 4000)
});

const pluginModules = await loadPlugins(path.join(import.meta.dirname, 'plugins'));
const registry = buildRegistry(pluginModules);
console.log(`[plugins] ${registry.modules.length} dimuat: ${registry.modules.map(m => m.key).join(', ')}`);

// ── Bot manager: sesi dinamis dari tabel bots ────────────
const manager = await createBotManager({
    store,
    mediaOption,
    db,
    logger,
    maxSessions: MAX_SESSIONS
});

const runnerState = {
    afkMap: new Map(),
    workMap: new Map(),
    lastCmdAt: new Map(),
    lastWorkAt: new Map()
};

// send() bungkus antrean anti-ban: hanya lewat sini semua pengiriman.
const makeSend = botId => (jid, content, { key, sendOptions } = {}) =>
    queue.enqueue(botId, () => {
        const sock = manager.get(botId)?.sock;
        if (!sock) throw Object.assign(new Error('sesi tidak aktif'), { statusCode: 503 });
        const withQuote = key
            ? {
                  ...content,
                  contextInfo: {
                      ...(content.contextInfo || {}),
                      quotedMessageId: key.id,
                      quotedParticipant: key.participant,
                      quotedRemoteJid: key.remoteJid
                  }
              }
            : content;
        return sendOptions ? sock.message.send(jid, withQuote, sendOptions) : sock.message.send(jid, withQuote);
    });

// Pasang runner pesan masuk tiap kali sesi dibuat.
const startManagedBot = async (row, opts) => {
    const state = await manager.start(row, opts);
    attachRunner({
        sock: state.sock,
        row,
        db,
        registry,
        send: makeSend(row.id),
        ...runnerState
    });
    return state;
};

// Seed env kompatibel + start semua bot yang sudah ada di tabel.
await seedEnvBots(db, { parseSessions });
for (const row of D.listBots(db)) {
    if (row.status === 'disconnected') continue; // bekas logout: tidak auto-start
    try {
        await startManagedBot(row, { method: 'pairing' });
    } catch (err) {
        console.error(`[start] ${row.id} gagal:`, err?.message || err);
    }
}

// ── Penjadwal masa aktif (tiap jam) ──────────────────────
const runExpiry = async () => {
    const actions = D.applyExpiry(db);
    for (const a of actions) {
        if (a.action === 'disconnect') {
            const st = manager.get(a.id);
            if (st) {
                st.stopped = true;
                try { await st.sock.disconnect(); } catch { /* abaikan */ }
            }
            console.log(`[expiry] ${a.id} premium habis -> sesi diputus`);
        } else {
            console.log(`[expiry] ${a.id} turun ke paket gratis`);
        }
    }
    // peringatan H-3 / H-1 ke owner
    for (const { bot, day } of D.expiryWarnings(db)) {
        try {
            const st = manager.get(bot.id);
            if (st?.connected && bot.owner_number) {
                await makeSend(bot.id)(`${bot.owner_number}@s.whatsapp.net`, {
                    type: 'text',
                    text: `Halo, paket ${bot.plan} bot "${bot.name}" habis ${day} hari lagi (${bot.expires_at}). Perpanjang lewat dashboard jadibot.neyhraplayground.my.id biar bot tetap jalan penuh.`
                });
            }
        } catch { /* abaikan */ }
    }
};
setInterval(runExpiry, 60 * 60 * 1000).unref();
runExpiry();

// ── HTTP API ─────────────────────────────────────────────
const sameKey = (given, secret) => {
    if (!secret) return false;
    const a = Buffer.from(String(given || ''));
    const b = Buffer.from(secret);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const readRawBody = (req, maxBytes = 256 * 1024) =>
    new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', c => {
            size += c.length;
            if (size > maxBytes) {
                req.destroy();
                return reject(Object.assign(new Error('body terlalu besar'), { statusCode: 413 }));
            }
            chunks.push(c);
        });
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
    });

const readJsonBody = (req, maxBytes = 64 * 1024) => {
    const raw = Buffer.isBuffer(req.rawBody) ? req.rawBody : null;
    return new Promise((resolve, reject) => {
        if (raw) {
            try { resolve(JSON.parse(raw.toString('utf8'))); }
            catch { reject(Object.assign(new Error('body bukan JSON'), { statusCode: 400 })); }
            return;
        }
        readRawBody(req, maxBytes).then(buf => {
            try { resolve(JSON.parse(buf.toString('utf8'))); }
            catch { reject(Object.assign(new Error('body bukan JSON'), { statusCode: 400 })); }
        }, reject);
    });
};

let errorCount = 0;

// request handler dengan auth bertanda tangan untuk /internal + /metrics
// (HTTP tanpa TLS: kunci tidak pernah dikirim, lihat lib/security.js).
const replayCache = new Map();
// Bot dibuka langsung ke internet (tanpa proxy), jadi X-Forwarded-For bisa
// dipalsukan siapa saja untuk lolos rate limit / ALLOWED_IPS. Hanya dipercaya
// kalau operator menaruh bot di belakang reverse proxy: TRUST_PROXY=1.
const TRUST_PROXY = env('TRUST_PROXY') === '1';
const clientIp = req => {
    if (TRUST_PROXY) {
        const h = req.headers['x-forwarded-for'];
        if (h) return String(h).split(',')[0].trim();
    }
    return req.socket?.remoteAddress || '';
};

const server = http.createServer(async (req, res) => {
    const reply = (code, body) => {
        const json = JSON.stringify(body);
        res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(json) });
        res.end(json);
    };

    // rate limit per IP untuk semua endpoint (murah, in-memory)
    const ip = clientIp(req);
    if (!ipLimit(ip)) {
        return reply(429, { ok: false, error: 'terlalu banyak permintaan dari IP ini' });
    }
    // allowlist statis (kalau diisi)
    if (!ipAllowed(ip, ALLOWED_IPS)) {
        return reply(403, { ok: false, error: 'IP tidak diizinkan' });
    }

    try {
        // ── /health PUBlik dan minimal: tanpa daftar sesi/nomor (prompt A6) ──
        if (req.method === 'GET' && req.url.split('?')[0] === '/health') {
            return reply(200, { ok: true });
        }

        // ── /metrics dan /internal: WAJIB signature ──
        if ((req.url.startsWith('/internal') || (req.method === 'GET' && req.url.split('?')[0] === '/metrics'))) {
            if (!INTERNAL_KEY) return reply(503, { ok: false, error: 'INTERNAL_KEY belum diset' });
            // tangkap raw body dulu (dibutuhkan utk signature), lalu expose utk handler
            const raw = await readRawBody(req, 256 * 1024).catch(() => Buffer.alloc(0));
            const v = verifySigned(INTERNAL_KEY, {
                headers: req.headers,
                method: req.method,
                path: req.url, // path + query: query tidak boleh diubah di jalan (HTTP tanpa TLS)
                rawBody: raw,
                replayCache
            });
            if (!v.ok) return reply(v.code, { ok: false, error: v.error });
            req.rawBody = raw;
            if (req.url.startsWith('/internal')) return await handleInternal(req, res, reply);

            const running = manager.all();
            return reply(200, {
                sessions: manager.clients.size,
                connected: running.filter(s => s.connected).length,
                queue: queue.stats(),
                botsTotal: D.listBots(db).length,
                errors: errorCount
            });
        }

        if (req.method === 'POST' && req.url === '/send-text') {
            return handleSendText(req, reply);
        }
        if (req.method === 'POST' && req.url === '/send-video') {
            return handleSendVideo(req, res, reply);
        }
        return reply(404, { ok: false, error: 'not found' });
    } catch (err) {
        errorCount += 1;
        console.error('[api] error:', err);
        if (!res.headersSent) reply(err.statusCode || 500, { ok: false, error: err.message || 'server error' });
    }
});

// ── API internal ────────────────────────────────────────
const botToJson = row => {
    const state = manager.get(row.id);
    const status = state?.connected ? 'connected' : row.status === 'pending' ? 'pending' : 'disconnected';
    return {
        id: row.id,
        owner_user_id: row.owner_user_id,
        name: row.name,
        number: row.number,
        prefixes: JSON.parse(row.prefixes || '["."]'),
        owner: row.owner_number,
        status,
        shard: row.shard,
        plan: row.plan,
        expires_at: row.expires_at,
        created_at: row.created_at,
        ...(status === 'pending' && state?.lastLink ? { link: encryptLink(INTERNAL_KEY, state.lastLink) } : {})
    };
};

const parseUrl = url => {
    const [rawPath, query] = url.split('?');
    // JID grup mengandung "@": web mengirimnya sebagai %40. Tanpa decode, pengaturan grup
    // tersimpan di kunci "…%40g.us" yang tidak pernah cocok dengan JID asli.
    // (Signature tetap diverifikasi atas req.url mentah, bukan hasil decode ini.)
    const dec = seg => { try { return decodeURIComponent(seg); } catch { return seg; } };
    const pathname = rawPath.split('/').map(dec).join('/');
    return { pathname, params: new URLSearchParams(query || '') };
};

async function handleInternal(req, res, reply) {
    const { pathname, params } = parseUrl(req.url);

    // POST /internal/bots — buat sesi baru. Body:
    // { owner_user_id, name, number?, prefixes?, owner_number?, method: 'pairing'|'qr', pairing_code? }
    if (req.method === 'POST' && pathname === '/internal/bots') {
        const body = await readJsonBody(req, 8 * 1024);
        const name = String(body.name || '').trim();
        if (!name || name.length > 60) return reply(400, { ok: false, error: 'nama bot 1-60 karakter' });
        const prefixes = Array.isArray(body.prefixes) ? body.prefixes.map(String) : ['.'];
        if (!prefixes.length || prefixes.some(p => !p || p.length > 3)) {
            return reply(400, { ok: false, error: 'prefix tidak valid' });
        }
        const number = digits(body.number);
        if (body.method !== 'qr' && (number.length < 8 || number.length > 15)) {
            return reply(400, { ok: false, error: 'nomor tidak valid (wajib untuk pairing code)' });
        }
        const pairingCode = digits(body.pairing_code);
        if (pairingCode && !/^\d{8}$/.test(pairingCode)) {
            return reply(400, { ok: false, error: 'pairing_code harus 8 digit' });
        }
        const id = D.newId('bot');
        D.insertBot(db, {
            id,
            ownerUserId: String(body.owner_user_id || 'unknown'),
            name,
            number: number || null,
            prefixes,
            ownerNumber: digits(body.owner_number) || null,
            plan: 'free',
            status: 'pending',
            shard: manager.clients.size + 1
        });
        const row = D.getBot(db, id);
        const state = await startManagedBot(row, {
            method: body.method === 'qr' ? 'qr' : 'pairing',
            code: pairingCode || undefined
        });
        return reply(201, {
            bot: botToJson(row),
            link: state.lastLink ? encryptLink(INTERNAL_KEY, state.lastLink) : { method: body.method || 'pairing' }
        });
    }

    // GET /internal/bots — semua (opsional ?owner=)
    if (req.method === 'GET' && pathname === '/internal/bots') {
        const owner = params.get('owner') || undefined;
        return reply(200, { bots: D.listBots(db, owner).map(botToJson) });
    }

    // GET/DELETE /internal/bots/:id
    let m = pathname.match(/^\/internal\/bots\/([^\/]+)$/);
    if (req.method === 'GET' && m) {
        const row = D.getBot(db, m[1]);
        if (!row) return reply(404, { ok: false, error: 'bot tidak ditemukan' });
        return reply(200, botToJson(row));
    }
    if (req.method === 'DELETE' && m) {
        const row = D.getBot(db, m[1]);
        if (!row) return reply(404, { ok: false, error: 'bot tidak ditemukan' });
        await manager.stop(m[1]);
        D.deleteBotRow(db, m[1]);
        res.writeHead(204);
        res.end();
        return;
    }

    // POST /internal/bots/:id/restart
    m = pathname.match(/^\/internal\/bots\/([^\/]+)\/restart$/);
    if (req.method === 'POST' && m) {
        const row = D.getBot(db, m[1]);
        if (!row) return reply(404, { ok: false, error: 'bot tidak ditemukan' });
        await manager.restart(m[1]);
        return reply(200, { ok: true });
    }

    // PUT /internal/bots/:id/plan — dipakai web backend setelah pembayaran sukses
    m = pathname.match(/^\/internal\/bots\/([^\/]+)\/plan$/);
    if (req.method === 'PUT' && m) {
        const row = D.getBot(db, m[1]);
        if (!row) return reply(404, { ok: false, error: 'bot tidak ditemukan' });
        const body = await readJsonBody(req, 8 * 1024);
        const plan = String(body.plan || '');
        if (!['free', 'pro', 'vip', 'vvip', 'premium'].includes(plan)) {
            return reply(400, { ok: false, error: 'paket tidak valid' });
        }
        D.updateBot(db, m[1], { plan, expires_at: body.expires_at || null });
        return reply(200, { ok: true, plan });
    }

    // GET/POST /internal/bots/:id/groups (POST = refresh dari WhatsApp)
    m = pathname.match(/^\/internal\/bots\/([^\/]+)\/groups$/);
    if (req.method === 'GET' && m) {
        const groups = D.listGroups(db, m[1]).map(g => ({
            id: g.group_jid,
            name: g.name,
            members: g.members,
            joined_at: g.joined_at,
            enabled: !!g.enabled,
            tier: D.groupTier(db, m[1], g.group_jid)?.tier ?? null,
            tier_until: D.groupTier(db, m[1], g.group_jid)?.until ?? null
        }));
        return reply(200, { groups, synced_at: new Date().toISOString() });
    }
    // PUT /internal/bots/:id/groups — nyalakan/matikan SEMUA grup sekaligus
    if (req.method === 'PUT' && m) {
        const body = await readJsonBody(req, 8 * 1024);
        if (typeof body.enabled !== 'boolean') return reply(400, { ok: false, error: 'enabled harus boolean' });
        const changed = D.setAllGroupsEnabled(db, m[1], body.enabled);
        return reply(200, { ok: true, enabled: body.enabled, changed });
    }
    if (req.method === 'POST' && m) {
        const state = manager.get(m[1]);
        if (!state?.connected) return reply(503, { ok: false, error: 'sesi belum terhubung' });
        const metas = await state.sock.group.queryAllGroups();
        D.upsertGroups(db, m[1], metas.map(g => ({
            jid: g.jid,
            name: g.subject,
            members: g.size ?? null,
            joinedAt: null
        })));
        const groups = D.listGroups(db, m[1]);
        return reply(200, {
            groups: groups.map(g => ({
                id: g.group_jid, name: g.name, members: g.members, joined_at: g.joined_at, enabled: !!g.enabled
            })),
            synced_at: new Date().toISOString()
        });
    }

    // PUT /internal/bots/:id/groups/:gid — toggle enabled
    m = pathname.match(/^\/internal\/bots\/([^\/]+)\/groups\/([^\/]+)$/);
    if (req.method === 'PUT' && m) {
        const body = await readJsonBody(req, 8 * 1024);
        D.setGroupEnabled(db, m[1], m[2], !!body.enabled);
        return reply(200, { ok: true });
    }

    // GET /internal/bots/:id/groups/:gid/plugins ; PUT .../plugins/:key
    m = pathname.match(/^\/internal\/bots\/([^\/]+)\/groups\/([^\/]+)\/plugins$/);
    if (req.method === 'GET' && m) {
        const saved = D.listGroupPlugins(db, m[1], m[2]).map(p => ({
            key: p.plugin_key,
            enabled: !!p.enabled,
            config: p.config ? JSON.parse(p.config) : null
        }));
        // gabungkan plugin terdaftar + semua kunci yang pernah disimpan dari web
        // (mis. goodbye/level tidak punya modul sendiri, tapi statusnya harus tetap tampil)
        const keys = [...new Set([...registry.modules.map(mod => mod.key), ...saved.map(p => p.key)])];
        const mtKeys = D.maintenanceKeys(db);
        const all = keys.map(key => {
            const st = saved.find(p => p.key === key);
            return { key, enabled: st?.enabled ?? false, config: st?.config ?? null, maintenance: mtKeys.has(key) };
        });
        return reply(200, { plugins: all });
    }
    // PUT .../plugins — nyalakan/matikan banyak plugin/command sekaligus (body: { enabled, keys[] })
    if (req.method === 'PUT' && m) {
        const body = await readJsonBody(req, 16 * 1024);
        if (typeof body.enabled !== 'boolean') return reply(400, { ok: false, error: 'enabled harus boolean' });
        const keys = Array.isArray(body.keys) ? body.keys : null;
        if (!keys || keys.length > 100 || !keys.every(k => typeof k === 'string' && /^[a-z0-9_-]{1,40}$/i.test(k))) {
            return reply(400, { ok: false, error: 'keys harus array nama plugin (maks 100)' });
        }
        // kind opsional: ikut semua modul bot sejenis (command = punya command, plugin = otomatis),
        // supaya command yang kuncinya beda dari daftar web (coin, ping, afk, rank, ...) ikut mati.
        const extra = body.kind === 'commands' ? registry.modules.filter(x => (x.commands || []).length).map(x => x.key)
            : body.kind === 'plugins' ? registry.modules.filter(x => !(x.commands || []).length).map(x => x.key) : [];
        let targets = [...new Set([...keys, ...extra])];
        if (body.enabled) {
            const mt = D.maintenanceKeys(db);
            targets = targets.filter(k => !mt.has(k)); // command maintenance tidak bisa diaktifkan
        }
        const changed = D.setGroupPluginsEnabled(db, m[1], m[2], targets, body.enabled);
        return reply(200, { ok: true, enabled: body.enabled, changed });
    }
    m = pathname.match(/^\/internal\/bots\/([^\/]+)\/groups\/([^\/]+)\/plugins\/([^\/]+)$/);
    if (req.method === 'PUT' && m) {
        const body = await readJsonBody(req, 16 * 1024);
        if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
            return reply(400, { ok: false, error: 'enabled harus boolean' });
        }
        if (body.enabled === true && D.isMaintenance(db, m[3])) {
            return reply(409, { ok: false, error: 'Command ini lagi maintenance, belum bisa diaktifkan.' });
        }
        if (m[3] === 'menu' && body.config != null) {
            const c = body.config;
            if (typeof c !== 'object' || Array.isArray(c)) return reply(400, { ok: false, error: 'config menu tidak valid' });
            if (c.version !== undefined && !['v1', 'v2'].includes(c.version)) {
                return reply(400, { ok: false, error: 'version menu harus v1 atau v2' });
            }
            for (const [k, max] of Object.entries(TEXT_LIMITS)) {
                if (c[k] !== undefined && (typeof c[k] !== 'string' || c[k].length > max)) {
                    return reply(400, { ok: false, error: `${k} harus teks (maks ${max} karakter)` });
                }
            }
            if (c.imageUrl != null && c.imageUrl !== '' && !isValidImageUrl(c.imageUrl)) {
                return reply(400, { ok: false, error: 'imageUrl harus URL https yang valid (maks 500 karakter)' });
            }
        }
        D.setGroupPlugin(db, m[1], m[2], m[3], { enabled: body.enabled, config: body.config });
        return reply(200, { ok: true });
    }

    // GET /internal/bots/:id/leaderboard?group=
    m = pathname.match(/^\/internal\/bots\/([^\/]+)\/leaderboard$/);
    if (req.method === 'DELETE' && m) {
        return reply(200, { ok: true, reset: D.resetXp(db, m[1], params.get('group') || 'global') });
    }
    if (req.method === 'GET' && m) {
        const gid = params.get('group') || 'global';
        const rows = D.leaderboard(db, m[1], gid);
        const names = D.userNames(db, m[1], rows.map(e => e.user_jid));
        const entries = rows.map(e => ({
            name: D.displayName(e.user_jid, names.get(e.user_jid)),
            userJid: e.user_jid,
            xp: e.xp,
            level: e.level
        }));
        return reply(200, { entries });
    }

    // ── VIP/VVIP Grup (pesanan manual dari !buyvip / !buyvvip, atau dari dashboard web) ──
    m = pathname.match(/^\/internal\/bots\/([^\/]+)\/groups\/([^\/]+)\/vip-order$/);
    if (m && req.method === 'POST') {
        const body = await readJsonBody(req, 1024);
        if (!['vip', 'vvip'].includes(body.tier)) return reply(400, { ok: false, error: 'tier harus vip atau vvip' });
        const g = D.listGroups(db, m[1]).find(x => x.group_jid === m[2]);
        if (!g) return reply(404, { ok: false, error: 'grup tidak ditemukan, muat ulang daftar grup' });
        const b = D.getBot(db, m[1]);
        const order = D.createGroupOrder(db, { botId: m[1], gid: m[2], name: g.name, tier: body.tier, by: 'web' });
        return reply(200, { order: { ...order, bot_name: b?.name ?? null, bot_number: b?.number ?? null } });
    }

    if (req.method === 'GET' && pathname === '/internal/group-orders') {
        const st = ['pending', 'approved', 'rejected'].includes(params.get('status')) ? params.get('status') : 'pending';
        return reply(200, { orders: D.listGroupOrders(db, st) });
    }
    m = pathname.match(/^\/internal\/group-orders\/([A-Z0-9-]{4,20})\/(approve|reject)$/);
    if (m && req.method === 'POST') {
        const order = D.getGroupOrder(db, m[1]);
        if (!order) return reply(404, { ok: false, error: 'pesanan tidak ditemukan' });
        const body = await readJsonBody(req, 2 * 1024);
        if (!D.decideGroupOrder(db, order.code, m[2] === 'approve' ? 'approved' : 'rejected', m[2] === 'reject' ? String(body.note || '').slice(0, 200) || null : null)) {
            return reply(409, { ok: false, error: 'pesanan sudah diproses' });
        }
        let until = null;
        if (m[2] === 'approve') {
            const days = Math.min(3650, Math.max(1, Math.floor(Number(body.days) || D.planPrice(db, order.tier).days)));
            until = D.grantGroupTier(db, order.bot_id, order.group_jid, order.group_name, order.tier, days);
        }
        const text = m[2] === 'approve'
            ? `✅ ${order.tier.toUpperCase()} Grup aktif sampai ${new Date(until).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' })}. Terima kasih! (${order.code})`
            : `❌ Pesanan ${order.code} ditolak admin. Hubungi admin untuk info lebih lanjut.`;
        try { // kabari grup (best effort; bot bisa saja sedang offline)
            if (manager.get(order.bot_id)?.connected) await makeSend(order.bot_id)(order.group_jid, { type: 'text', text });
        } catch { /* abaikan */ }
        return reply(200, { ok: true, status: m[2] === 'approve' ? 'approved' : 'rejected', until });
    }
    if (req.method === 'GET' && pathname === '/internal/group-vips') return reply(200, { groups: D.listGroupVips(db) });
    if (req.method === 'DELETE' && pathname === '/internal/group-vips') {
        const n = D.clearGroupTier(db, String(params.get('bot') || ''), String(params.get('group') || ''));
        return reply(n ? 200 : 404, { ok: !!n });
    }

    // Custom command (VIP+): GET daftar, PUT { name, target, replace }, DELETE ?name=
    m = pathname.match(/^\/internal\/bots\/([^\/]+)\/commands$/);
    if (m) {
        const row = D.getBot(db, m[1]);
        if (!row) return reply(404, { ok: false, error: 'bot tidak ditemukan' });
        const eligible = customEligible(row.plan) || D.anyGroupTier(db, row.id);
        if (req.method === 'GET') {
            return reply(200, {
                eligible, plan: row.plan, max: MAX_CUSTOM_CMDS,
                plugins: registry.modules.filter(p => p.commands?.length).map(p => ({ key: p.key, name: p.name || p.key, commands: p.commands })),
                custom: D.listCustomCmds(db, row.id).map(c => ({ name: c.name, target: c.target, replace: !!c.replace_orig }))
            });
        }
        if (!eligible) return reply(403, { ok: false, error: 'Custom command khusus paket VIP atau VVIP.' });
        if (req.method === 'PUT') {
            const body = await readJsonBody(req, 2 * 1024);
            const name = String(body.name || '').trim().toLowerCase();
            const target = String(body.target || '').trim().toLowerCase();
            if (!/^[a-z0-9_]{1,20}$/.test(name)) return reply(400, { ok: false, error: 'Nama command 1-20 karakter: huruf kecil, angka, atau _' });
            if (!registry.byCmd.has(target)) return reply(400, { ok: false, error: 'Command tujuan tidak ditemukan' });
            if (registry.byCmd.has(name)) return reply(400, { ok: false, error: 'Nama itu sudah dipakai command bawaan' });
            if (body.replace && ['menu', 'owner'].includes(target)) return reply(400, { ok: false, error: 'Command menu dan owner tidak bisa diganti nama (alias tetap boleh)' });
            const list = D.listCustomCmds(db, row.id);
            if (!list.some(c => c.name === name) && list.length >= MAX_CUSTOM_CMDS) {
                return reply(400, { ok: false, error: `Maksimal ${MAX_CUSTOM_CMDS} custom command` });
            }
            D.setCustomCmd(db, row.id, name, target, !!body.replace);
            return reply(200, { ok: true });
        }
        if (req.method === 'DELETE') {
            D.delCustomCmd(db, row.id, String(params.get('name') || '').toLowerCase());
            return reply(200, { ok: true });
        }
    }

    // GET /internal/plugins — daftar command + status maintenance (untuk panel admin web)
    if (req.method === 'GET' && pathname === '/internal/plugins') {
        const mt = D.maintenanceKeys(db);
        return reply(200, {
            plugins: registry.modules
                .filter(p => p.commands?.length)
                .map(p => ({ key: p.key, name: p.name || p.key, commands: p.commands, maintenance: mt.has(p.key) }))
        });
    }

    // PUT /internal/plugins/:key/maintenance { on: boolean }
    m = pathname.match(/^\/internal\/plugins\/([^\/]+)\/maintenance$/);
    if (m && req.method === 'PUT') {
        if (!registry.byKey.has(m[1])) return reply(404, { ok: false, error: 'plugin tidak ditemukan' });
        const body = await readJsonBody(req, 1024);
        D.setMaintenance(db, m[1], !!body?.on);
        return reply(200, { key: m[1], maintenance: !!body?.on });
    }

    // POST /internal/expire/run — paksa jalankan penjadwal (untuk test)
    if (req.method === 'POST' && pathname === '/internal/expire/run') {
        return reply(200, { actions: D.applyExpiry(db) });
    }

    // ── Harga & promo: web admin = sumber kebenaran, didorong ke sini ──
    // GET  /internal/pricing                -> { pricing, updated_at, updated_by }
    // PUT  /internal/pricing  body { plans } -> disanitasi lalu disimpan (idempotent).
    if (req.method === 'GET' && pathname === '/internal/pricing') {
        const meta = D.pricingMeta(db);
        return reply(200, { pricing: D.getPricing(db), updated_at: meta.updated_at, updated_by: meta.updated_by });
    }
    if (req.method === 'PUT' && pathname === '/internal/pricing') {
        const body = await readJsonBody(req, 16 * 1024);
        const doc = D.putPricing(db, body?.plans, { updated_by: String(body?.updated_by || 'admin').slice(0, 60) });
        console.log('[pricing] diperbarui dari web oleh', doc.updated_by);
        return reply(200, { ok: true, pricing: doc.plans, updated_at: doc.updated_at, updated_by: doc.updated_by });
    }

    return reply(404, { ok: false, error: 'not found' });
}

// ── /send-text lama (perilaku sama; sesi dari bot manager) ──
const MAX_TEXT_BODY = 8 * 1024;
const handleSendText = (req, reply) => {
    if (!API_KEY || !sameKey(req.headers['x-api-key'], API_KEY)) {
        return reply(401, { ok: false, error: 'unauthorized' });
    }
    const wanted = req.headers['x-session'];
    const state = wanted ? manager.get(String(wanted).trim()) : manager.all().find(s => s.connected);
    if (!state || !state.connected) {
        return reply(503, { ok: false, error: 'bot belum terhubung' });
    }

    const chunks = [];
    let size = 0;
    let aborted = false;

    req.on('data', chunk => {
        size += chunk.length;
        if (size > MAX_TEXT_BODY) {
            aborted = true;
            reply(413, { ok: false, error: 'body terlalu besar' });
            req.destroy();
            return;
        }
        chunks.push(chunk);
    });

    req.on('end', async () => {
        if (aborted) return;
        let body;
        try {
            body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
            return reply(400, { ok: false, error: 'body bukan JSON' });
        }

        const phone = digits(body?.phone);
        const text = typeof body?.text === 'string' ? body.text.trim() : '';
        if (phone.length < 8 || phone.length > 15) {
            return reply(400, { ok: false, error: 'phone tidak valid' });
        }
        if (!text || text.length > 1000) {
            return reply(400, { ok: false, error: 'text kosong atau terlalu panjang' });
        }

        try {
            await state.sock.message.send(`${phone}@s.whatsapp.net`, { type: 'text', text });
            reply(200, { ok: true });
        } catch (err) {
            // isi pesan (kode) sengaja TIDAK di-log
            console.error('[send-text] gagal:', err?.message || err);
            reply(500, { ok: false, error: 'gagal kirim teks' });
        }
    });

    req.on('error', () => reply(400, { ok: false, error: 'request error' }));
};

// ── /send-video lama (perilaku sama) ─────────────────────
const MAX_VIDEO_JOBS = Number(env('VIDEO_JOBS') || 2);
let activeJobs = 0;
const waiting = [];
const limitVideoJobs = async fn => {
    if (activeJobs >= MAX_VIDEO_JOBS) await new Promise(r => waiting.push(r));
    activeJobs += 1;
    try {
        return await fn();
    } finally {
        activeJobs -= 1;
        waiting.shift()?.();
    }
};

const handleSendVideo = (req, res, reply) => {
    if (!API_KEY || !sameKey(req.headers['x-api-key'], API_KEY)) {
        return reply(401, { ok: false, error: 'unauthorized' });
    }
    const wanted = req.headers['x-session'];
    const state = wanted ? manager.get(String(wanted).trim()) : manager.all().find(s => s.connected);
    if (!state || !state.connected) {
        return reply(503, { ok: false, error: 'bot belum terhubung' });
    }

    const phone = digits(req.headers['x-phone']);
    if (phone.length < 8) {
        return reply(400, { ok: false, error: 'x-phone tidak valid' });
    }

    let caption = '';
    try {
        caption = req.headers['x-caption'] ? decodeURIComponent(req.headers['x-caption']) : '';
    } catch {
        return reply(400, { ok: false, error: 'x-caption tidak valid' });
    }

    const declared = Number(req.headers['content-length'] || 0);
    if (declared > MAX_BYTES) {
        return reply(413, { ok: false, error: 'file terlalu besar' });
    }

    const id = crypto.randomBytes(6).toString('hex');
    const tmpIn = path.join(TMP_DIR, `${id}.in`);
    const tmpFiles = [tmpIn, `${tmpIn}.wa.mp4`];
    const cleanup = () => Promise.all(tmpFiles.map(f => fs.rm(f, { force: true }))).catch(() => {});

    let size = 0;
    let aborted = false;
    const out = createWriteStream(tmpIn);

    req.on('data', chunk => {
        size += chunk.length;
        if (size > MAX_BYTES && !aborted) {
            aborted = true;
            reply(413, { ok: false, error: 'file terlalu besar' });
            out.destroy();
            req.destroy();
            cleanup();
        }
    });
    req.pipe(out);

    out.on('error', err => {
        console.error('[send] tulis file sementara gagal:', err?.message || err);
        if (!res.headersSent) reply(500, { ok: false, error: 'gagal simpan video' });
        cleanup();
    });

    out.on('finish', async () => {
        if (aborted) return;
        try {
            if (!size) {
                return reply(400, { ok: false, error: 'body kosong' });
            }

            const free = await freeBytes();
            if (free < size * 4 + 64 * 1048576) {
                console.error(`[video ${id}] disk hampir penuh: sisa ${(free / 1048576).toFixed(0)} MB`);
                return reply(507, { ok: false, error: 'ruang disk server tidak cukup' });
            }

            const prepared = await limitVideoJobs(() =>
                prepareVideo(tmpIn, TMP_DIR, msg => console.log(`[video ${id}] ${msg}`))
            );
            if (prepared.converted) await fs.rm(tmpIn, { force: true });
            const v = prepared.info?.streams?.find(s => s.codec_type === 'video');
            console.log(
                `[video ${id}] kirim ke ${phone} (via ${state.id}): ${prepared.converted ? 'sudah dinormalisasi' : 'apa adanya'}`,
                v ? `${v.codec_name} ${v.width}x${v.height}` : ''
            );

            const content = {
                type: 'video',
                media: prepared.path,
                mimetype: 'video/mp4',
                caption,
                gifPlayback: false
            };
            const jid = `${phone}@s.whatsapp.net`;

            try {
                await state.sock.message.send(jid, content);
            } catch (firstErr) {
                console.warn(`[video ${id}] kirim gagal, coba lagi:`, firstErr?.message || firstErr);
                await new Promise(r => setTimeout(r, 2000));
                if (!state.connected) throw firstErr;
                await state.sock.message.send(jid, content);
            }

            reply(200, { ok: true });
        } catch (err) {
            console.error('[send] gagal:', err?.message || err);
            if (!res.headersSent) reply(500, { ok: false, error: 'gagal kirim video' });
        } finally {
            cleanup();
        }
    });

    req.on('error', () => {
        if (!res.headersSent) reply(400, { ok: false, error: 'request error' });
        cleanup();
    });
    req.on('aborted', cleanup);
};

server.on('error', err => {
    console.error('[api] server error:', err.code || err.message);
    process.exit(1);
});

// Bind eksplisit 0.0.0.0 (Pterodactyl menyuntik SERVER_PORT)
server.listen(PORT, '0.0.0.0', () => console.log(`[api] listening on 0.0.0.0:${PORT} (SERVER_PORT=${env('SERVER_PORT') || '-'} SEND_API_PORT=${env('SEND_API_PORT') || '-'})`));

// ── Lifecycle ───────────────────────────────────────────
process.on('unhandledRejection', err => console.error('[unhandledRejection]', err?.message || err));
process.on('uncaughtException', err => console.error('[uncaughtException]', err?.message || err));

// Tombol Stop di Pterodactyl mengirim SIGTERM/SIGINT: tutup dengan rapi —
// berhenti terima request, flush antrean kirim (anti-ban) dengan batas waktu,
// tutup semua sesi, flush+close DB, baru exit.
const withTimeout = (p, ms) => Promise.race([p, new Promise(r => setTimeout(r, ms))]);

let shuttingDown = false;
const shutdown = async signal => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`shutting down (${signal})...`);
    try {
        server.close();
        await withTimeout(queue.flushAll(), 8_000);
        for (const s of manager.all()) {
            try { await withTimeout(s.sock.disconnect(), 3_000); } catch { /* abaikan */ }
        }
        await withTimeout(store.destroy(), 3_000);
        db.pragma('wal_checkpoint(TRUNCATE)');
        db.close();
    } catch (err) {
        console.error('[shutdown]', err?.message || err);
    }
    process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
