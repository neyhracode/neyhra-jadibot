// Fungsi murni pembayaran manual & hash password admin (kode asli web/lib/*).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { safeEqual, makeOrderCode, buildOrderMessage, buildWaLink, rupiah } from '../lib/payment.js';
import { hashPassword, verifyPassword, adminConfig, checkAdminLogin, credentialFingerprint } from '../lib/admin-auth.js';

test('safeEqual: sama, beda, panjang beda, bukan string', () => {
    assert.equal(safeEqual('abc', 'abc'), true);
    assert.equal(safeEqual('abc', 'abd'), false);
    assert.equal(safeEqual('abc', 'abcd'), false);
    assert.equal(safeEqual(undefined, 'abc'), false);
    assert.equal(safeEqual('abc', null), false);
});

test('kode order: format NB-XXXXXX tanpa karakter ambigu, acak', () => {
    const codes = new Set(Array.from({ length: 200 }, makeOrderCode));
    assert.ok(codes.size > 195);
    for (const c of codes) assert.match(c, /^NB-[A-HJKMNP-Z2-9]{6}$/);
});

test('rupiah: format id-ID', () => {
    assert.equal(rupiah(10000), 'Rp10.000');
});

test('pesan WA: berisi semua field format', () => {
    const msg = buildOrderMessage({ code: 'NB-ABC234', plan: 'pro', amount: 10000, botName: 'Bot A', botNumber: '62811', email: 'a@b.c' });
    assert.equal(msg, [
        'Halo Admin NeyhraBot, saya mau beli paket.',
        '',
        '*Kode Order:* NB-ABC234',
        '*Paket:* Jadibot Pro (30 hari)',
        '*Bot:* Bot A (62811)',
        '*Email Akun:* a@b.c',
        '*Nominal:* Rp10.000',
        '',
        'Saya akan kirim bukti pembayaran di chat ini.'
    ].join('\n'));
});

test('link WA: nomor dibersihkan, pesan di-encode (baris baru, *, &)', () => {
    const url = buildWaLink('+62 812-000', 'a&b\n*x*');
    assert.equal(url, 'https://wa.me/62812000?text=a%26b%0A*x*');
});

test('hash password: benar/salah, salt acak, format rusak ditolak', () => {
    const h1 = hashPassword('rahasia-panjang');
    const h2 = hashPassword('rahasia-panjang');
    assert.notEqual(h1, h2);
    assert.equal(verifyPassword('rahasia-panjang', h1), true);
    assert.equal(verifyPassword('rahasia-pendek', h1), false);
    assert.equal(verifyPassword('x', 'bukan-hash'), false);
    assert.equal(verifyPassword('x', ''), false);
});

test('adminConfig: S-09 — hash WAJIB, password polos diabaikan', () => {
    assert.equal(adminConfig({}), null);
    assert.equal(adminConfig({ ADMIN_USERNAME: 'a' }), null);
    assert.equal(adminConfig({ ADMIN_PASSWORD: 'p' }), null, 'tanpa hash -> null (503)');
    assert.equal(adminConfig({ ADMIN_USERNAME: 'a', ADMIN_PASSWORD: 'p' }), null, 'plaintext saja tetap null');
    const both = adminConfig({ ADMIN_USERNAME: 'a', ADMIN_PASSWORD_HASH: 'h', ADMIN_PASSWORD: 'p' });
    assert.equal(both.hash, 'h');
    assert.equal(both.plain, null);
});

test('checkAdminLogin: username & password harus benar keduanya', () => {
    const cfg = adminConfig({ ADMIN_USERNAME: 'boss', ADMIN_PASSWORD_HASH: hashPassword('pw-panjang-123') });
    assert.equal(checkAdminLogin(cfg, 'boss', 'pw-panjang-123'), true);
    assert.equal(checkAdminLogin(cfg, 'boss', 'salah'), false);
    assert.equal(checkAdminLogin(cfg, 'bos', 'pw-panjang-123'), false);
    assert.equal(checkAdminLogin(cfg, undefined, undefined), false);
});

test('fingerprint kredensial berubah kalau password berubah', () => {
    const a = adminConfig({ ADMIN_USERNAME: 'x', ADMIN_PASSWORD_HASH: hashPassword('satu-panjang') });
    const b = adminConfig({ ADMIN_USERNAME: 'x', ADMIN_PASSWORD_HASH: hashPassword('dua-panjang') });
    assert.notEqual(credentialFingerprint(a), credentialFingerprint(b));
});
