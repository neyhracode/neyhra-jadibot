// Test kontrak lapisan serializer terpusat (laporan audit bagian 5.1 / 5.3).
// Mengunci bentuk kanonik yang memusnahkan bug K-01: prefixes SELALU array,
// owner/owners SELALU bentuk API, plan/status/expires_at SELALU whitelist/ISO.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { toPrefixArray, toOwnersArray, serializeBot, serializeBots, PLANS } from '../lib/serializers.js';

test('toPrefixArray: array -> apa adanya (dibersihkan)', () => {
    assert.deepEqual(toPrefixArray(['.', '!']), ['.', '!']);
    assert.deepEqual(toPrefixArray(['.', '.', '!', '', null]), ['.', '!']); // duplikat & kosong dibuang
    assert.deepEqual(toPrefixArray([{ toString: () => '.' }]), ['.']);
    assert.deepEqual(toPrefixArray('[".","#"]'), ['.', '#']);          // string JSON valid
    assert.deepEqual(toPrefixArray('["."'), []);                       // string JSON RUSAK -> [] (bukan exception)
    assert.deepEqual(toPrefixArray('[",,,,,,,,,"]'), []);              // JSON valid tapi isi tidak layak
    assert.deepEqual(toPrefixArray('.'), ['.']);                       // string biasa 1 char
    assert.deepEqual(toPrefixArray('.,!'), ['.', ',', '!']);           // string biasa -> per karakter
    assert.deepEqual(toPrefixArray(null), []);
    assert.deepEqual(toPrefixArray(undefined), []);
    assert.deepEqual(toPrefixArray(''), []);
    assert.deepEqual(toPrefixArray(123), []);
    // maksimal 5 & panjang 1-5
    assert.deepEqual(toPrefixArray(['a', 'b', 'c', 'd', 'e', 'f']), ['a', 'b', 'c', 'd', 'e']);
    assert.deepEqual(toPrefixArray(['abcdef']), []);                   // >5 karakter dibuang
});

test('toPrefixArray: string punya .length yang truthy — inilah jebakan asli bug produksi', () => {
    // Bug produksi: b.prefixes.map is not a function karena prefixes string.
    // Kontrak: toPrefixArray(string) SELALU array, sehingga .map selalu ada.
    for (const v of ['["."]', '["."', '.', '["."]]', '   ', '[".,!"]']) {
        const out = toPrefixArray(v);
        assert.ok(Array.isArray(out), `${JSON.stringify(v)} harus menjadi array`);
    }
});

test('toOwnersArray: array/CSV/tunggal/null', () => {
    assert.deepEqual(toOwnersArray(['628123456789', '628987654321']), ['628123456789', '628987654321']);
    assert.deepEqual(toOwnersArray('628123456789,628987654321'), ['628123456789', '628987654321']);
    assert.deepEqual(toOwnersArray('628123456789'), ['628123456789']);
    assert.deepEqual(toOwnersArray(null), []);
    assert.deepEqual(toOwnersArray(undefined), []);
    assert.deepEqual(toOwnersArray(['123456', '']), []);                  // <8 digit dibuang
    assert.deepEqual(toOwnersArray(Array.from({ length: 15 }, (_, i) => '6281' + String(100000000 + i))), Array.from({ length: 10 }, (_, i) => '6281' + String(100000000 + i))); // maks 10
});

test('serializeBot: dokumen yatim Mongo (bentuk bebas) -> bentuk API kanonik', () => {
    const out = serializeBot({
        id: 'b1', owner_user_id: 'u1', name: 'Bot Yatim',
        mode: 'store', number: '628123456789',
        prefixes: '["."]',                    // string JSON (bentuk lama Mongo)
        owner: '628123456789,628987654321',               // CSV (bentuk lama)
        plan: 'pro', status: 'disconnected',
        panel_missing: true, is_mine: true,
        expires_at: '2026-12-01T10:00:00.000Z',
        created_at: '2026-11-01T10:00:00.000Z',
        owner_number: '628123456789,628987654321'         // field Mongo asli ikut terbawa
    });
    assert.deepEqual(out.prefixes, ['.']);                     // K-01: array, bukan string
    assert.ok(Array.isArray(out.prefixes));
    assert.deepEqual(out.owners, ['628123456789', '628987654321']);
    assert.equal(out.owner, '628123456789');
    assert.equal(out.panel_missing, true);
    assert.equal(out.is_mine, true);                            // enrichment tidak hilang
    assert.equal(out.owner_number, '628123456789,628987654321');            // passthrough tetap ada
    assert.equal(out.status, 'disconnected');
    assert.equal(typeof out.expires_at, 'string');
});

test('serializeBot: data rusak -> default aman, bukan exception', () => {
    const out = serializeBot({
        id: 'b2', owner_user_id: 'u1', name: 'Bot Rusak',
        prefixes: '["." (rusak', owner: null, plan: 'mantap', status: 'sedang-bokek',
        expires_at: 'bukan-tanggal', created_at: 'juga-bukan', panel_missing: 'yes'
    });
    assert.deepEqual(out.prefixes, []);
    assert.deepEqual(out.owners, []);
    assert.equal(out.owner, null);
    assert.equal(out.plan, 'free');            // di luar whitelist -> free
    assert.equal(out.status, 'disconnected');  // di luar whitelist -> disconnected
    assert.equal(out.expires_at, null);        // non-ISO -> null
    assert.equal(out.created_at, null);
    assert.equal(out.panel_missing, false);    // non-boolean -> false
    assert.equal(out.allow_self, false);
    assert.equal(out.paused, false);
});

test('serializeBot: bot hidup dari API (sudah array) tidak berubah bentuk', () => {
    const live = {
        id: 'b3', owner_user_id: 'u2', name: 'Bot Hidup', mode: 'classic',
        prefixes: ['.', '#'], owners: ['628555555555'], owner: '628555555555',
        plan: 'vip', status: 'connected', expires_at: new Date(Date.now() + 86400e3).toISOString(),
        allow_self: true, paused: false, number: '628555555555', shard: 1
    };
    const out = serializeBot(live);
    assert.deepEqual(out.prefixes, ['.', '#']);
    assert.deepEqual(out.owners, ['628555555555']);
    assert.equal(out.owner, '628555555555');
    assert.equal(out.plan, 'vip');
    assert.equal(out.status, 'connected');
    assert.equal(out.allow_self, true);
    assert.equal(out.paused, false);
    assert.equal(out.shard, 1);
});

test('serializeBots: item rusak dibuang, item sehat tetap masuk', () => {
    const out = serializeBots([null, { id: 'x', prefixes: '["."]' }, undefined, 'string']);
    assert.equal(out.length, 1);
    assert.deepEqual(out[0].prefixes, ['.']);
});

test('PLANS whitelist tetap sinkron dengan pricing', () => {
    for (const p of ['free', 'pro', 'vip']) assert.ok(PLANS.has(p));
    assert.equal(PLANS.size, 3);
});
