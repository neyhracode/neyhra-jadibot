// Runner pesan masuk: dipasang per sesi lewat sock.on('message').
// Urutan (sesuai prompt Fase 2): parse prefix -> cari plugin -> gate
// (sesi aktif, grup aktif, plugin aktif, tier, limit, cooldown) -> jalankan
// handler -> kirim hasil (plus sponsor kalau paket gratis).
//
// Semua pengiriman lewat ctx.send() yang dibungkus antrean (anti-ban, Fase 4).
import path from 'node:path';

import { parseCommand, extractText, GROUP_INVITE_RE } from './command.js';
import { gate, withSponsor, customEligible } from './gate.js';
import * as D from './db.js';
import { COOLDOWN } from '../plugins/consts.js';
import { renderWelcome, renderGoodbye, fillText } from '../plugins/welcome.js';
import { renderCard, normStyle } from './card.js';

// Batas unduhan media (byte): cegah file raksasa memenuhi RAM panel.
export const MAX_MEDIA_BYTES = 15 * 1024 * 1024;

// zapo: sock.message.downloadBytes(event | proto message) -> Uint8Array.
// (sock.media TIDAK ada di WaClient; fallback hanya untuk mock lama.)
const downloadBytes = async (sock, source) => {
    if (typeof sock.message?.downloadBytes === 'function') {
        return Buffer.from(await sock.message.downloadBytes(source));
    }
    if (typeof sock.media?.download === 'function') return Buffer.from(await sock.media.download(source));
    throw new Error('sock.message.downloadBytes tidak tersedia');
};

const lenOf = v => Number(v?.toString?.() ?? v) || 0; // fileLength bisa Long (protobuf)

// Ambil media dari proto IMessage. null = tidak ada media.
// Hasil: { buffer, type, mimetype, seconds, animated } atau { error, type }
// (error: 'too_big' | 'download_failed') supaya plugin bisa memberi tahu user.
// opts.audio = true → audioMessage ikut dianggap media (hanya untuk plugin yang minta,
// mis. .as; plugin lain seperti .s tidak terpengaruh).
export const extractMedia = async (sock, message, source = message, { audio = false } = {}) => {
    const node = message?.imageMessage || message?.videoMessage || message?.stickerMessage
        || (audio ? message?.audioMessage : null);
    if (!node) return null;
    const type = message.imageMessage ? 'image' : message.stickerMessage ? 'sticker'
        : message.audioMessage ? 'audio' : 'video';
    if (lenOf(node.fileLength) > MAX_MEDIA_BYTES) return { error: 'too_big', type };
    try {
        const buffer = await downloadBytes(sock, source);
        return {
            buffer,
            type,
            mimetype: node.mimetype,
            seconds: node.seconds,
            animated: !!(node.gifPlayback || node.isAnimated)
        };
    } catch (err) {
        console.error('[runner] gagal download media:', err?.message || err);
        return { error: 'download_failed', type };
    }
};

export const attachRunner = ({ sock, row: initialRow, db, registry, send, afkMap, workMap, lastCmdAt, lastWorkAt }) => {
    const tag = initialRow.id;
    // `row` yang dipegang saat sesi dibuat cepat basi: status (pending -> connected),
    // plan, dan prefix berubah di DB, bukan di objek itu. Baca ulang tiap pesan
    // supaya gate tidak menolak command dengan "sesi bot sedang tidak aktif".
    const freshRow = () => D.getBot(db, tag) || initialRow;
    const row = initialRow;

    sock.on('message', async event => {
        try {
            await handleMessage({ event, sock, row: freshRow(), db, registry, send, afkMap, workMap, lastCmdAt, lastWorkAt });
        } catch (err) {
            console.error(`[${tag}] [runner] error:`, err?.message || err);
        }
    });

    // Welcome/leave dari event group (action add/remove)
    sock.on('group', async event => {
        try {
            await handleGroupEvent({ event, sock, row: freshRow(), db, send });
        } catch (err) {
            console.error(`[${tag}] [group] error:`, err?.message || err);
        }
    });
};

// ── Event grup: welcome / goodbye ────────────────────────
// Deteksi dibuat longgar karena bentuk event zapo bisa beda antar versi:
//   - aksi: add|join|invite|joined  -> welcome ; remove|leave|left|kick|removed -> goodbye
//   - jid grup: groupJid | jid | chatJid | id | from | key.remoteJid | group.jid | (event.data.*)
//   - peserta : participants[] | participant | users[] berisi string jid ATAU objek
//               { jid|id|lid, phoneNumber|pn|phone, name|notify|pushName }
// Aturan kirim: sesi tersambung, grup aktif, dan plugin welcome/goodbye dinyalakan eksplisit.
const MAX_WELCOME_PER_EVENT = 5; // anggota masuk massal: jangan banjir pesan (anti-ban)
const DEDUP_MS = 20_000;         // event yang sama sering datang dobel
const WELCOME_ACTIONS = new Set(['add', 'join', 'joined', 'invite', 'invited']);
const GOODBYE_ACTIONS = new Set(['remove', 'removed', 'leave', 'left', 'kick', 'kicked']);

const digitsOf = jid => String(jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
const asJid = v => (typeof v === 'string' && v.includes('@') ? v : null);

export const parseGroupEvent = raw => {
    const ev = raw?.data && typeof raw.data === 'object' && !raw.action ? { ...raw, ...raw.data } : (raw || {});
    // event zapo membawa node mentah: rawActionNode = { tag: 'add'|'remove'|..., content: [participant...] }
    const node = ev.rawActionNode && typeof ev.rawActionNode === 'object' ? ev.rawActionNode : null;
    const action = String(ev.action || ev.type || ev.event || node?.tag || '').toLowerCase();
    const kind = WELCOME_ACTIONS.has(action) ? 'welcome' : GOODBYE_ACTIONS.has(action) ? 'goodbye' : null;

    const groupJid = [ev.groupJid, ev.jid, ev.chatJid, ev.id, ev.from, ev.key?.remoteJid, ev.group?.jid, ev.group?.id]
        .find(j => typeof j === 'string' && j.endsWith('@g.us')) || null;

    const fromNode = Array.isArray(node?.content)
        ? node.content.filter(c => c?.tag === 'participant' && c.attrs).map(c => c.attrs) : [];
    const list = [ev.participants, ev.users, ev.jids].find(a => Array.isArray(a) && a.length)
        || (ev.participant ? [ev.participant] : fromNode);
    // rawNode.attrs.notify = nama WA pelaku (mis. yang keluar sendiri); "invite" bukan nama
    const actor = ev.rawNode?.attrs?.participant;
    const actorName = ev.rawNode?.attrs?.notify;
    const participants = [];
    const seen = new Set();
    for (const p of list) {
        const o = typeof p === 'string' ? { jid: p } : (p || {});
        const jid = asJid(o.jid) || asJid(o.id) || asJid(o.lid) || asJid(o.userJid);
        if (!jid) continue;
        const pnRaw = o.phoneNumber || o.pn || o.phone || o.phone_number;
        const phone = D.phoneFromJid(asJid(pnRaw) || '') || (/^\d{6,}$/.test(String(pnRaw || '')) ? String(pnRaw) : '')
            || D.phoneFromJid(jid);
        const name = o.name || o.notify || o.pushName
            || (actor && actor === jid && actorName && actorName !== 'invite' ? actorName : null);
        if (seen.has(jid)) continue;
        seen.add(jid);
        participants.push({ jid, phone, name });
    }
    return { action, kind, groupJid, participants };
};

const seenEvents = new Map(); // `${bot}|${grup}|${kind}|${digits}` -> ts
const isDuplicate = key => {
    const now = Date.now();
    for (const [k, t] of seenEvents) if (now - t > DEDUP_MS) seenEvents.delete(k);
    if (seenEvents.has(key)) return true;
    seenEvents.set(key, now);
    return false;
};

const warnedActions = new Set();

// Foto profil: API zapo belum terverifikasi, jadi coba beberapa kemungkinan nama method
// dan diam-diam jatuh ke avatar inisial kalau tidak ada yang cocok.
export const fetchAvatar = async (sock, jid) => {
    const cands = [
        [sock.profile, 'getProfilePicture'], [sock.profile, 'getPicture'], [sock.profile, 'profilePictureUrl'],
        [sock.contact, 'getProfilePicture'], [sock.chat, 'getProfilePicture']
    ];
    for (const [obj, fn] of cands) {
        if (typeof obj?.[fn] !== 'function') continue;
        try {
            const r = await Promise.race([obj[fn](jid), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 5000))]);
            if (r && typeof r !== 'string' && (Buffer.isBuffer(r) || r instanceof Uint8Array)) return Buffer.from(r);
            const url = typeof r === 'string' ? r : r?.url || r?.directPath;
            if (typeof url !== 'string' || !/^https?:\/\//.test(url)) continue;
            const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
            if (!res.ok) continue;
            const buf = Buffer.from(await res.arrayBuffer());
            if (buf.length && buf.length < 2 * 1024 * 1024) return buf;
        } catch { /* coba kandidat berikutnya */ }
    }
    return null;
};

export const handleGroupEvent = async ({ event, sock, row, db, send, renderCard: renderImpl = renderCard }) => {
    if (process.env.GROUP_DEBUG === '1') {
        try { console.log(`[${row?.id}] [group] event:`, JSON.stringify(event, (_, v) => (typeof v === 'bigint' ? String(v) : v)).slice(0, 2500)); } catch { /* abaikan */ }
    }
    if (!row || row.status !== 'connected') return;

    const { action, kind, groupJid, participants } = parseGroupEvent(event);
    if (!kind) {
        // aksi lain (promote/demote/subject, dll) normal; tampilkan sekali saja kalau tak dikenal
        if (action && !['promote', 'demote', 'modify', 'subject', 'announce', 'restrict', 'description'].includes(action) && !warnedActions.has(action)) {
            warnedActions.add(action);
            console.warn(`[${row.id}] [group] aksi tidak dikenal "${action}" (set GROUP_DEBUG=1 untuk lihat event mentah)`);
        }
        return;
    }
    if (!groupJid) {
        console.warn(`[${row.id}] [group] event ${action} tanpa jid grup (set GROUP_DEBUG=1 untuk lihat event mentah)`);
        return;
    }

    const g = db.prepare('SELECT name, members, enabled FROM groups WHERE bot_id=? AND group_jid=?').get(row.id, groupJid);
    if (g && !g.enabled) return;

    const gp = db.prepare('SELECT enabled, config FROM group_plugins WHERE bot_id=? AND group_jid=? AND plugin_key=?')
        .get(row.id, groupJid, kind);
    if (!gp?.enabled) return;
    let cfg = null;
    try { cfg = gp.config ? JSON.parse(gp.config) : null; } catch { /* config rusak: pakai default */ }

    const botDigits = digitsOf(row.number);
    const targets = participants
        .filter(p => !(botDigits && (digitsOf(p.jid) === botDigits || p.phone === botDigits))) // jangan sambut bot sendiri
        .filter(p => !isDuplicate(`${row.id}|${groupJid}|${kind}|${digitsOf(p.jid)}`))
        .slice(0, MAX_WELCOME_PER_EVENT);
    if (!targets.length) return;

    let meta = null;
    try { meta = await sock.group.queryGroupMetadata(groupJid); } catch { /* grup mungkin sudah ditinggalkan */ }
    const groupName = meta?.subject || g?.name || 'grup ini';
    const count = meta?.participants?.length ?? Math.max(0, (g?.members ?? 0) + (kind === 'welcome' ? 1 : -1));
    const render = kind === 'welcome' ? renderWelcome : renderGoodbye;
    const rawTitle = cfg?.title || (kind === 'welcome' ? 'Selamat datang!' : 'Sampai jumpa!');

    for (const p of targets) {
        // simpan nama/nomor yang ikut di event supaya leaderboard juga terbantu
        try { if (p.name || p.phone) D.saveUserName(db, row.id, p.jid, { name: p.name, phone: p.phone }); } catch { /* abaikan */ }
        const saved = D.userNames(db, row.id, [p.jid]).get(p.jid);
        const display = saved?.name || (saved?.phone || p.phone ? `+${saved?.phone || p.phone}` : 'Anggota baru');

        const text = render(cfg, { user: `@${digitsOf(p.jid)}`, groupName, count, botName: row.name });
        // teks di kartu memakai nama asli (bukan @mention); variabel berlaku juga di judul & subjudul
        const cardVars = { user: display, groupName, count, botName: row.name };
        const title = fillText(rawTitle, cardVars);
        const subtitle = typeof cfg?.subtitle === 'string' ? fillText(cfg.subtitle, cardVars) : undefined;
        const mentions = { contextInfo: { mentionedJids: [p.jid] } };

        let sentImage = false;
        if (cfg?.card !== false) { // card:false = hanya teks
            try {
                const avatarBuffer = cfg?.showPfp === false ? null : await fetchAvatar(sock, p.jid);
                const png = await renderImpl(
                    {
                        kind, theme: cfg?.theme === 'light' ? 'light' : 'dark', style: normStyle(cfg?.style),
                        title, subtitle, showCount: cfg?.showCount !== false,
                        name: display, groupName, count, botName: row.name
                    },
                    { avatarBuffer }
                );
                await send(groupJid, { type: 'image', media: png, mimetype: 'image/png', caption: text, ...mentions });
                sentImage = true;
            } catch (err) {
                console.error(`[${row.id}] [group] kartu gagal, kirim teks:`, err?.message || err);
            }
        }
        if (!sentImage) await send(groupJid, { type: 'text', text: cfg?.title ? `*${title}*\n${text}` : text, ...mentions });
    }
};

export const handleMessage = async ({ event, sock, row, db, registry, send, afkMap = new Map(), workMap = new Map(), lastCmdAt = new Map(), lastWorkAt = new Map() }) => {
    const key = event.key;
    if (key?.fromMe) return; // pesan dari bot sendiri: abaikan

    const remoteJid = key?.remoteJid;
    if (!remoteJid) return;
    const isGroup = key?.isGroup ?? remoteJid.endsWith('@g.us');
    const senderJid = isGroup ? key.participant : remoteJid;
    if (!senderJid) return;

    const text = extractText(event.message);
    const prefixes = JSON.parse(row.prefixes || '["."]');
    let cmd = parseCommand(text, prefixes);

    // Paket efektif: di grup = paket bot atau tier VIP/VVIP grup itu (mana yang lebih tinggi).
    const gTier = isGroup ? D.groupTier(db, row.id, remoteJid) : null;
    const effPlan = gTier ? D.betterPlan(row.plan, gTier.tier) : row.plan;

    // Custom command (VIP+): alias -> command asli; command asli yang sudah "diganti nama" tidak lagi jalan.
    const customCmds = customEligible(effPlan) ? D.listCustomCmds(db, row.id) : [];
    if (cmd && customCmds.length) {
        const hit = customCmds.find(c => c.name === cmd.name);
        if (hit) cmd = { ...cmd, name: hit.target };
        else if (customCmds.some(c => c.replace_orig && c.target === cmd.name)) cmd = null;
    }

    // XP/leaderboard: tiap pesan di grup menambah XP pengirim (ringkas, isi pesan tidak disimpan)
    // Grup yang dimatikan dari dashboard tidak menghitung XP.
    const xpGroupOn = !isGroup || (db.prepare('SELECT enabled FROM groups WHERE bot_id=? AND group_jid=?').get(row.id, remoteJid)?.enabled ?? 1);
    if (isGroup && xpGroupOn && row.status === 'connected') {
        try { D.addXp(db, row.id, remoteJid, senderJid, 5); } catch { /* abaikan */ }
        // nama WhatsApp + nomor (kalau pengirim @lid, cari alias nomor di key/event) untuk leaderboard
        try {
            const pn = [key.participantPn, key.participantAlt, key.senderPn, event.participantPn, event.senderPn]
                .find(j => typeof j === 'string' && j.endsWith('@s.whatsapp.net'));
            D.saveUserName(db, row.id, senderJid, { name: event.pushName, phone: pn ? D.phoneFromJid(pn) : undefined });
        } catch { /* abaikan */ }
    }

    // Auto-plugin berjalan untuk pesan grup meski bukan command (antilink/antispam)
    if (isGroup) await runAutoPlugins({ event, sock, row, db, registry, send, text, senderJid, remoteJid });

    if (!cmd) return;
    const plugin = registry.find(cmd.name);
    if (!plugin) return;

    // Owner = nomor owner bot. Pengirim @lid dicocokkan lewat alias nomornya (kalau ada di event).
    const ownerDigits = String(row.owner_number || '').replace(/\D/g, '');
    const senderPn = [key.participantPn, key.participantAlt, key.senderPn, event.participantPn, event.senderPn]
        .find(j => typeof j === 'string' && j.endsWith('@s.whatsapp.net'));
    const isOwner = !!ownerDigits && [digitsOf(senderJid), digitsOf(senderPn)].includes(ownerDigits);
    if (plugin.ownerOnly && !isOwner) {
        await send(remoteJid, { type: 'text', text: '⚠️ Command ini khusus owner bot.' }, { key });
        return;
    }

    // Konfigurasi grup + status plugin utk gate
    let groupEnabled = true;
    let pluginEnabled = true;
    let pluginConfig = null;
    let groupMeta = null;
    if (isGroup) {
        const g = db.prepare('SELECT enabled FROM groups WHERE bot_id=? AND group_jid=?').get(row.id, remoteJid);
        groupEnabled = g ? !!g.enabled : true;
        const gp = db.prepare('SELECT enabled, config FROM group_plugins WHERE bot_id=? AND group_jid=? AND plugin_key=?')
            .get(row.id, remoteJid, plugin.key);
        // Tidak ada baris = BELUM diaktifkan (sama dengan yang ditampilkan dashboard web).
        pluginEnabled = plugin.alwaysOn ? true : gp ? !!gp.enabled : false;
        pluginConfig = gp?.config ? JSON.parse(gp.config) : null;
        try {
            groupMeta = await sock.group.queryGroupMetadata(remoteJid);
        } catch { /* grup mungkin baru saja ditinggalkan */ }
    }

    const userKey = `${row.id}:${senderJid}`;
    const usedToday = D.getUsage(db, row.id, senderJid);

    const result = gate({
        plan: effPlan,
        sessionConnected: row.status === 'connected',
        isGroup,
        groupEnabled,
        pluginEnabled,
        pluginTier: plugin.tier,
        usedToday,
        lastAt: lastCmdAt.get(userKey),
        now: Date.now()
    });

    // Command yang tidak diaktifkan di grup ini: diam saja (tidak bisa di-trigger, tidak ada balasan).
    if (!result.ok && result.code === 'plugin_disabled') return;

    // Command yang sedang di-maintenance (diatur admin): semua orang dapat pesan singkat.
    if (D.isMaintenance(db, plugin.key)) {
        await send(remoteJid, { type: 'text', text: '🛠️ Command ini lagi maintenance, coba lagi nanti ya.' }, { key });
        return;
    }

    if (!result.ok) {
        // pesan penolakan dikirim juga (singkat) supaya user tahu kenapa
        await send(remoteJid, { type: 'text', text: `⚠️ ${result.reason}` }, { key });
        return;
    }

    lastCmdAt.set(userKey, Date.now());
    D.incUsage(db, row.id, senderJid, 1);

    // Konteks untuk plugin. Media hanya diunduh kalau plugin memintanya (media: true).
    let media = null;
    let quoted = null;
    if (plugin.media) {
        media = await extractMedia(sock, event.message, event, { audio: !!plugin.audio });
        const quotedMsg = event.message?.extendedTextMessage?.contextInfo;
        if (quotedMsg?.quotedMessage) {
            const q = await extractMedia(sock, quotedMsg.quotedMessage, quotedMsg.quotedMessage, { audio: !!plugin.audio });
            quoted = q ? { ...q, key: {
                remoteJid: quotedMsg.remoteJid || remoteJid,
                id: quotedMsg.stanzaId,
                fromMe: false,
                participant: quotedMsg.participant || senderJid
            } } : null;
        }
    }

    const mentioned = event.message?.extendedTextMessage?.contextInfo?.mentionedJids || [];

    const isAdmin = groupMeta?.participants?.some(p => p.jid === senderJid && (p.isAdmin || p.isSuperAdmin)) ?? false;

    const ctx = {
        registry,
        sock,
        send,
        isOwner,
        event,
        key,
        remoteJid,
        isGroup,
        senderJid,
        userName: event.pushName || senderJid.split('@')[0],
        groupName: groupMeta?.subject || null,
        botName: row.name,
        botId: row.id,
        groupTier: gTier,
        // pesanan VIP/VVIP untuk GRUP ini (pembayaran manual lewat WhatsApp admin)
        createGroupOrder: tier => D.createGroupOrder(db, { botId: row.id, gid: remoteJid, name: groupMeta?.subject, tier, by: senderJid }),
        // harga efektif paket (promo aktif -> harga promo) untuk plugin seperti buyvip
        planPrice: plan => D.planPrice(db, plan),
        customCmds,
        ownerNumber: row.owner_number,
        plan: effPlan,
        cmdName: cmd.name,
        prefix: cmd.prefix,
        args: cmd.args,
        pluginConfig,
        mediaBuffer: media?.buffer,
        mediaType: media?.type,
        mediaMimetype: media?.mimetype,
        mediaError: media?.error,
        quotedMediaBuffer: quoted?.buffer,
        quotedMediaType: quoted?.type,
        quotedMediaMimetype: quoted?.mimetype,
        quotedMediaError: quoted?.error,
        // reaksi emoji ke pesan user (lewat antrean kirim; tidak ditunggu)
        react: emoji => send(remoteJid, { type: 'reaction', emoji, target: key }).catch(() => {}),
        groupParticipants: groupMeta?.participants?.map(p => p.jid) || [],
        isAdmin,
        receivedAt: Date.now(),
        mentions: [],
        // helper yang disediakan runner
        // Plugin ini diaktifkan di grup ini? (chat pribadi: selalu true). Dipakai menu untuk menyembunyikan.
        isEnabled: key => {
            if (D.isMaintenance(db, key)) return false; // lagi maintenance: sembunyikan dari menu
            if (!isGroup || registry.byKey.get(key)?.alwaysOn) return true;
            const r = db.prepare('SELECT enabled FROM group_plugins WHERE bot_id=? AND group_jid=? AND plugin_key=?')
                .get(row.id, remoteJid, key);
            return !!r?.enabled;
        },
        getWallet: () => D.getWallet(db, senderJid),
        addCoin: by => D.addCoin(db, senderJid, by),
        xpStats: () => db.prepare('SELECT xp, level FROM xp WHERE bot_id=? AND group_jid=? AND user_jid=?')
            .get(row.id, remoteJid, senderJid),
        leaderboard: () => D.leaderboard(db, row.id, remoteJid),
        setAfk: (jid, reason) => afkMap.set(jid, { reason, at: Date.now() }),
        getLastWork: () => workMap.get(`${row.id}:${senderJid}`),
        setLastWork: t => workMap.set(`${row.id}:${senderJid}`, t)
    };

    const out = await plugin.handler(ctx);
    if (!out) return;
    await sendResult({ sock, send, out, ctx, row: { ...row, plan: effPlan }, remoteJid, event, db });
};

export const sendResult = async ({ send, out, ctx, row, remoteJid, event, db }) => {
    if (out.text != null) {
        // sponsor pakai harga Pro EFektIF saat itu (promo ikut tampil, kalau ada)
        const proAmount = db ? D.planPrice(db, 'pro').amount : undefined;
        const finalText = withSponsor(out.text, row.plan, proAmount);
        await send(remoteJid, {
            type: 'text',
            text: finalText,
            ...(out.mentions?.length ? { contextInfo: { mentionedJids: out.mentions } } : {})
        }, { key: event.key });
        return;
    }
    if (out.sticker != null) {
        await send(remoteJid, {
            type: 'sticker',
            media: out.sticker,
            mimetype: 'image/webp',
            ...(out.animated ? { isAnimated: true } : {})
        }, { key: event.key });
        return;
    }
    if (out.audio != null) {
        await send(remoteJid, {
            type: 'audio',
            media: out.audio,
            mimetype: out.mimetype || 'audio/mpeg',
            ...(out.fileName ? { fileName: out.fileName } : {}),
            ...(out.ptt ? { ptt: true } : {})
        }, { key: event.key });
        return;
    }
    if (out.media != null) {
        await send(remoteJid, { type: 'image', media: out.media, mimetype: out.mimetype || 'image/png' }, { key: event.key });
    }
};

// Plugin otomatis (bukan command): antilink + antispam + afk-mention.
export const runAutoPlugins = async ({ event, sock, row, db, registry, send, text, senderJid, remoteJid }) => {
    // cek dulu plugin aktif di grup ini
    const enabled = key => {
        const gp = db.prepare('SELECT enabled FROM group_plugins WHERE bot_id=? AND group_jid=? AND plugin_key=?')
            .get(row.id, remoteJid, key);
        return gp ? !!gp.enabled : false;
    };

    if (enabled('antilink')) {
        const { checkAntilink } = await import('../plugins/antilink.js');
        const r = checkAntilink(text, { isAdmin: false, isBotAdmin: false });
        if (r?.delete) {
            try { await sock.message.revoke(event.key, { forEveryone: true }); } catch { /* bot bukan admin */ }
            await send(remoteJid, { type: 'text', text: r.warn }, { key: event.key });
        }
    }
    return null;
};
