// Database milik NeyhraBot (bot/lib/db.js) — SEKALI LAGI: file ini TIDAK
// menyentuh data/auth.db milik zapo. Semua tabel di bawah hidup di file
// SQLite terpisah (default data/neyhra.db) dan dikelola better-sqlite3.
//
// Tabel:
//   bots(id TEXT PK, owner_user_id, name, number, prefixes, owner_number,
//        plan, expires_at, status, shard, created_at)
//   groups(bot_id, group_jid, name, members, joined_at, enabled, PRIMARY KEY(bot_id, group_jid))
//   group_plugins(bot_id, group_jid, plugin_key, enabled, config, PRIMARY KEY(bot_id, group_jid, plugin_key))
//   usage(bot_id, user_jid, day, count, PRIMARY KEY(bot_id, user_jid, day))
//   wallet(user_jid, coin, PRIMARY KEY(user_jid))
//   xp(bot_id, group_jid, user_jid, xp, level, PRIMARY KEY(bot_id, group_jid, user_jid))
//   invoices(id TEXT PK, user_id, bot_id, plan, amount, status, qr_image, created_at, paid_at)
//   settings(key TEXT PK, value) — dokumen harga & promo (key 'pricing')
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DEFAULT_PRICING, sanitizePricing, effectivePrice } from './pricing.js';

export const PLAN_RANK = { free: 0, pro: 1, vip: 2, vvip: 3, premium: 4 };
// Harga paket default (kompatibilitas lama). Harga EFektif sekarang dibaca dari
// tabel settings (lihat getPricing/planPrice) — web admin mendorongnya lewat
// PUT /internal/pricing. PLAN_PRICE hanya dipakai kalau settings kosong.
export const PLAN_PRICE = DEFAULT_PRICING;

export const openDb = file => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new Database(file);
    db.pragma('journal_mode = WAL');
    db.exec(`
        CREATE TABLE IF NOT EXISTS bots(
            id TEXT PRIMARY KEY,
            owner_user_id TEXT NOT NULL,
            name TEXT NOT NULL,
            number TEXT,
            prefixes TEXT NOT NULL DEFAULT '["."]',
            owner_number TEXT,
            plan TEXT NOT NULL DEFAULT 'free',
            expires_at TEXT,
            status TEXT NOT NULL DEFAULT 'pending',
            shard INTEGER,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS groups(
            bot_id TEXT NOT NULL,
            group_jid TEXT NOT NULL,
            name TEXT,
            members INTEGER,
            joined_at TEXT,
            enabled INTEGER NOT NULL DEFAULT 1,
            PRIMARY KEY(bot_id, group_jid)
        );
        CREATE TABLE IF NOT EXISTS group_plugins(
            bot_id TEXT NOT NULL,
            group_jid TEXT NOT NULL,
            plugin_key TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 0,
            config TEXT,
            PRIMARY KEY(bot_id, group_jid, plugin_key)
        );
        CREATE TABLE IF NOT EXISTS usage(
            bot_id TEXT NOT NULL,
            user_jid TEXT NOT NULL,
            day TEXT NOT NULL,
            count INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY(bot_id, user_jid, day)
        );
        CREATE TABLE IF NOT EXISTS wallet(
            user_jid TEXT PRIMARY KEY,
            coin INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS xp(
            bot_id TEXT NOT NULL,
            group_jid TEXT NOT NULL,
            user_jid TEXT NOT NULL,
            xp INTEGER NOT NULL DEFAULT 0,
            level INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY(bot_id, group_jid, user_jid)
        );
        CREATE TABLE IF NOT EXISTS user_names(
            bot_id TEXT NOT NULL,
            user_jid TEXT NOT NULL,
            name TEXT,
            phone TEXT,
            updated_at TEXT,
            PRIMARY KEY(bot_id, user_jid)
        );
        CREATE TABLE IF NOT EXISTS group_orders(
            code TEXT PRIMARY KEY, bot_id TEXT NOT NULL, group_jid TEXT NOT NULL, group_name TEXT,
            tier TEXT NOT NULL, amount INTEGER NOT NULL, requested_by TEXT,
            status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL, decided_at TEXT, note TEXT
        );
        CREATE TABLE IF NOT EXISTS custom_cmds(
            bot_id TEXT NOT NULL, name TEXT NOT NULL, target TEXT NOT NULL, replace_orig INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY(bot_id, name)
        );
        CREATE TABLE IF NOT EXISTS plugin_maintenance(plugin_key TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS settings(
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS invoices(
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            bot_id TEXT,
            plan TEXT NOT NULL,
            amount INTEGER NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            qr_image TEXT,
            payment_url TEXT,
            created_at TEXT NOT NULL,
            paid_at TEXT
        );
    `);
    // Migrasi: versi lama menyimpan jid grup dengan %40 (tidak ter-decode) di group_plugins.
    // Pindahkan ke jid asli; kalau baris asli sudah ada, buang yang berkode.
    db.exec(`
        UPDATE OR IGNORE group_plugins SET group_jid=replace(group_jid,'%40','@') WHERE instr(group_jid,'%40')>0;
        DELETE FROM group_plugins WHERE instr(group_jid,'%40')>0;
    `);
    // Migrasi: tier per grup (VIP/VVIP Grup)
    const gcols = db.prepare('PRAGMA table_info(groups)').all().map(c => c.name);
    if (!gcols.includes('tier')) db.exec('ALTER TABLE groups ADD COLUMN tier TEXT');
    if (!gcols.includes('tier_until')) db.exec('ALTER TABLE groups ADD COLUMN tier_until TEXT');
    // Migrasi: key web lama 'work' sekarang 'coin' (sama dengan key plugin di bot).
    db.exec(`UPDATE OR IGNORE group_plugins SET plugin_key='coin' WHERE plugin_key='work'; DELETE FROM group_plugins WHERE plugin_key='work';`);
    return db;
};

// ── Harga & promo (diatur admin dari web, didorong via /internal/pricing) ─
// Disimpan di settings key 'pricing'; absen/rusak = DEFAULT_PRICING. Cache
// WeakMap per db supaya getPricing tidak membaca SQLite tiap pesan.
const pricingCache = new WeakMap();
export const getPricing = db => {
    if (pricingCache.has(db)) return pricingCache.get(db);
    let pricing = DEFAULT_PRICING;
    try {
        const row = db.prepare("SELECT value FROM settings WHERE key='pricing'").get();
        if (row) pricing = sanitizePricing(JSON.parse(row.value).plans);
    } catch (err) {
        console.warn('[pricing] settings rusak, pakai default:', err?.message || err);
    }
    pricingCache.set(db, pricing);
    return pricing;
};
export const putPricing = (db, raw, meta = {}) => {
    const clean = sanitizePricing(raw);
    const doc = { plans: clean, updated_at: meta.updated_at || new Date().toISOString(), updated_by: meta.updated_by || null };
    db.prepare(`INSERT INTO settings(key, value) VALUES('pricing', ?)
                ON CONFLICT(key) DO UPDATE SET value=excluded.value`)
        .run(JSON.stringify(doc));
    pricingCache.set(db, clean);
    return doc;
};
export const pricingMeta = db => {
    try {
        const row = db.prepare("SELECT value FROM settings WHERE key='pricing'").get();
        if (!row) return { updated_at: null, updated_by: null };
        const { updated_at, updated_by } = JSON.parse(row.value);
        return { updated_at: updated_at ?? null, updated_by: updated_by ?? null };
    } catch { return { updated_at: null, updated_by: null }; }
};
// Harga efektif satu plan (promo aktif -> harga promo). Dipakai buyvip,
// createGroupOrder, sponsor, dan default durasi ACC pesanan grup.
export const planPrice = (db, plan, now = Date.now()) => {
    const def = getPricing(db)[plan] || DEFAULT_PRICING[plan];
    return effectivePrice(def, now);
};

// ── VIP / VVIP GRUP ─────────────────────────────────────
// Tier melekat ke SATU grup (tidak bisa dipindah). Paket efektif di grup = yang lebih tinggi
// antara paket bot dan tier grup (tier yang sudah lewat masa aktif diabaikan).
export const groupTier = (db, botId, gid, now = Date.now()) => {
    const r = db.prepare('SELECT tier, tier_until FROM groups WHERE bot_id=? AND group_jid=?').get(botId, gid);
    if (!r?.tier) return null;
    if (r.tier_until && Date.parse(r.tier_until) <= now) return null;
    return { tier: r.tier, until: r.tier_until };
};
export const betterPlan = (a, b) => ((PLAN_RANK[b] ?? -1) > (PLAN_RANK[a] ?? 0) ? b : a);
export const anyGroupTier = (db, botId) =>
    !!db.prepare("SELECT 1 FROM groups WHERE bot_id=? AND tier IN ('vip','vvip') AND (tier_until IS NULL OR tier_until > ?)")
        .get(botId, new Date().toISOString());

const ORDER_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const makeGroupOrderCode = () => 'GV-' + [...crypto.randomBytes(6)].map(b => ORDER_ALPHABET[b % ORDER_ALPHABET.length]).join('');

// Pesanan VIP/VVIP grup dari command !buyvip / !buyvvip. Pesanan pending yang sama dipakai ulang.
export const createGroupOrder = (db, { botId, gid, name, tier, by }) => {
    const ex = db.prepare("SELECT * FROM group_orders WHERE bot_id=? AND group_jid=? AND tier=? AND status='pending'").get(botId, gid, tier);
    if (ex) return ex;
    const o = { code: makeGroupOrderCode(), bot_id: botId, group_jid: gid, group_name: name ?? null, tier,
        amount: planPrice(db, tier).amount, requested_by: by ?? null, status: 'pending', created_at: new Date().toISOString(), decided_at: null, note: null };
    db.prepare(`INSERT INTO group_orders(code,bot_id,group_jid,group_name,tier,amount,requested_by,status,created_at)
                VALUES(@code,@bot_id,@group_jid,@group_name,@tier,@amount,@requested_by,@status,@created_at)`).run(o);
    return o;
};
export const getGroupOrder = (db, code) => db.prepare('SELECT * FROM group_orders WHERE code=?').get(code);
export const listGroupOrders = (db, status = 'pending') =>
    db.prepare(`SELECT o.*, b.name AS bot_name FROM group_orders o LEFT JOIN bots b ON b.id=o.bot_id
                WHERE o.status=? ORDER BY o.created_at DESC LIMIT 100`).all(status);
export const decideGroupOrder = (db, code, status, note = null) =>
    db.prepare("UPDATE group_orders SET status=?, decided_at=?, note=? WHERE code=? AND status='pending'")
        .run(status, new Date().toISOString(), note, code).changes === 1;
// Pasang tier di grup. Tier sama + masih aktif = perpanjang dari masa aktif lama; selain itu mulai dari sekarang.
export const grantGroupTier = (db, botId, gid, name, tier, days) => {
    const cur = groupTier(db, botId, gid);
    const base = cur && cur.tier === tier && cur.until ? Math.max(Date.now(), Date.parse(cur.until)) : Date.now();
    const until = new Date(base + days * 864e5).toISOString();
    db.prepare(`INSERT INTO groups(bot_id,group_jid,name,enabled,tier,tier_until) VALUES(?,?,?,1,?,?)
                ON CONFLICT(bot_id,group_jid) DO UPDATE SET tier=excluded.tier, tier_until=excluded.tier_until`)
        .run(botId, gid, name ?? null, tier, until);
    return until;
};
export const clearGroupTier = (db, botId, gid) =>
    db.prepare('UPDATE groups SET tier=NULL, tier_until=NULL WHERE bot_id=? AND group_jid=?').run(botId, gid).changes;
export const listGroupVips = db =>
    db.prepare(`SELECT g.bot_id, g.group_jid, g.name, g.tier, g.tier_until, b.name AS bot_name FROM groups g
                LEFT JOIN bots b ON b.id=g.bot_id WHERE g.tier IS NOT NULL AND (g.tier_until IS NULL OR g.tier_until > ?)
                ORDER BY g.tier_until`).all(new Date().toISOString());

// ── Custom command per bot (alias / ganti nama utama) ───
export const listCustomCmds = (db, botId) => db.prepare('SELECT name, target, replace_orig FROM custom_cmds WHERE bot_id=? ORDER BY name').all(botId);
export const setCustomCmd = (db, botId, name, target, replace) =>
    db.prepare(`INSERT INTO custom_cmds(bot_id,name,target,replace_orig) VALUES(?,?,?,?)
                ON CONFLICT(bot_id,name) DO UPDATE SET target=excluded.target, replace_orig=excluded.replace_orig`)
        .run(botId, name, target, replace ? 1 : 0);
export const delCustomCmd = (db, botId, name) => db.prepare('DELETE FROM custom_cmds WHERE bot_id=? AND name=?').run(botId, name).changes;

// ── Maintenance per plugin (diatur admin dari web) ──────
export const maintenanceKeys = db => new Set(db.prepare('SELECT plugin_key FROM plugin_maintenance').all().map(r => r.plugin_key));
export const isMaintenance = (db, key) => !!db.prepare('SELECT 1 FROM plugin_maintenance WHERE plugin_key=?').get(key);
export const setMaintenance = (db, key, on) => on
    ? db.prepare('INSERT OR IGNORE INTO plugin_maintenance(plugin_key) VALUES(?)').run(key)
    : db.prepare('DELETE FROM plugin_maintenance WHERE plugin_key=?').run(key);

export const newId = prefix => `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
export const today = () => new Date().toISOString().slice(0, 10);

// ── Bots ─────────────────────────────────────────────────
export const listBots = (db, ownerUserId) =>
    (ownerUserId != null
        ? db.prepare('SELECT * FROM bots WHERE owner_user_id=? ORDER BY created_at').all(ownerUserId)
        : db.prepare('SELECT * FROM bots ORDER BY created_at').all());

export const getBot = (db, id) => db.prepare('SELECT * FROM bots WHERE id=?').get(id);

export const insertBot = (db, b) =>
    db.prepare(`INSERT INTO bots(id,owner_user_id,name,number,prefixes,owner_number,plan,expires_at,status,shard,created_at)
                VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
        .run(
            b.id, b.ownerUserId, b.name, b.number ?? null,
            JSON.stringify(b.prefixes), b.ownerNumber ?? null,
            b.plan || 'free', b.expiresAt ?? null, b.status || 'pending',
            b.shard ?? null, b.createdAt || new Date().toISOString()
        );

export const updateBot = (db, id, fields) => {
    const keys = Object.keys(fields);
    if (!keys.length) return;
    db.prepare(`UPDATE bots SET ${keys.map(k => `${k}=?`).join(',')} WHERE id=?`)
        .run(...keys.map(k => fields[k]), id);
};

export const deleteBotRow = (db, id) => {
    db.prepare('DELETE FROM custom_cmds WHERE bot_id=?').run(id);
    db.prepare('DELETE FROM group_plugins WHERE bot_id=?').run(id);
    db.prepare('DELETE FROM groups WHERE bot_id=?').run(id);
    db.prepare('DELETE FROM usage WHERE bot_id=?').run(id);
    db.prepare('DELETE FROM xp WHERE bot_id=?').run(id);
    db.prepare('DELETE FROM user_names WHERE bot_id=?').run(id);
    db.prepare('DELETE FROM bots WHERE id=?').run(id);
};

// ── Paket ───────────────────────────────────────────────
// Level: free 0 < pro 1 < vip 2 < vvip 3 < premium 4.
export const planRank = plan => PLAN_RANK[plan] ?? 0;

// Aturan downgrade saat masa aktif habis (Fase 1):
//   - pro/vip/vvip turun ke free, bot tetap jalan.
//   - premium (akun pribadi, bukan bot) -> sesi diputus (status disconnected).
export const applyExpiry = (db, now = new Date()) => {
    const expired = db.prepare(
        `SELECT id, plan, owner_number, expires_at FROM bots
         WHERE expires_at IS NOT NULL AND expires_at < ? AND plan != 'free'`
    ).all(now.toISOString());

    const actions = [];
    for (const b of expired) {
        if (b.plan === 'premium') {
            updateBot(db, b.id, { status: 'disconnected', plan: 'free', expires_at: null });
            actions.push({ id: b.id, action: 'disconnect' });
        } else {
            updateBot(db, b.id, { plan: 'free', expires_at: null });
            actions.push({ id: b.id, action: 'downgrade' });
        }
    }
    return actions;
};

// Peringatan H-3 dan H-1 ke nomor owner. return daftar {bot, day} yang harus
// dikirimi pesan; pengiriman dilakukan pemanggil lewat antrean sesi.
export const expiryWarnings = (db, now = new Date()) => {
    const rows = db.prepare(
        `SELECT id, plan, owner_number, expires_at FROM bots
         WHERE expires_at IS NOT NULL AND plan != 'free' AND owner_number IS NOT NULL`
    ).all();
    const out = [];
    for (const b of rows) {
        // H-3: sisa 48-72 jam; H-1: sisa 0-24 jam. Pakai window jam supaya
        // tidak terlewat gara-gara pembulatan hari saat waktu berjalan.
        const hoursLeft = (new Date(b.expires_at) - now) / 36e5;
        if (hoursLeft > 48 && hoursLeft <= 72) out.push({ bot: b, day: 3 });
        else if (hoursLeft > 0 && hoursLeft <= 24) out.push({ bot: b, day: 1 });
    }
    return out;
};

// ── Grup & plugin ───────────────────────────────────────
export const listGroups = (db, botId) =>
    db.prepare('SELECT * FROM groups WHERE bot_id=? ORDER BY name').all(botId);

export const upsertGroups = (db, botId, groups) => {
    const tx = db.transaction(gs => {
        const up = db.prepare(`INSERT INTO groups(bot_id,group_jid,name,members,joined_at,enabled)
                               VALUES(?,?,?,?,?,1)
                               ON CONFLICT(bot_id,group_jid) DO UPDATE SET name=excluded.name, members=excluded.members`);
        for (const g of gs) up.run(botId, g.jid, g.name ?? null, g.members ?? null, g.joinedAt ?? null);
    });
    tx(groups);
};

export const setGroupEnabled = (db, botId, gid, enabled) =>
    db.prepare('UPDATE groups SET enabled=? WHERE bot_id=? AND group_jid=?')
        .run(enabled ? 1 : 0, botId, gid);

// Matikan/nyalakan SEMUA grup milik satu bot sekaligus. Return jumlah baris berubah.
export const setAllGroupsEnabled = (db, botId, enabled) =>
    db.prepare('UPDATE groups SET enabled=? WHERE bot_id=?').run(enabled ? 1 : 0, botId).changes;

export const listGroupPlugins = (db, botId, gid) =>
    db.prepare('SELECT plugin_key, enabled, config FROM group_plugins WHERE bot_id=? AND group_jid=?').all(botId, gid);

export const setGroupPlugin = (db, botId, gid, key, { enabled, config }) => {
    if (enabled !== undefined || config !== undefined) {
        const cur = db.prepare('SELECT enabled, config FROM group_plugins WHERE bot_id=? AND group_jid=? AND plugin_key=?')
            .get(botId, gid, key);
        db.prepare(`INSERT INTO group_plugins(bot_id,group_jid,plugin_key,enabled,config) VALUES(?,?,?,?,?)
                    ON CONFLICT(bot_id,group_jid,plugin_key) DO UPDATE SET
                      enabled=COALESCE(excluded.enabled, group_plugins.enabled),
                      config=COALESCE(excluded.config, group_plugins.config)`)
            .run(botId, gid, key,
                enabled === undefined ? (cur?.enabled ?? 0) : (enabled ? 1 : 0),
                config === undefined ? (cur?.config ?? null) : JSON.stringify(config));
    }
};

// Set banyak plugin/command sekaligus di satu grup (config lama tetap utuh).
export const setGroupPluginsEnabled = (db, botId, gid, keys, enabled) => {
    const tx = db.transaction(ks => { for (const k of ks) setGroupPlugin(db, botId, gid, k, { enabled }); });
    tx(keys);
    return keys.length;
};

// ── Limit & coin ────────────────────────────────────────
export const getUsage = (db, botId, userJid, day = today()) =>
    db.prepare('SELECT count FROM usage WHERE bot_id=? AND user_jid=? AND day=?').get(botId, userJid, day)?.count ?? 0;

export const incUsage = (db, botId, userJid, by = 1, day = today()) =>
    db.prepare(`INSERT INTO usage(bot_id,user_jid,day,count) VALUES(?,?,?,?)
                ON CONFLICT(bot_id,user_jid,day) DO UPDATE SET count=count+excluded.count`)
        .run(botId, userJid, day, by);

export const getWallet = (db, userJid) =>
    db.prepare('SELECT coin FROM wallet WHERE user_jid=?').get(userJid)?.coin ?? 0;

export const addCoin = (db, userJid, by) =>
    db.prepare(`INSERT INTO wallet(user_jid,coin) VALUES(?,?)
                ON CONFLICT(user_jid) DO UPDATE SET coin=coin+?`)
        .run(userJid, by, by);

// ── Nama tampilan (leaderboard) ──────────────────────────
// Simpan nama WhatsApp (pushName) + nomor telepon kalau diketahui. Jid @lid
// bukan nomor telepon, jadi nomor hanya diisi dari jid biasa atau alias nomor.
const cleanName = n => String(n ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60);
export const phoneFromJid = jid => (String(jid || '').endsWith('@s.whatsapp.net') ? String(jid).split('@')[0].split(':')[0].replace(/\D/g, '') : '');

export const saveUserName = (db, botId, userJid, { name, phone } = {}) => {
    const n = cleanName(name) || null;
    const ph = String(phone || phoneFromJid(userJid) || '').replace(/\D/g, '') || null;
    if (!n && !ph) return;
    db.prepare(`INSERT INTO user_names(bot_id,user_jid,name,phone,updated_at) VALUES(?,?,?,?,?)
                ON CONFLICT(bot_id,user_jid) DO UPDATE SET
                  name=COALESCE(excluded.name, user_names.name),
                  phone=COALESCE(excluded.phone, user_names.phone),
                  updated_at=excluded.updated_at`)
        .run(botId, userJid, n, ph, new Date().toISOString());
};

// Urutan: nama WhatsApp -> nomor telepon -> "Anggota ••1234" (TIDAK pernah menampilkan @lid mentah).
export const displayName = (userJid, row) => {
    if (row?.name) return row.name;
    const phone = row?.phone || phoneFromJid(userJid);
    if (phone) return `+${phone}`;
    const tail = String(userJid || '').split('@')[0].replace(/\D/g, '').slice(-4);
    return tail ? `Anggota ••${tail}` : 'Anggota';
};

export const userNames = (db, botId, jids) => {
    const out = new Map();
    const get = db.prepare('SELECT name, phone FROM user_names WHERE bot_id=? AND user_jid=?');
    for (const j of jids) out.set(j, get.get(botId, j));
    return out;
};

// ── XP / leaderboard ────────────────────────────────────
export const addXp = (db, botId, gid, userJid, by) => {
    const cur = db.prepare('SELECT xp FROM xp WHERE bot_id=? AND group_jid=? AND user_jid=?').get(botId, gid, userJid);
    const xp = (cur?.xp ?? 0) + by;
    const level = Math.floor(Math.sqrt(xp / 40));
    db.prepare(`INSERT INTO xp(bot_id,group_jid,user_jid,xp,level) VALUES(?,?,?,?,?)
                ON CONFLICT(bot_id,group_jid,user_jid) DO UPDATE SET xp=excluded.xp, level=excluded.level`)
        .run(botId, gid, userJid, xp, level);
    return { xp, level };
};

// Reset XP & level: 'global' = semua grup bot itu, selain itu satu grup. Return jumlah baris dihapus.
export const resetXp = (db, botId, gid) =>
    (gid === 'global'
        ? db.prepare('DELETE FROM xp WHERE bot_id=?').run(botId)
        : db.prepare('DELETE FROM xp WHERE bot_id=? AND group_jid=?').run(botId, gid)).changes;

export const leaderboard = (db, botId, gid) =>
    // 'global' = total seluruh grup bot itu (query 1 param), selain itu per grup (2 param)
    (gid === 'global'
        ? db.prepare(`SELECT user_jid, SUM(xp) as xp, MAX(level) as level FROM xp
                      WHERE bot_id=? GROUP BY user_jid ORDER BY xp DESC LIMIT 100`)
            .all(botId)
        : db.prepare('SELECT user_jid, xp, level FROM xp WHERE bot_id=? AND group_jid=? ORDER BY xp DESC LIMIT 100')
            .all(botId, gid));
