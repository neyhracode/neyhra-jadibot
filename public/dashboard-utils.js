// Lapisan util UI bersama (T-05 — isolasi render per item + guard bentuk data).
// Dipakai dashboard.html dan admin.html lewat <script src>. Skrip klasik:
// memasang window.DashUtils. Test: web/test/dashboard-utils.test.js mengeval
// file ini dalam konteks terpisah.
//
// Latar belakang (laporan audit T-05 + bug produksi "b.prefixes.map is not a
// function"): satu item data jelek tidak boleh menjatuhkan SELURUH daftar —
// server sudah menormalkan (lib/serializers.js), lapisan UI tetap defensif.
(function (global) {
  'use strict';

  // Prefixes -> array of string pendek. Menerima string JSON, array, string
  // biasa, null/undefined. String punya .length yang truthy — itulah jebakan
  // aslinya; lewat sini selalu keluar array.
  function normPrefixes(v) {
    var out = [];
    if (Array.isArray(v)) out = v;
    else if (typeof v === 'string' && v.trim()) {
      var s = v.trim();
      if (s.charAt(0) === '[') {
        try {
          var parsed = JSON.parse(s);
          out = Array.isArray(parsed) ? parsed : [];
        } catch (e) { out = []; }
      } else {
        out = s.split('');
      }
    } else { out = []; }
    var clean = [];
    for (var i = 0; i < out.length && clean.length < 5; i++) {
      var p = String(out[i] == null ? '' : out[i]).trim();
      if (p && p.length <= 5 && clean.indexOf(p) < 0) clean.push(p);
    }
    return clean;
  }

  // Array of string apa adanya; null/undefined/string rusak -> [].
  function normArray(v) {
    if (Array.isArray(v)) return v.filter(function (x) { return x != null; });
    return [];
  }

  // Isolasi render per item (T-05): satu item melempar exception -> item itu
  // diganti kartu error, item lain tetap dirender. fallback(item, err) harus
  // mengembalikan string HTML aman.
  function safeMap(list, renderFn, fallback) {
    var out = [];
    var items = Array.isArray(list) ? list : [];
    for (var i = 0; i < items.length; i++) {
      try {
        var html = renderFn(items[i]);
        out.push(html == null ? '' : String(html));
      } catch (err) {
        try {
          out.push(fallback ? String(fallback(items[i], err)) : '');
        } catch (e2) { out.push(''); }
      }
    }
    return out;
  }

  global.DashUtils = { normPrefixes: normPrefixes, normArray: normArray, safeMap: safeMap };
})(typeof window !== 'undefined' ? window : globalThis);
