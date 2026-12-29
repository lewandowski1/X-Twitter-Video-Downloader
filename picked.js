// The folder that the user picked for their files (Chrome only). Chrome lets a page of the extension
// ask for a folder and write in it. The folder is kept as a handle in this extension's own IndexedDB,
// and Chrome keeps the permission once the user clicked "Allow on every visit" (see folder.js).
// Firefox has no such thing: there, files go to Downloads, or to a folder in it.
//
// "next" is a folder that was just picked but whose permission doesn't last yet, "dir" the one in use.
const MODE = { mode: 'readwrite' };

function store(mode, act) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('picked-folder', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('handles');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const change = db.transaction('handles', mode);
      const request = act(change.objectStore('handles'));
      change.oncomplete = () => {
        db.close();
        resolve(request?.result);
      };
      change.onabort = change.onerror = () => {
        db.close();
        reject(change.error);
      };
    };
  });
}

export const getHandle = (key) => store('readonly', (handles) => handles.get(key));
export const putHandle = (key, handle) => store('readwrite', (handles) => handles.put(handle, key));
export const dropHandle = (key) => store('readwrite', (handles) => handles.delete(key));

export const allowed = async (handle) => (await handle.queryPermission(MODE)) === 'granted';
export const askAllowed = async (handle) => (await handle.requestPermission(MODE)) === 'granted';
export const askFolder = () => showDirectoryPicker(MODE);

// The folder in use, ready to be written in, or what's wrong with it: 'permission' when Chrome wants
// the user's OK again, 'gone' when it was moved or deleted, or is on a drive that isn't connected.
export async function openPicked() {
  const dir = await getHandle('dir').catch(() => null);
  if (!dir) return { problem: 'gone' };
  if (!(await allowed(dir))) return { problem: 'permission' };
  try {
    await dir.keys().next();
    return { dir };
  } catch {
    return { problem: 'gone' };
  }
}

const taken = new Set(); // names being written now, which aren't on disk yet

// "name.mp4", or "name (1).mp4" and so on when that's there already, as the browser's downloads do.
async function freeName(dir, name) {
  const [, stem, dot] = name.match(/^(.*?)(\.[^.]*)?$/);
  for (let n = 0; ; n++) {
    const free = n ? `${stem} (${n})${dot ?? ''}` : name;
    if (taken.has(free)) continue;
    taken.add(free);
    try {
      await dir.getFileHandle(free);
    } catch (err) {
      if (err.name === 'NotFoundError') return free;
      if (err.name !== 'TypeMismatchError') {
        taken.delete(free);
        throw err;
      }
    }
    taken.delete(free);
  }
}

// Fetches `url` into the folder. `progress` gets 0 to 1 where the size is known. The browser writes to a
// temporary file and only puts it in place at the end, so there's never half a video under its name.
export async function writeTo(dir, url, name, signal, progress) {
  const res = await fetch(url, { credentials: 'omit', signal });
  if (!res.ok) throw new Error(`The download failed (${res.status}).`);
  const total = Number(res.headers.get('content-length')) || 0;
  const free = await freeName(dir, name);
  let out = null;
  try {
    out = await (await dir.getFileHandle(free, { create: true })).createWritable();
    let done = 0;
    for (const reader = res.body.getReader(); ; ) {
      const { done: end, value } = await reader.read();
      if (end) break;
      await out.write(value);
      done += value.length;
      if (total) progress?.(Math.min(done / total, 1));
    }
    signal.throwIfAborted();
    await out.close();
  } catch (err) {
    await out?.abort().catch(() => {});
    await dir.removeEntry(free).catch(() => {});
    if (err?.name === 'QuotaExceededError') throw new Error("There isn't enough room in the folder for this file.");
    throw err;
  } finally {
    taken.delete(free);
  }
}
