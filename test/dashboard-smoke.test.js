// Smoke render dashboard dengan data jelek (jsdom) — permintaan laporan 4.6:
// "sepuluh kartu dengan data jelek harus menghasilkan sepuluh kartu, bukan satu
// error". Halaman asli public/dashboard.html dipuat sebagai DOM; skrip hasil
// pecahan S-11 (dashboard-utils.js, dashboard.js) dievaluasi manual berurutan
// (jsdom 31 tidak lagi memuat subresource lintas file); mode ?demo=1 supaya
// tidak butuh backend. Skrip dekoratif (robot-mascot, ui-motion) dilewati.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jsdomPkg from 'jsdom';
const { JSDOM, VirtualConsole } = jsdomPkg;

const PUB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const read = f => fs.readFileSync(path.join(PUB, f), 'utf8');

let dom;
before(async () => {
    const html = read('dashboard.html');
    const vc = new VirtualConsole();
    const jsdomErrors = [];
    vc.on('jsdomError', e => jsdomErrors.push(String(e?.message || e)));
    dom = new JSDOM(html, {
        url: 'http://127.0.0.1/dashboard.html?demo=1', // ?demo=1 -> tanpa backend
        runScripts: 'outside-only',
        virtualConsole: vc
    });
    const w = dom.window;
    // pasang stub yang dibutuhkan skrip sebelum eval
    w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
    // jsdom tanpa fetch: tolak dengan TypeError supaya jalur DEMO aktif
    // (dashboard.js mendeteksi kegagalan jaringan sebagai no-backend).
    w.fetch = () => Promise.reject(new TypeError('no backend (smoke test)'));
    // stub API browser lain yang dipakai skrip di level atas (jsdom tidak punya)
    w.ResizeObserver = w.ResizeObserver || class {
        observe() {} unobserve() {} disconnect() {}
    };
    w.IntersectionObserver = w.IntersectionObserver || class {
        observe() {} unobserve() {} disconnect() {}
    };
    // 1) util bersama (T-05) — dipasang sebagai window.DashUtils
    w.eval(read('dashboard-utils.js'));
    // 2) aplikasi utama (IIFE berisi renderBots/botCard + hook uji)
    w.eval(read('dashboard.js'));
    // tunggu init async (later() = 300 ms)
    await new Promise(r => setTimeout(r, 900));
    dom.__jsdomErrors = jsdomErrors;
});
after(() => { dom.window.close(); });

test('S-11: dashboard termuat dari pecahan statis tanpa error skrip', () => {
    const doc = dom.window.document;
    assert.ok(doc.querySelector('link[href="/dashboard.css?v=7"]'), 'CSS eksternal tertaut');
    assert.ok(doc.querySelector('script[src="/dashboard.js?v=7"]'), 'JS eksternal tertaut');
    assert.ok(doc.body.textContent.length > 500, 'halaman ter-render');
    assert.ok(dom.window.DashUtils, 'DashUtils terpasang');
});

test('T-05: 10 kartu data jelek -> 10 kartu ter-render (bukan satu error)', async () => {
    const w = dom.window;
    assert.ok(w.__dashTest, 'hook uji tersedia');
    // konsupsi 10 data jelek: string JSON rusak, null, number, getter melempar,
    // tanpa field, owner CSV, status asing, dsb.
    const bad = [
        { id: 'b1', name: 'A', prefixes: '["." (rusak', owner: '6281,6282', status: 'connected' },
        { id: 'b2', name: 'B', prefixes: null, owner: null, status: 'connected' },
        { id: 'b3', name: 'C', prefixes: 42, owner: 42, status: 'weird-status' },
        { id: 'b4', name: 'D' },
        { id: 'b5', name: 'E', prefixes: '["#"]', owner: '628999999999', plan: 'mantap', expires_at: 'juga-bukan', created_at: 'x', panel_missing: true, is_mine: true },
        { id: 'b6', name: 'F', prefixes: '.,!', owners: 'bukan-array', status: 'pending' },
        { id: 'b7', name: 'G', prefixes: '["."]', owner: '628123456789', status: 'disconnected', logged_out_at: 'salah-tanggal', delete_at: 'x' },
        { id: 'b8', name: 'H', prefixes: '["."]', is_mine: false, owner_info: null },
        { id: 'b9', mode: 'store', number: '628111222333', prefixes: '["."]' },
        { id: 'bx', get name() { throw new Error('boom-data-rusak'); }, prefixes: '["."]' }
    ];
    w.__dashTest.setBots(bad);
    w.__dashTest.renderBots();
    const cards = w.document.querySelectorAll('#bots .bot');
    assert.equal(cards.length, 10, `harus 10 kartu, dapat ${cards.length}`);
    // kartu yang melempar (getter boom) jadi kartu error individual
    const errCards = [...cards].filter(c => /gagal dirender/i.test(c.textContent));
    assert.equal(errCards.length, 1, `tepat 1 kartu error (dapat ${errCards.length})`);
    assert.ok(errCards[0].getAttribute('data-id'), 'kartu error tetap membawa data-id');
    // kartu lain dirender normal: prefix kosong/kasus rusak tidak menjatuhkan
    assert.ok(/Tanpa prefix|Prefix/.test(w.document.querySelector('#bots').textContent), 'baris prefix dirender aman');
    const b5 = [...cards].find(c => c.getAttribute('data-id') === 'b5');
    assert.ok(b5, 'kartu panel_missing ter-render');
    assert.ok(/Hilang di panel/.test(b5.textContent), 'badge panel_missing tampil');
});

test('T-05: prefix string (bug produksi) tidak lagi menjatuhkan render', async () => {
    const w = dom.window;
    // persis bentuk yang dulu melempar "b.prefixes.map is not a function"
    w.__dashTest.setBots([{ id: 'p1', name: 'P', prefixes: '["."]', owner: '628123456789', status: 'connected' }]);
    w.__dashTest.renderBots();
    const cards = w.document.querySelectorAll('#bots .bot');
    assert.equal(cards.length, 1);
    assert.ok(/Prefix/.test(cards[0].textContent), 'baris prefix dirender tanpa exception');
});
