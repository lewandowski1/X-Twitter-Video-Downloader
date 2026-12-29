// Saves the files where the settings say: in the Downloads folder (the default), in a folder that the
// user picked (Chrome, see picked.js) or named in Downloads, or wherever the browser's Save As is told
// each time. MP4s are downloaded
// straight from X's video server. MP3s and GIFs are made on this computer by convert.js, which needs a
// page: in Chrome an offscreen document (offscreen.html), in Firefox this script's own background page.
import { convert } from './convert.js';
import { allowed, dropHandle, getHandle, openPicked, putHandle, writeTo } from './picked.js';
import './settings.js';

const ext = globalThis.browser ?? globalThis.chrome;
const SETTINGS = globalThis.PMS_SETTINGS;

// Where this download goes: a folder of the user's in Downloads goes in front of the file's name, and
// `picked` is the folder they picked, if any.
async function destination() {
  const stored = await ext.storage.sync.get(SETTINGS.KEY).catch(() => ({}));
  const { save, folder } = SETTINGS.normalize(stored[SETTINGS.KEY]);
  if (save === 'ask') return { ask: true, prefix: '', picked: null };
  const { picked = null } = await ext.storage.local.get('picked').catch(() => ({}));
  return { ask: false, prefix: save === 'folder' && !picked ? `${folder}/` : '', picked };
}

// ---------- checking what the page asks for ----------

function readJob(job) {
  const url = new URL(job.url);
  if (url.protocol !== 'https:' || url.hostname !== 'video.twimg.com' || !url.pathname.endsWith('.mp4')) {
    throw new Error("That isn't a video on X.");
  }
  if (!['mp4', 'mp3', 'gif'].includes(job.kind)) throw new Error('Unknown format.');
  if (!/^[A-Za-z0-9_-]{1,120}\.(mp4|mp3|gif)$/.test(job.name) || !job.name.endsWith(`.${job.kind}`)) {
    throw new Error('Unknown file name.');
  }
  return { kind: job.kind, url: url.href, name: job.name, seconds: Number(job.seconds) || 0, smooth: Boolean(job.smooth) };
}

// ---------- downloading a file ----------

// Resolves when the file is on disk. `progress` gets 0 to 1 where the size is known. With `saveAs`, the
// browser asks where to save it first.
function download(url, filename, signal, progress, saveAs = false) {
  return new Promise((resolve, reject) => {
    let id = null;
    let timer = null;
    let seen = false;
    const end = (fn, value) => {
      clearInterval(timer);
      ext.downloads.onChanged.removeListener(changed);
      signal.removeEventListener('abort', abort);
      fn(value);
    };
    const changed = (delta) => {
      if (delta.id !== id || !delta.state) return;
      if (delta.state.current === 'complete') end(resolve);
      else if (delta.state.current === 'interrupted') {
        // Cancelled from the browser's own list, or in a Save As dialog, isn't a fault.
        if (/USER_(CANCELED|SHUTDOWN)/.test(delta.error?.current ?? '')) end(reject, cancelled());
        else end(reject, new Error(`The download failed${delta.error?.current ? ` (${delta.error.current})` : ''}.`));
      }
    };
    const abort = () => {
      if (id !== null) ext.downloads.cancel(id).catch(() => {});
      end(reject, cancelled());
    };
    if (signal.aborted) return reject(cancelled());
    signal.addEventListener('abort', abort);
    ext.downloads.onChanged.addListener(changed);
    ext.downloads.download({ url, filename, conflictAction: 'uniquify', ...(saveAs && { saveAs: true }) }).then(
      (started) => {
        id = started;
        if (signal.aborted) return ext.downloads.cancel(id).catch(() => {});
        const look = async () => {
          const [item] = await ext.downloads.search({ id });
          if (!item) {
            if (seen) end(reject, cancelled()); // cleared from the browser's list, or Save As closed
            return;
          }
          seen = true;
          if (item.state === 'complete') end(resolve); // before the listener knew its id
          else if (item.totalBytes > 0) progress?.(item.bytesReceived / item.totalBytes);
        };
        timer = setInterval(look, 300);
        look();
      },
      (err) => end(reject, /cancel/i.test(err?.message ?? '') ? cancelled() : new Error(`The download failed (${err?.message ?? err}).`)),
    );
  });
}

const cancelled = () => Object.assign(new Error('Cancelled'), { name: 'AbortError' });

// ---------- converting ----------

const jobs = new Map(); // job id -> { progress, resolve, reject }, for the offscreen document
let nextJob = 1;
let opening = null;
let closing = null;

async function openOffscreen() {
  await closing;
  const open = await ext.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (open.length) return;
  opening ??= ext.offscreen
    .createDocument({ url: 'offscreen.html', reasons: ['BLOBS', 'WORKERS'], justification: 'Makes MP3s and GIFs from videos.' })
    .finally(() => (opening = null));
  await opening;
}

async function closeIfIdle() {
  if (jobs.size) return;
  closing ??= ext.offscreen.closeDocument().catch(() => {}).finally(() => (closing = null));
  await closing;
}

async function convertOffscreen(job, signal, progress) {
  const id = `${Date.now()}-${nextJob++}`;
  // Listed before anything is awaited, so another job that ends meanwhile keeps the document open.
  const result = new Promise((resolve, reject) => jobs.set(id, { progress, resolve, reject }));
  const abort = () => {
    ext.runtime.sendMessage({ target: 'offscreen', type: 'cancel', id }).catch(() => {});
    jobs.get(id)?.reject(cancelled());
  };
  signal.addEventListener('abort', abort);
  result.catch(() => {});
  try {
    if (signal.aborted) throw cancelled();
    await openOffscreen();
    if (signal.aborted) throw cancelled();
    await ext.runtime.sendMessage({ target: 'offscreen', type: 'start', id, job });
    return { url: await result, release: () => ext.runtime.sendMessage({ target: 'offscreen', type: 'release', id }).catch(() => {}), id };
  } catch (err) {
    jobs.delete(id);
    await closeIfIdle();
    throw err;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function convertHere(job, signal, progress) {
  const url = URL.createObjectURL(await convert(job, progress, signal));
  return { url, release: () => URL.revokeObjectURL(url) };
}

// The file isn't lost when the picked folder can't be used: it goes to Downloads, and the page says so.
const INSTEAD = {
  permission: (name) => `Saved to Downloads. Chrome needs your OK again to save to “${name}”: click the extension's icon.`,
  gone: (name) => `Saved to Downloads, because the folder “${name}” wasn't found. Click the extension's icon to choose another.`,
};

// Puts one file where it goes. Resolves with something to tell the user, if there is.
async function put(url, name, signal, progress) {
  const { ask, prefix, picked } = await destination();
  if (!picked) return void (await download(url, prefix + name, signal, progress, ask));
  const { dir, problem } = await openPicked();
  if (problem) {
    await download(url, name, signal, progress);
    return INSTEAD[problem](picked.name);
  }
  // Chrome stops a service worker that looks idle, which a slow download can.
  const awake = setInterval(() => ext.runtime.getPlatformInfo(), 20000);
  try {
    return void (await writeTo(dir, url, name, signal, progress));
  } finally {
    clearInterval(awake);
  }
}

async function save(job, signal, progress) {
  if (job.kind === 'mp4') return put(job.url, job.name, signal, progress);
  const made = await (ext.offscreen ? convertOffscreen : convertHere)(job, signal, progress);
  try {
    return await put(made.url, job.name, signal, null);
  } finally {
    await made.release();
    if (made.id) {
      jobs.delete(made.id);
      await closeIfIdle();
    }
  }
}

// ---------- picking a folder ----------

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Opens a tab next to the one the user came from, so closing it brings them back there.
const openTab = (url, from) =>
  ext.tabs.create({ url, ...(from && { openerTabId: from }) }).catch(() => ext.tabs.create({ url }));

const folderPage = (from, params = {}) => ext.runtime.getURL(`folder.html?${new URLSearchParams({ ...(from && { from }), ...params })}`);

// "Change" in the panel; `again` asks for the permission of the folder in use once more.
async function chooseFolder(from, again) {
  const dir = again ? await getHandle('dir').catch(() => null) : null;
  if (dir) await putHandle('next', dir);
  await openTab(folderPage(from, dir ? { step: 2 } : {}), from);
}

// The user gave a folder in folder.html. Chrome takes a permission back as soon as the extension's last
// page closes, unless the user allowed it on every visit. So close the page, see what's left of the
// permission, and only then use the folder, or ask for the lasting permission.
async function folderGiven(tab, from, asked) {
  const spare = await openTab('about:blank', from);
  await ext.tabs.remove(tab).catch(() => {});
  await wait(600);
  const next = await getHandle('next');
  if (!(await allowed(next))) {
    await ext.tabs.update(spare.id, { url: folderPage(from, { step: 2, ...(asked && { again: 1 }) }) });
    return;
  }
  await putHandle('dir', next);
  await dropHandle('next');
  await ext.storage.local.set({ picked: { name: next.name } });
  const stored = await ext.storage.sync.get(SETTINGS.KEY).catch(() => ({}));
  const settings = SETTINGS.normalize(stored[SETTINGS.KEY]);
  if (settings.save === 'ask') await ext.storage.sync.set({ [SETTINGS.KEY]: { ...settings, save: 'downloads' } });
  if (from) await ext.tabs.update(from, { active: true }).catch(() => {});
  await ext.tabs.remove(spare.id).catch(() => {});
  // The panel again, to show the folder. The browser needs its window in front for that.
  for (let tries = 0; tries < 5; tries++) {
    await wait(200);
    if (await ext.action.openPopup().then(() => true, () => false)) return;
  }
}

ext.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.picked && !changes.picked.newValue) dropHandle('dir').catch(() => {});
});

// ---------- messages ----------

ext.runtime.onConnect.addListener((port) => {
  if (port.name !== 'save') return;
  const control = new AbortController();
  const tell = (msg) => {
    try {
      port.postMessage(msg);
    } catch {
      // the tab is gone
    }
  };
  port.onDisconnect.addListener(() => control.abort());
  port.onMessage.addListener((msg) => {
    if (msg.type === 'cancel') return control.abort();
    if (msg.type !== 'start') return;
    Promise.resolve()
      .then(() => save(readJob(msg.job), control.signal, (part) => tell({ type: 'progress', part })))
      .then(
        (note) => tell({ type: 'done', ...(note && { note }) }),
        (err) => tell(err?.name === 'AbortError' ? { type: 'cancelled' } : { type: 'error', message: err?.message || 'Something went wrong.' }),
      );
  });
});

ext.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.target === 'background') {
    const job = jobs.get(msg.id);
    if (msg.type === 'progress') job?.progress(msg.part);
    else if (msg.type === 'made') job?.resolve(msg.url);
    else if (msg.type === 'failed') job?.reject(Object.assign(new Error(msg.message), { name: msg.name }));
    return undefined;
  }
  if (msg?.type === 'sizes' && Array.isArray(msg.urls)) {
    Promise.all(msg.urls.slice(0, 24).map(sizeOf)).then(reply);
    return true;
  }
  if (msg?.type === 'choose-folder') {
    chooseFolder(Number(msg.from) || null, Boolean(msg.again)).then(() => reply({ ok: true }), (err) => reply({ error: err?.message ?? String(err) }));
    return true;
  }
  if (msg?.type === 'folder-given' && sender.tab && sender.url?.startsWith(ext.runtime.getURL('folder.html'))) {
    reply({ ok: true });
    folderGiven(sender.tab.id, Number(msg.from) || null, Boolean(msg.asked));
    return undefined;
  }
  if (msg?.type === 'folder-state') {
    openPicked().then(({ problem = null }) => reply({ problem }), () => reply({ problem: 'gone' }));
    return true;
  }
  if (msg?.type === 'lookup' && /^\d{1,25}$/.test(msg.id)) {
    lookup(msg.id).then((posts) => reply({ posts }), () => reply({ posts: [] }));
    return true;
  }
  return undefined;
});

// The size of each MP4, from X's video server, for the menu. Only X's own video addresses.
async function sizeOf(address) {
  try {
    const url = new URL(address);
    if (url.protocol !== 'https:' || url.hostname !== 'video.twimg.com' || !url.pathname.endsWith('.mp4')) return null;
    const res = await fetch(url, { method: 'HEAD', credentials: 'omit' });
    const bytes = Number(res.headers.get('content-length'));
    return res.ok && bytes > 0 ? bytes : null;
  } catch {
    return null;
  }
}

// X's embed service, for a post that was on the page before the extension was. Public posts only.
async function lookup(id) {
  const token = ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
  const res = await fetch(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&lang=en&token=${token}`, { credentials: 'omit' });
  if (!res.ok) return [];
  const tweet = await res.json();
  const videos = (t) =>
    (t?.mediaDetails ?? [])
      .map((m, i) => ({ ...m, at: i + 1 }))
      .filter((m) => m.video_info?.variants)
      .map((m) => ({ type: m.type, at: m.at, poster: m.media_url_https, original_info: m.original_info, video_info: m.video_info }));
  const quoted = tweet.quoted_tweet;
  return [
    [id, { videos: videos(tweet), quoted: quoted?.id_str ?? null }],
    ...(quoted?.id_str ? [[quoted.id_str, { videos: videos(quoted), quoted: null }]] : []),
  ];
}
