// Dekripsi field sensitif dari bot service (link.code / link.qr).
// Skema sama dengan bot/lib/security.js: AES-256-GCM, kunci HKDF dari
// INTERNAL_KEY (info tetap). Web hanya butuh DEKRIPSI (bot yang mengenkripsi).
import crypto from 'node:crypto';

const hkdfKey = (secret, info, length = 32) =>
    Buffer.from(crypto.hkdfSync('sha256', Buffer.from(secret), Buffer.alloc(16, 0), Buffer.from(info), length));

const encKey = secret => hkdfKey(secret, 'neyhrabot-link-encryption');

const encryptField = (secret, value) => {
    if (value == null || value === '') return null;
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', encKey(secret), iv);
    const ct = Buffer.concat([c.update(Buffer.from(String(value), 'utf8')), c.final()]);
    return `v1.${iv.toString('base64url')}.${ct.toString('base64url')}.${c.getAuthTag().toString('base64url')}`;
};

export const decryptField = (secret, blob) => {
    if (blob == null || blob === '') return null;
    if (!String(blob).startsWith('v1.')) return String(blob); // kompatibel: belum terenkripsi
    const [, ivB, ctB, tagB] = String(blob).split('.');
    try {
        const d = crypto.createDecipheriv('aes-256-gcm', encKey(secret), Buffer.from(ivB, 'base64url'));
        d.setAuthTag(Buffer.from(tagB, 'base64url'));
        return Buffer.concat([d.update(Buffer.from(ctB, 'base64url')), d.final()]).toString('utf8');
    } catch {
        throw new Error('gagal mendekripsi field terenkripsi (kunci beda?)');
    }
};

// Enkripsi objek link penuh: {method, code, qr} -> field code/qr terenkripsi.
const encryptLink = (secret, link) => {
    if (!link) return null;
    return {
        ...link,
        code: encryptField(secret, link.code),
        qr: encryptField(secret, link.qr),
        enc: 'v1'
    };
};

export const decryptLink = (secret, link) => {
    if (!link) return null;
    return {
        ...link,
        code: decryptField(secret, link.code),
        qr: decryptField(secret, link.qr)
    };
};

