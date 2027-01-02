/* Shelfie – connection to the shared database (Google Firebase).
   Every phone signs in on its own (no password). What it may read or change is decided by
   the security rules in firestore.rules, using the account the phone joined.
   Writes are saved on the phone first and sent when there is a connection. */
'use strict';

const Cloud = window.OMNI_TEST_BACKEND || (() => {
  let F = null, auth = null, db = null, user = null;
  const ref = path => F.doc(db, path);
  // {__inc: n} in data means "add n to the number stored on the server"; {__bytes: Uint8Array} is a photo
  const conv = data => {
    const out = {};
    Object.keys(data || {}).forEach(k => {
      const v = data[k];
      const obj = v && typeof v === 'object' && !Array.isArray(v);
      out[k] = obj && '__inc' in v ? F.increment(v.__inc) : obj && '__bytes' in v ? F.Bytes.fromUint8Array(v.__bytes) : v;
    });
    return out;
  };
  const constraints = (filters, order, lim) => {
    const c = [];
    (filters || []).forEach(([field, op, value]) => c.push(F.where(field, op, value)));
    (order || []).forEach(([field, dir]) => c.push(F.orderBy(field, dir || 'asc')));
    if (lim) c.push(F.limit(lim));
    return c;
  };
  const docs = snap => snap.docs.map(d => ({ id: d.id, data: d.data(), pending: d.metadata.hasPendingWrites }));

  return {
    kind: 'firebase',
    async init(config) {
      F = await import('./firebase.js');
      const app = F.initializeApp(config);
      auth = F.initializeAuth(app, { persistence: [F.indexedDBLocalPersistence, F.browserLocalPersistence] });
      try {
        db = F.initializeFirestore(app, { ignoreUndefinedProperties: true, localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) });
      } catch (e) {
        db = F.initializeFirestore(app, { ignoreUndefinedProperties: true });
      }
    },
    signIn() {
      return new Promise((res, rej) => {
        const off = F.onAuthStateChanged(auth, u => {
          off();
          if (u) { user = u; res(u.uid); return; }
          F.signInAnonymously(auth).then(c => { user = c.user; res(c.user.uid); }, rej);
        }, rej);
      });
    },
    uid: () => (user ? user.uid : null),
    bytes: u8 => ({ __bytes: u8 }),
    toBytes: v => (v && typeof v.toUint8Array === 'function' ? v.toUint8Array() : null),
    async get(path) {
      const s = await F.getDoc(ref(path));
      return s.exists() ? s.data() : null;
    },
    async getFromServer(path) {
      const s = await F.getDocFromServer(ref(path));
      return s.exists() ? s.data() : null;
    },
    async query(coll, filters, order, lim) {
      return docs(await F.getDocs(F.query(F.collection(db, coll), ...constraints(filters, order, lim))));
    },
    // like query, but never answers from the phone's own copy
    async queryLive(coll, filters) {
      const s = await F.getDocs(F.query(F.collection(db, coll), ...constraints(filters)));
      if (s.metadata.fromCache) throw Object.assign(new Error('offline'), { code: 'unavailable' });
      return docs(s);
    },
    listenDoc(path, cb, err) {
      return F.onSnapshot(ref(path), s => cb(s.exists() ? s.data() : null, { fromCache: s.metadata.fromCache }), err);
    },
    listenQuery(coll, filters, cb, err) {
      return F.onSnapshot(F.query(F.collection(db, coll), ...constraints(filters)), s => cb(docs(s), { fromCache: s.metadata.fromCache }), err);
    },
    // ops: [{op: 'set' | 'update' | 'delete', path, data}]; at most 450 per call
    batch(ops) {
      const b = F.writeBatch(db);
      ops.forEach(o => {
        if (o.op === 'set') b.set(ref(o.path), conv(o.data));
        else if (o.op === 'update') b.update(ref(o.path), conv(o.data));
        else b.delete(ref(o.path));
      });
      return b.commit();
    },
    async reset() {
      try { await F.terminate(db); await F.clearIndexedDbPersistence(db); } catch (e) { /* ignore */ }
    }
  };
})();
