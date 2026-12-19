// Fake MongoDB driver in-memory (antarmuka subset yang dipakai web/lib/store.js):
// collection().insertOne/findOne/findOneAndDelete/updateOne/replaceOne/deleteOne/createIndex.
// Data disimpan di Map GLOBAL yang diberikan pemanggil supaya dua "instance"
// (objek client berbeda) melihat bucket yang sama — persis efek Atlas lintas
// instance Vercel.
// createIndex dengan {unique, partialFilterExpression} DITEGAKKAN pada insertOne
// (S-02: satu order pending per user+bot+paket) sehingga race checkout bisa dites.
export function createFakeMongo(globalStore) {
    const idxMap = () => {
        if (!globalStore.has('__idx')) globalStore.set('__idx', new Map());
        return globalStore.get('__idx');
    };
    const makeColl = name => {
        // Map collection per nama, dibuat kalau belum ada. get() dipanggil ulang
        // tiap operasi supaya konsisten walau dipakai lintas "instance".
        const get = () => {
            if (!globalStore.has(name)) globalStore.set(name, new Map());
            return globalStore.get(name);
        };

        const matches = (doc, q) => Object.entries(q).every(([k, v]) => {
            if (k === '$or') return Array.isArray(v) && v.some(sub => matches(doc, sub));
            if (k === '$and') return Array.isArray(v) && v.every(sub => matches(doc, sub));
            if (v && typeof v === 'object' && '$in' in v) return v.$in.includes(doc[k]);
            if (v && typeof v === 'object' && '$gt' in v) return doc[k] > v.$gt;
            if (v && typeof v === 'object' && '$ne' in v) return doc[k] !== v.$ne;
            if (v && typeof v === 'object' && '$regex' in v) {
                return new RegExp(v.$regex, v.$options || '').test(String(doc[k] ?? ''));
            }
            return doc[k] === v;
        });

        const keyOf = doc => doc.id ?? doc.state ?? doc.key;

        return {
            async createIndex(keys, opts = {}) {
                // index partial-unik dicatat dan DITEGAKKAN di insertOne (S-02).
                // Index unik biasa (id/code/email) tidak ditegakkan di sini — perilaku
                // lama dipertahankan supaya test lama tidak berubah makna.
                if (opts.unique && opts.partialFilterExpression) {
                    idxMap().set(`${name}|${JSON.stringify(keys)}`, {
                        coll: name,
                        keys: Object.keys(keys),
                        partial: opts.partialFilterExpression
                    });
                }
            },
            find(q = {}) {
                let rows = [...get().values()].filter(d => matches(d, q)).map(d => ({ ...d }));
                const cur = {
                    sort(spec) {
                        const [[k, dir]] = Object.entries(spec);
                        rows.sort((a, b) => (a[k] > b[k] ? 1 : a[k] < b[k] ? -1 : 0) * dir);
                        return cur;
                    },
                    limit(n) { rows = rows.slice(0, n); return cur; },
                    async toArray() { return rows; }
                };
                return cur;
            },
            async countDocuments(q = {}) {
                return [...get().values()].filter(d => matches(d, q)).length;
            },
            async insertOne(doc) {
                const map = get();
                const k = keyOf(doc);
                if (map.has(k)) throw Object.assign(new Error('E11000 duplicate'), { code: 11000 });
                // S-02: tegakkan index partial-unik (mis. order pending user+bot+paket)
                const inPartial = (d, partial) => Object.entries(partial).every(([pk, pv]) => d[pk] === pv);
                for (const idx of idxMap().values()) {
                    if (idx.coll !== name) continue;
                    if (!inPartial(doc, idx.partial)) continue;
                    for (const d of map.values()) {
                        if (!inPartial(d, idx.partial)) continue;
                        if (idx.keys.every(kk => d[kk] === doc[kk])) {
                            throw Object.assign(new Error('E11000 duplicate (partial unique index)'), { code: 11000 });
                        }
                    }
                }
                map.set(k, { ...doc });
                return { acknowledged: true };
            },
            async findOne(q) {
                for (const d of get().values()) if (matches(d, q)) return { ...d };
                return null;
            },
            async findOneAndDelete(q) {
                const map = get();
                for (const [k, d] of map) if (matches(d, q)) { map.delete(k); return { ...d }; }
                return null;
            },
            async findOneAndUpdate(q, upd, opts = {}) {
                const map = get();
                for (const d of map.values()) {
                    if (matches(d, q)) {
                        Object.assign(d, upd.$set || {});
                        for (const [k, v] of Object.entries(upd.$inc || {})) d[k] = (d[k] || 0) + v;
                        return { ...d };
                    }
                }
                if (opts.upsert) {
                    const seed = {};
                    for (const [k, v] of Object.entries(q)) if (typeof v !== 'object') seed[k] = v;
                    Object.assign(seed, upd.$setOnInsert || {}, upd.$set || {});
                    const k = keyOf(seed);
                    for (const [kk, v] of Object.entries(upd.$inc || {})) seed[kk] = (seed[kk] || 0) + v;
                    map.set(k, seed);
                    return { ...seed };
                }
                return null;
            },
            async updateOne(q, upd, opts = {}) {
                const map = get();
                let doc = null;
                for (const d of map.values()) if (matches(d, q)) { doc = d; break; }
                if (!doc) {
                    if (!opts.upsert) return { modifiedCount: 0 };
                    const seed = {};
                    for (const [k, v] of Object.entries(q)) if (typeof v !== 'object') seed[k] = v;
                    Object.assign(seed, upd.$setOnInsert || {}, upd.$set || {});
                    const k = keyOf(seed);
                    map.set(k, seed);
                    return { modifiedCount: 0, upsertedId: k };
                }
                Object.assign(doc, upd.$set || {});
                for (const [k, v] of Object.entries(upd.$inc || {})) doc[k] = (doc[k] || 0) + v;
                return { modifiedCount: 1 };
            },
            async replaceOne(q, doc2, opts = {}) {
                const map = get();
                let found = false;
                for (const [, d] of map) if (matches(d, q)) { found = true; break; }
                if (!found && !opts.upsert) return { modifiedCount: 0 };
                map.set(keyOf(doc2), { ...doc2 });
                return { modifiedCount: 1 };
            },
            async deleteOne(q) {
                const map = get();
                for (const [k, d] of map) if (matches(d, q)) { map.delete(k); return { deletedCount: 1 }; }
                return { deletedCount: 0 };
            }
        };
    };

    const db = {
        collection: makeColl
    };

    return {
        db: () => db,
        connect: async () => {},
        close: async () => {}
    };
}
