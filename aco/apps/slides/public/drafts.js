import { fromBase64, writeId } from "./binary.js";
const encoder = new TextEncoder(),
  decoder = new TextDecoder();
function resolved(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function openStore() {
  const op = indexedDB.open("pac-slides-drafts-v1", 1);
  op.onupgradeneeded = () =>
    op.result
      .createObjectStore("drafts", { keyPath: "id" })
      .createIndex("document", "document");
  const db = await resolved(op);
  db.onversionchange = () => db.close();
  return db;
}
async function change(db, action) {
  await new Promise((resolve, reject) => {
    const tx = db.transaction("drafts", "readwrite");
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
    action(tx.objectStore("drafts"));
  });
}
export function recoveryStore(request) {
  let context;
  function connect() {
    if (!globalThis.crypto?.subtle || !globalThis.indexedDB)
      return Promise.resolve(null);
    context ??= Promise.all([
      request("api/recovery-key").then((r) => r.json()),
      openStore(),
    ])
      .then(async ([data, db]) => {
        const raw = fromBase64(data.key);
        return {
          db,
          key: await crypto.subtle.importKey("raw", raw, "AES-GCM", false, [
            "encrypt",
            "decrypt",
          ]),
          salt: raw,
        };
      })
      .catch(() => {
        context = undefined;
        return null;
      });
    return context;
  }
  void connect();
  function journal(name) {
    const id = writeId();
    let queue = Promise.resolve(),
      stored = false;
    async function docKey(c) {
      const bytes = new Uint8Array(
        await new Blob([c.salt, encoder.encode(name)]).arrayBuffer(),
      );
      return Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
        (b) => b.toString(16).padStart(2, "0"),
      ).join("");
    }
    function chain(fn) {
      queue = queue.then(fn, fn).catch(() => {});
      return queue;
    }
    async function remove(key) {
      const c = await connect();
      if (c) await change(c.db, (store) => store.delete(key));
    }
    return {
      write(meta, contents = new Uint8Array()) {
        return chain(async () => {
          const c = await connect();
          if (!c) return;
          const document = await docKey(c);
          const header = encoder.encode(JSON.stringify(meta));
          const prefix = new DataView(new ArrayBuffer(4));
          prefix.setUint32(0, header.length);
          const payload = await new Blob([
            prefix.buffer,
            header,
            contents,
          ]).arrayBuffer();
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const encrypted = await crypto.subtle.encrypt(
            { name: "AES-GCM", iv, additionalData: encoder.encode(document) },
            c.key,
            payload,
          );
          await change(c.db, (store) =>
            store.put({ id, document, at: Date.now(), iv, encrypted }),
          );
          stored = true;
        });
      },
      clear() {
        return chain(async () => {
          if (stored) {
            await remove(id);
            stored = false;
          }
        });
      },
      remove,
      async latest() {
        const c = await connect();
        if (!c) return null;
        const document = await docKey(c);
        const records = await resolved(
          c.db
            .transaction("drafts")
            .objectStore("drafts")
            .index("document")
            .getAll(document),
        );
        for (const record of records
          .filter((r) => r.id !== id)
          .sort((a, b) => b.at - a.at)) {
          try {
            const payload = await crypto.subtle.decrypt(
              {
                name: "AES-GCM",
                iv: record.iv,
                additionalData: encoder.encode(document),
              },
              c.key,
              record.encrypted,
            );
            const length = new DataView(payload).getUint32(0),
              meta = JSON.parse(
                decoder.decode(new Uint8Array(payload, 4, length)),
              );
            return {
              id: record.id,
              at: record.at,
              meta,
              bytes: new Uint8Array(payload, 4 + length),
            };
          } catch {
            continue;
          }
        }
        return null;
      },
    };
  }
  return { journal };
}
