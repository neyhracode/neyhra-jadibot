// Test T-05: lapisan util UI (public/dashboard-utils.js) — guard bentuk data
// + isolasi render per item. File itu skrip klasik browser; dieval di sini
// dalam konteks terpisah (tanpa jsdom — smoke render penuh menyusul di Fase 2
// setelah dashboard.html dipecah jadi modul statis).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'dashboard-utils.js'), 'utf8');
const sandbox = {};
new Function('window', 'globalThis', src)(sandbox, undefined); // window diisi, globalThis "tidak ada"
const U = sandbox.DashUtils;

test('T-05 util: normPrefixes — string JSON rusak/null -> [] (bug produksi K-01)', () => {
    assert.deepEqual(U.normPrefixes('[".","!"]'), ['.', '!']);
    assert.deepEqual(U.normPrefixes('["." (rusak'), []);
    assert.deepEqual(U.normPrefixes(null), []);
    assert.deepEqual(U.normPrefixes(undefined), []);
    assert.deepEqual(U.normPrefixes('.,!'), ['.', ',', '!']);
    assert.deepEqual(U.normPrefixes(['.', '.', '#']), ['.', '#']);
    assert.deepEqual(U.normPrefixes({}), []);
    for (const v of ['["."', '.', '   ', 42]) {
        assert.ok(Array.isArray(U.normPrefixes(v)), `${JSON.stringify(v)} selalu array`);
    }
});

test('T-05 util: normArray — null/rusak -> []', () => {
    assert.deepEqual(U.normArray(['a', 'b']), ['a', 'b']);
    assert.deepEqual(U.normArray(null), []);
    assert.deepEqual(U.normArray(undefined), []);
    assert.deepEqual(U.normArray('bukan array'), []);
    assert.deepEqual(U.normArray([1, null, 'x']), [1, 'x']);
});

test('T-05 util: safeMap — satu item lempar exception, sisanya tetap dirender', () => {
    const items = [
        { id: 1 },
        { id: 2 }, // ini akan melempar
        { id: 3 }
    ];
    const out = U.safeMap(items, b => {
        if (b.id === 2) throw new Error('data rusak');
        return `<div>${b.id}</div>`;
    }, (b, err) => `<div class="err">fallback ${b.id}</div>`);
    assert.deepEqual(out, ['<div>1</div>', '<div class="err">fallback 2</div>', '<div>3</div>']);
    // fallback yang ikut melempar pun tidak menjatuhkan keseluruhan
    const out2 = U.safeMap([{ bad: true }], () => { throw new Error('x'); }, () => { throw new Error('y'); });
    assert.deepEqual(out2, ['']);
    // list bukan array
    assert.deepEqual(U.safeMap(null, x => x), []);
});
