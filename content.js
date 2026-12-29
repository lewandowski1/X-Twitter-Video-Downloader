// Adds a save button to posts with video on X. It sits in the top-left corner of the post's video,
// over it, so it takes no room in X's own layout (X rearranges its action rows to fit, and a button
// there made a narrow row flip back and forth). It only shows while the pointer is on the post, or
// on the post's own page. Clicking it offers the formats;
// background.js does the saving.
(() => {
  'use strict';
  const ext = globalThis.browser ?? globalThis.chrome;
  const GIF_SECONDS = 30; // keep in step with convert.js
  const MP3_KBPS = 192; // keep in step with encode-worker.js
  const SETTINGS = globalThis.PMS_SETTINGS; // from settings.js

  // ---------- settings: where the button sits, and whether it waits for the pointer ----------

  let settings = SETTINGS.normalize(null);
  function applySettings(saved) {
    settings = SETTINGS.normalize(saved);
    const { corner, show } = settings;
    document.documentElement.dataset.pmsCorner = corner;
    document.documentElement.dataset.pmsShow = show;
  }
  applySettings(null);

  // Focus only shows the button when it came from the keyboard. A page can also focus things itself
  // (as X may when a post opens), and a browser can then show that like keyboard focus.
  addEventListener('keydown', (e) => {
    if (e.key === 'Tab') document.documentElement.dataset.pmsKeyboard = '';
  }, true);
  addEventListener('pointerdown', () => delete document.documentElement.dataset.pmsKeyboard, true);
  ext.storage.sync.get(SETTINGS.KEY).then((stored) => applySettings(stored[SETTINGS.KEY]), () => {});
  ext.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && changes[SETTINGS.KEY]) applySettings(changes[SETTINGS.KEY].newValue);
  });

  const PLAYERS = '[data-testid="videoPlayer"], [data-testid="videoComponent"], video';

  // Post id -> { videos, quoted }, from what X itself loads (see page.js).
  const posts = new Map();
  const MAX_POSTS = 2000;

  // ---------- reading the media ----------

  // A video of a post as the menu needs it: its MP4s, largest first. Only X's own video server.
  function readVideo(m) {
    const mp4s = [];
    for (const v of m?.video_info?.variants ?? []) {
      if (v?.content_type !== 'video/mp4') continue;
      let url;
      try {
        url = new URL(v.url);
      } catch {
        continue;
      }
      if (url.protocol !== 'https:' || url.hostname !== 'video.twimg.com') continue;
      const size = url.pathname.match(/\/(\d{2,5})x(\d{2,5})\//);
      mp4s.push({
        url: url.href,
        bitrate: Number(v.bitrate) || 0,
        width: Number(size?.[1] ?? m.original_info?.width) || 0,
        height: Number(size?.[2] ?? m.original_info?.height) || 0,
      });
    }
    if (!mp4s.length) return null;
    mp4s.sort((a, b) => b.width * b.height - a.width * a.height || b.bitrate - a.bitrate);
    const seen = new Set();
    const unique = mp4s.filter((v) => {
      const key = `${v.width}x${v.height}`;
      if (v.width && seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const poster = String(m.poster ?? '');
    return {
      isGif: m.type === 'animated_gif',
      at: Number(m.at) || 0, // its place among the post's photos and videos, from 1
      seconds: (Number(m.video_info.duration_millis) || 0) / 1000,
      poster: poster.startsWith('https://pbs.twimg.com/') ? poster : null,
      mp4s: unique,
    };
  }

  function remember(id, post) {
    if (!/^\d+$/.test(id)) return;
    const before = posts.get(id);
    // A later answer that mentions the post without its videos doesn't make them unknown.
    const videos = (post?.videos ?? []).map(readVideo).filter(Boolean);
    if (!videos.length && before) videos.push(...before.videos);
    const quoted = /^\d+$/.test(post?.quoted ?? '') ? post.quoted : before?.quoted ?? null;
    posts.delete(id); // so it counts as recent
    posts.set(id, { videos, quoted });
    if (posts.size > MAX_POSTS) posts.delete(posts.keys().next().value);
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== location.origin || e.data?.postMediaSaver !== 'media') return;
    if (!Array.isArray(e.data.posts)) return;
    for (const [id, post] of e.data.posts) remember(String(id), post);
    schedule();
  });

  // A message to background.js. In a copy cut off from the extension (after an update, until the
  // page is reloaded) sending throws at once; that becomes a rejected promise, never a hang.
  const ask = (message) => Promise.resolve().then(() => ext.runtime.sendMessage(message));
  const cutOff = () => !ext.runtime?.id;

  // Posts X's JSON didn't bring are read from the page itself (page.js), as soon as the pointer reaches
  // their video: X's app for signed-in people shows a post's own page without loading the post. If that
  // finds nothing, X's embed service is asked, once each (it refuses everything since December 2026).
  const lookups = new Map(); // post id -> promise
  function lookUp(id, element, now = false) {
    if (videosOf(id).length) return Promise.resolve();
    return readPage(id, element, now).then(() => {
      if (videosOf(id).length) return undefined;
      if (!lookups.has(id)) {
        const asked = ask({ type: 'lookup', id }).then((answer) => {
          for (const [pid, post] of answer?.posts ?? []) remember(String(pid), post);
        });
        asked.catch(() => lookups.delete(id)); // so a later click asks again
        lookups.set(id, asked);
      }
      return lookups.get(id).catch(() => {});
    });
  }

  // Asks page.js to read the post's video from the page, around this element. At most every 1.5 s for a
  // post, unless it's for a click.
  const reads = new Map(); // post id -> { at, promise }
  let lastRead = null; // page.js's account of the last read, for the popup's details
  let readCount = 0;
  function readPage(id, element, now) {
    if (!element?.isConnected) return Promise.resolve();
    const last = reads.get(id);
    if (last && (!now || Date.now() - last.at < 300) && Date.now() - last.at < 1500) return last.promise;
    const token = `${Date.now().toString(36)}-${++readCount}`;
    element.setAttribute('data-pms-dig', token);
    const promise = new Promise((resolve) => {
      const finish = (report) => {
        window.removeEventListener('message', heard);
        clearTimeout(timer);
        if (element.getAttribute('data-pms-dig') === token) element.removeAttribute('data-pms-dig');
        lastRead = report;
        resolve();
      };
      const heard = (e) => {
        if (e.source !== window || e.data?.postMediaSaver !== 'dug' || e.data.token !== token) return;
        const r = e.data.report ?? {};
        finish({
          fiber: Boolean(r.fiber),
          fibers: Number(r.fibers) || 0,
          foundAt: Number(r.foundAt ?? -1),
          inside: Boolean(r.inside),
          hasId: Boolean(r.hasId),
          where: String(r.where ?? '').slice(0, 10),
          paths: (Array.isArray(r.paths) ? r.paths : []).slice(0, 3).map((path) => String(path).replace(/[^\w.#]/g, '').slice(0, 200)),
          src: String(r.src ?? '').slice(0, 10),
          twimg: String(r.twimg ?? '').replace(/[^\w: ]/g, '').slice(0, 40),
          error: r.error ? String(r.error).slice(0, 120) : undefined,
          known: videosOf(id).length,
        });
      };
      const timer = setTimeout(() => finish({ answered: false }), 1500);
      window.addEventListener('message', heard);
      window.postMessage({ postMediaSaver: 'dig', token, id }, location.origin);
    });
    reads.set(id, { at: Date.now(), promise });
    return promise;
  }

  // The post's own videos, then those of the post it quotes (shown inside it).
  function videosOf(id) {
    const post = posts.get(id);
    if (!post) return [];
    return [...post.videos, ...(post.quoted && posts.get(post.quoted)?.videos || [])];
  }

  // ---------- the button ----------

  const svg = (d, cls) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    el.setAttribute('viewBox', '0 0 24 24');
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('class', cls);
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    el.append(path);
    return el;
  };
  const ICONS = {
    save: 'M12 3.5v11.2M7.4 10.3l4.6 4.6 4.6-4.6M4 15.8v2.7A2 2 0 0 0 6 20.5h12a2 2 0 0 0 2-2v-2.7',
    done: 'M4.5 12.8l5 5 10-11',
    stop: 'M8 8h8v8H8z',
    film: 'M4.5 5h15A1.5 1.5 0 0 1 21 6.5v11a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-11A1.5 1.5 0 0 1 4.5 5zM10 9l5 3-5 3z',
    note: 'M9 18V6l11-2v12M9 18a2.8 2.8 0 1 1-5.6 0A2.8 2.8 0 0 1 9 18zm11-2a2.8 2.8 0 1 1-5.6 0A2.8 2.8 0 0 1 20 16z',
    loop: 'M4 11V9.5A3.5 3.5 0 0 1 7.5 6H20m0 0-3-3m3 3-3 3M20 13v1.5a3.5 3.5 0 0 1-3.5 3.5H4m0 0 3 3m-3-3 3-3',
  };

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  // The post's own link. X used to put a <time> in it; since December 2026 it can be the date as plain
  // text ("15 Dec"). A video first posted by someone else adds a link to that post, with their picture,
  // which mustn't win. A quoted post sits in a role="link" block.
  function identify(article) {
    const page = location.pathname.match(/\/status\/(\d+)/)?.[1];
    const links = [...article.querySelectorAll('a[href*="/status/"]')]
      .filter((a) => {
        const block = a.parentElement.closest('[role="link"]'); // X marks its links so, too: look outside
        return !block || !article.contains(block);
      })
      .map((a) => ({ a, match: a.getAttribute('href')?.match(/\/([A-Za-z0-9_]{1,20})\/status\/(\d+)/) }))
      .filter((link) => link.match);
    const score = ({ a, match }) =>
      (a.querySelector('time') ? 8 : 0) +
      (match[2] === page ? 4 : 0) + // the post this page is about
      (!a.firstElementChild && a.textContent.trim() ? 2 : 0) + // its date, as text alone
      (a.querySelector('img') ? -2 : 0) +
      links.filter((other) => other.match[2] === match[2]).length; // its date and its views both link to it
    let best = null;
    for (const link of links) if (!best || score(link) > score(best)) best = link;
    return best ? { user: best.match[1] === 'i' ? 'post' : best.match[1], id: best.match[2] } : null;
  }

  function actionRow(article) {
    const rows = [...article.querySelectorAll('[role="group"]')];
    return (
      rows.filter((row) => row.querySelector('[data-testid="reply"]')).pop() ??
      // The actions have three buttons or more: reply, repost, like…
      rows.filter((row) => row.querySelectorAll('button, a[href], [role="button"]').length >= 3).pop() ??
      null
    );
  }

  // The video the button sits on: the post's own first one, or else the one of the post it quotes.
  function videoSpot(article) {
    return (
      article.querySelector('[data-testid="videoPlayer"]') ??
      article.querySelector('[data-testid="videoComponent"]') ??
      article.querySelector('video')?.parentElement ??
      null
    );
  }

  const buttons = new WeakMap(); // article -> { slot, button, id }
  const hovered = new WeakSet(); // videos that look their post up when the pointer arrives

  function update(article) {
    const post = identify(article);
    const spot = post && videoSpot(article);
    const known = buttons.get(article);
    const wanted = Boolean(spot);
    if (known && (!wanted || known.id !== post.id)) {
      if (known.busy && wanted) known.cancel?.();
      known.slot.remove();
      buttons.delete(article);
    }
    if (!wanted) return;
    let entry = buttons.get(article);
    if (!entry) {
      entry = makeButton(post);
      buttons.set(article, entry);
    }
    if (entry.slot.parentElement !== spot) {
      // The corner is the video's, so the video has to be the one the button is placed in.
      if (getComputedStyle(spot).position === 'static') spot.classList.add('pms-host');
      spot.classList.add('pms-spot'); // for showing the button while the pointer is on the video
      spot.append(entry.slot);
      if (!hovered.has(spot)) {
        hovered.add(spot);
        spot.addEventListener('pointerenter', () => {
          const id = buttons.get(article)?.id;
          if (id) lookUp(id, spot);
        });
      }
    }
    const open = location.pathname.match(/\/status\/(\d+)/)?.[1];
    entry.slot.classList.toggle('pms-main', open === post.id);
    if (open === post.id) lookUp(post.id, spot); // the post this page is about: no need to wait
  }

  function makeButton(post) {
    const slot = el('div', 'pms-slot');
    slot.dataset.pmsPost = post.id;
    const button = el('button', 'pms-button');
    button.type = 'button';
    button.append(svg(ICONS.save, 'pms-icon pms-save'), svg(ICONS.done, 'pms-icon pms-done'), svg(ICONS.stop, 'pms-icon pms-stop'), el('span', 'pms-ring'));
    slot.append(button);
    const entry = { slot, button, id: post.id, post, busy: false, cancel: null };
    label(entry, 'Download video');
    // X opens the post on any click inside it, and has its own keyboard shortcuts.
    for (const type of ['mousedown', 'pointerdown', 'mouseup', 'pointerup', 'touchstart', 'touchend', 'dblclick', 'keydown', 'keyup']) {
      slot.addEventListener(type, (e) => e.stopPropagation());
    }
    button.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (entry.busy) entry.cancel?.();
      else if (menu?.entry === entry) closeMenu();
      else openMenu(entry);
    });
    return entry;
  }

  // ---------- X's viewer ----------

  // At /user/status/123/video/1 the video fills the screen, with the replies beside it. It isn't inside
  // a post there, so the address says which post it is. X lays its own controls over it, so this button
  // floats over the page, at the corner of the video as it's drawn.
  const VIEWER = /^\/([A-Za-z0-9_]{1,20})\/status\/(\d+)\/(?:video|photo)\/(\d+)/;
  let viewer = null; // the viewer's button: an entry, with the player it's for
  let pointer = null;

  function viewerPlayer() {
    let best = null;
    let most = 0;
    for (const node of document.querySelectorAll(PLAYERS)) {
      if (node.closest('article')) continue;
      const r = node.getBoundingClientRect();
      const area = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
      // The video itself rather than the box around it, when both are there.
      if (r.width >= 200 && (area > most * 1.02 || (area >= most * 0.5 && node.tagName === 'VIDEO' && best?.contains(node)))) {
        most = area;
        best = node;
      }
    }
    return best;
  }

  // The video as it's drawn: a tall one in a wide box has empty room beside it.
  function drawn(player) {
    const r = player.getBoundingClientRect();
    const { videoWidth: w, videoHeight: h } = player;
    if (!w || !h || !/^(contain|scale-down)$/.test(getComputedStyle(player).objectFit)) return r;
    const scale = Math.min(r.width / w, r.height / h);
    return new DOMRect(r.left + (r.width - w * scale) / 2, r.top + (r.height - h * scale) / 2, w * scale, h * scale);
  }

  function updateViewer() {
    const at = location.pathname.match(VIEWER);
    const player = at && viewerPlayer();
    if (viewer && (!player || viewer.id !== at[2])) {
      if (menu?.entry === viewer) closeMenu();
      viewer.slot.remove(); // a download under way goes on in the background
      viewer = null;
    }
    if (!player) return;
    if (!viewer) {
      viewer = makeButton({ user: at[1] === 'i' ? 'post' : at[1], id: at[2] });
      viewer.slot.classList.add('pms-main', 'pms-viewer');
      document.body.append(viewer.slot);
      lookUp(viewer.id, player);
    }
    viewer.player = player;
    viewer.item = Number(at[3]);
    placeViewer();
  }

  function placeViewer() {
    if (!viewer?.player.isConnected) return;
    const v = drawn(viewer.player);
    const { corner } = settings;
    const size = 34;
    const down = corner.startsWith('top');
    const x = Math.max(8, Math.min(corner.endsWith('right') ? v.right - size - 10 : v.left + 10, innerWidth - size - 8));
    let y = Math.max(8, Math.min(down ? v.top + 10 : v.bottom - size - 56, innerHeight - size - 8));
    // Clear of X's own buttons (close, show replies), which can be in the same corner.
    for (let tries = 0; tries < 3; tries++) {
      const other = controlAt(x, y, size);
      if (!other) break;
      y = down ? other.bottom + 8 : other.top - size - 8;
    }
    viewer.slot.style.left = `${Math.round(x)}px`;
    viewer.slot.style.top = `${Math.round(y)}px`;
    const on = pointer && pointer.x >= v.left && pointer.x <= v.right && pointer.y >= v.top && pointer.y <= v.bottom;
    viewer.slot.classList.toggle('pms-near', Boolean(on) || viewer.slot.matches(':hover'));
    if (menu?.entry === viewer) place();
  }

  // A small control of X's in this square, if any. (Its click area over the whole video isn't one.)
  function controlAt(x, y, size) {
    for (const [dx, dy] of [[0.5, 0.5], [0, 0], [1, 0], [0, 1], [1, 1]]) {
      for (const node of document.elementsFromPoint(x + dx * size, y + dy * size)) {
        const control = node.closest('.pms-slot, .pms-menu') ? null : node.closest('button, a[href], [role="button"]');
        const r = control?.getBoundingClientRect();
        if (r && r.width * r.height < 20000) return r;
      }
    }
    return null;
  }

  document.addEventListener('pointermove', (e) => {
    pointer = { x: e.clientX, y: e.clientY };
    if (viewer) placeViewer();
  }, { passive: true, capture: true });
  // X resizes the video without adding or removing anything, e.g. when the replies are hidden.
  const following = setInterval(() => viewer && updateViewer(), 400);

  function label(entry, text) {
    entry.button.setAttribute('aria-label', text);
    entry.button.title = text;
  }

  function pageColour() {
    const colour = getComputedStyle(document.body).backgroundColor;
    return /^rgb\(/.test(colour) ? colour : 'rgb(255, 255, 255)'; // see-through until X has set one
  }

  function articles() {
    const known = document.querySelectorAll('article[data-testid="tweet"]');
    return [...(known.length ? known : document.querySelectorAll('article'))];
  }

  // ---------- the menu ----------

  let menu = null; // { entry, root }

  function isDark() {
    const [r, g, b] = (pageColour().match(/[\d.]+/g) ?? [255, 255, 255]).map(Number);
    return r * 0.299 + g * 0.587 + b * 0.114 < 128;
  }

  // X makes the MP4 in up to four sizes, largest first. "Original" is the largest X has: X doesn't keep
  // the uploaded file itself. With more than four, the largest, the next, the middle and the smallest.
  const NAMES = [[], ['Original'], ['Original', 'Low'], ['Original', 'Medium', 'Low'], ['Original', 'High', 'Medium', 'Low']];
  function sizes(video) {
    const list = video.mp4s;
    if (list.length <= 4) return list.map((v, i) => [NAMES[list.length][i], v]);
    return [0, 1, Math.floor(list.length / 2), list.length - 1].map((at, i) => [NAMES[4][i], list[at]]);
  }

  // ---------- file sizes ----------

  const fileSizes = new Map(); // MP4 address -> bytes, or null when X didn't say

  async function loadSizes(urls) {
    const needed = [...new Set(urls)].filter((url) => !fileSizes.has(url));
    if (!needed.length) return;
    const answer = await ask({ type: 'sizes', urls: needed }).catch(() => null);
    needed.forEach((url, i) => fileSizes.set(url, answer?.[i] ?? null));
  }

  function megabytes(bytes) {
    if (!bytes) return '';
    const mb = bytes / 1048576;
    if (mb >= 100) return `${Math.round(mb)} MB`;
    if (mb >= 1) return `${mb.toFixed(1)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  // Fills in the sizes in the open menu as they arrive.
  function showSizes() {
    for (const line of menu?.root.querySelectorAll('[data-size-of]') ?? []) {
      const known = fileSizes.get(line.dataset.sizeOf);
      line.textContent = known === undefined ? '…' : megabytes(known);
    }
  }

  async function openMenu(entry) {
    closeMenu();
    if (cutOff()) return toast('X/Twitter Video Downloader was updated. Reload the page to use it.');
    const root = el('div', `pms-menu${isDark() ? ' pms-dark' : ''}`);
    root.style.setProperty('--pms-page', pageColour());
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'Download video');
    menu = { entry, root };
    entry.slot.classList.add('pms-open');
    entry.button.setAttribute('aria-expanded', 'true');
    for (const type of ['click', 'mousedown', 'pointerdown', 'keyup', 'keypress']) root.addEventListener(type, (e) => e.stopPropagation());
    document.body.append(root);

    if (!videosOf(entry.id).length) {
      // Usually already asked for while the pointer was on its way to the button.
      root.append(el('div', 'pms-note', 'Looking for the video…'));
      place();
      await lookUp(entry.id, entry.player ?? entry.slot.parentElement, true);
      if (menu?.root !== root) return;
      root.replaceChildren();
    }

    const videos = videosOf(entry.id);
    lastMenu = { known: posts.has(entry.id), videos: videos.length, quotes: Boolean(posts.get(entry.id)?.quoted), viewer: entry === viewer, postsKnown: posts.size };
    if (!videos.length) {
      root.append(el('div', 'pms-note', "Couldn't find a video to save. Reload the page and try again. Live videos can't be saved."));
      place();
      return;
    }
    // In the viewer, the one that's open; its number counts the post's photos too.
    showVideo(entry, videos, Math.max(0, videos.findIndex((video) => entry.item && video.at === entry.item)));
    root.querySelector('.pms-option')?.focus({ preventScroll: true, focusVisible: false });
    loadSizes(videos.flatMap((video) => sizes(video).map(([, v]) => v.url))).then(() => {
      if (menu?.root === root) showSizes();
    });
  }

  const clock = (seconds) => {
    const whole = Math.round(seconds);
    const two = (n) => String(n).padStart(2, '0');
    const [h, m] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60];
    return `${h ? `${h}:${two(m)}` : m}:${two(whole % 60)}`;
  };

  // The menu for one of the post's videos, with the others as thumbnails above.
  function showVideo(entry, videos, index) {
    const video = videos[index];
    const top = el('div', 'pms-top');
    const badge = el('span', 'pms-badge');
    badge.append(svg(ICONS.save, 'pms-icon'));
    top.append(badge, el('span', 'pms-top-title', video.isGif ? 'Download GIF' : 'Download video'));
    if (video.seconds) top.append(el('span', 'pms-time', clock(video.seconds)));
    const parts = [top];
    if (videos.length > 1) {
      const tabs = el('div', 'pms-tabs');
      videos.forEach((other, i) => {
        const tab = el('button', 'pms-tab');
        tab.type = 'button';
        tab.setAttribute('aria-pressed', String(i === index));
        tab.setAttribute('aria-label', `${other.isGif ? 'GIF' : 'Video'} ${i + 1} of ${videos.length}`);
        if (other.poster) {
          const img = el('img');
          img.src = other.poster;
          img.alt = '';
          img.addEventListener('error', () => img.remove());
          tab.append(img);
        }
        tab.append(el('span', 'pms-tab-number', String(i + 1)));
        tab.addEventListener('click', () => {
          showVideo(entry, videos, i);
          menu?.root.querySelectorAll('.pms-tab')[i]?.focus({ preventScroll: true });
        });
        tabs.append(tab);
      });
      parts.push(tabs);
    }
    parts.push(formats(entry, video, videos.length > 1 ? `-${index + 1}` : ''));
    menu.root.replaceChildren(...parts);
    showSizes();
    place();
  }

  function formats(entry, video, number) {
    const box = el('div', 'pms-section');
    const name = `${entry.post.user}-${entry.id}${number}`;
    const option = (row, title, detail, job, icon, size) => {
      const button = el('button', `pms-option${icon ? ' pms-with-icon' : ''}`);
      button.type = 'button';
      if (icon) button.append(svg(icon, 'pms-icon'));
      const text = el('span', 'pms-option-text');
      text.append(el('span', 'pms-option-title', title));
      if (detail) text.append(el('span', 'pms-option-detail', detail));
      if (size) text.append(size);
      button.append(text);
      button.addEventListener('click', () => {
        closeMenu();
        start(entry, job);
      });
      row.append(button);
      return button;
    };
    const row = (cls) => {
      const line = el('div', `pms-row ${cls}`);
      box.append(line);
      return line;
    };

    const heading = el('div', 'pms-label');
    heading.append(svg(ICONS.film, 'pms-icon'), el('span', '', 'MP4 video'));
    box.append(heading);
    const mp4 = row('pms-mp4');
    for (const [title, v] of sizes(video)) {
      const size = v.width && v.height ? `${v.width}×${v.height}` : '';
      const bytes = el('span', 'pms-option-size', '…');
      bytes.dataset.sizeOf = v.url;
      option(mp4, title, size, { kind: 'mp4', url: v.url, name: `${name}${size && video.mp4s.length > 1 ? `-${v.width}x${v.height}` : ''}.mp4` }, null, bytes);
    }
    mp4.firstChild.classList.add('pms-best');

    const more = row('pms-more');
    if (!video.isGif) {
      // The largest MP4 has the best sound.
      // Its size follows from its length: 192 kbps throughout.
      const about = video.seconds ? ` · ≈ ${megabytes((video.seconds * MP3_KBPS * 1000) / 8)}` : '';
      option(more, 'MP3', `Audio${about}`, { kind: 'mp3', url: video.mp4s[0].url, seconds: video.seconds, name: `${name}.mp3` }, ICONS.note);
    }
    // The smallest MP4 that's still sharp enough: GIFs get up to 480 pixels wide.
    const source = [...video.mp4s].reverse().find((v) => Math.max(v.width, v.height) >= 480) ?? video.mp4s[0];
    const long = video.seconds > GIF_SECONDS + 0.5;
    option(more, 'GIF', long ? `First ${GIF_SECONDS} s` : 'Animated', { kind: 'gif', url: source.url, smooth: video.isGif, name: `${name}.gif` }, ICONS.loop);
    return box;
  }

  function place() {
    if (!menu) return;
    const at = menu.entry.button.getBoundingClientRect();
    if (!menu.entry.button.isConnected || at.bottom < 0 || at.top > innerHeight) return closeMenu();
    const { offsetWidth: w, offsetHeight: h } = menu.root;
    const below = at.bottom + 6 + h <= innerHeight - 8;
    menu.root.style.left = `${Math.max(8, Math.min(at.left, innerWidth - w - 8))}px`; // from the button, rightwards
    menu.root.style.top = `${Math.max(8, below ? at.bottom + 6 : at.top - h - 6)}px`;
  }

  function closeMenu(focusButton = false) {
    if (!menu) return;
    const { entry, root } = menu;
    menu = null;
    root.remove();
    entry.slot.classList.remove('pms-open');
    entry.button.setAttribute('aria-expanded', 'false');
    if (focusButton) entry.button.focus({ preventScroll: true });
  }

  document.addEventListener('pointerdown', (e) => {
    if (menu && !menu.root.contains(e.target) && !menu.entry.slot.contains(e.target)) closeMenu();
  }, true);
  window.addEventListener('keydown', (e) => {
    if (!menu) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      closeMenu(true);
    } else if (menu.root.contains(e.target)) {
      e.stopImmediatePropagation(); // X's shortcuts (L likes, R replies…) stay out of it
      if (e.key.startsWith('Arrow')) {
        const all = [...menu.root.querySelectorAll('button')];
        const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
        all[(all.indexOf(document.activeElement) + step + all.length) % all.length]?.focus();
        e.preventDefault();
      }
    }
  }, true);
  window.addEventListener('scroll', place, { passive: true, capture: true });
  window.addEventListener('resize', place);

  // ---------- saving ----------

  function start(entry, job) {
    let port;
    try {
      port = ext.runtime.connect({ name: 'save' });
    } catch {
      return toast('X/Twitter Video Downloader was updated. Reload the page to keep using it.');
    }
    const { slot, button } = entry;
    let over = false;
    const finish = (state) => {
      over = true;
      entry.busy = false;
      entry.cancel = null;
      slot.classList.remove('pms-busy', 'pms-waiting');
      label(entry, 'Download video');
      try {
        port.disconnect();
      } catch {
        // already gone
      }
      if (state === 'done') {
        slot.classList.add('pms-saved');
        setTimeout(() => slot.classList.remove('pms-saved'), 2500);
      }
    };
    entry.busy = true;
    entry.cancel = () => {
      if (over) return;
      try {
        port.postMessage({ type: 'cancel' });
      } catch {
        // already gone
      }
      finish('cancelled');
    };
    slot.classList.add('pms-busy', 'pms-waiting');
    label(entry, 'Downloading… Click to cancel');
    port.onMessage.addListener((msg) => {
      if (over) return;
      if (msg.type === 'progress') {
        const part = Math.max(0, Math.min(1, Number(msg.part) || 0));
        slot.classList.toggle('pms-waiting', part === 0);
        button.style.setProperty('--pms-part', String(part));
        label(entry, `${job.kind.toUpperCase()}: ${Math.round(part * 100)}%. Click to cancel`);
      } else if (msg.type === 'done') {
        finish('done');
        if (msg.note) toast(msg.note); // it went somewhere else than the folder in the settings
      } else if (msg.type === 'error') {
        finish('error');
        toast(msg.message);
      } else if (msg.type === 'cancelled') {
        finish('cancelled');
      }
    });
    port.onDisconnect.addListener(() => {
      if (over) return;
      finish('error');
      toast('Saving stopped. Try again.');
    });
    port.postMessage({ type: 'start', job });
  }

  let toastTimer;
  function toast(text) {
    document.querySelector('.pms-toast')?.remove();
    const note = el('div', `pms-toast${isDark() ? ' pms-dark' : ''}`, text);
    note.setAttribute('role', 'status');
    document.body.append(note);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => note.remove(), 6000);
  }

  // ---------- for the popup ----------

  let lastError = '';
  let lastMenu = null; // what the last menu found for its post: counts and yes/no only

  // How the first video post's links look, as flags only, to see which one is taken as the post's own.
  function ownLinks() {
    const article = articles().find((a) => a.querySelector(PLAYERS));
    if (!article) return [];
    const page = location.pathname.match(/\/status\/(\d+)/)?.[1];
    const chosen = identify(article)?.id;
    return [...article.querySelectorAll('a[href*="/status/"]')].slice(0, 8).map((a) => {
      const id = a.getAttribute('href')?.match(/\/status\/(\d+)/)?.[1];
      return [
        id === chosen && 'chosen',
        id === page && 'page',
        a.querySelector('time') && 'time',
        !a.firstElementChild && a.textContent.trim() && 'text',
        a.querySelector('img') && 'img',
        a.parentElement.closest('[role="link"]') && 'inLink',
        /\/(video|photo|analytics)/.test(a.getAttribute('href')) && a.getAttribute('href').match(/\/(video|photo|analytics)/)[1],
      ].filter(Boolean).join(',') || '-';
    });
  }

  // How X's page is built around the first video, as element names only: no text, names or numbers.
  function layout() {
    const all = (selector, root = document) => [...root.querySelectorAll(selector)];
    const name = (e) =>
      e.tagName.toLowerCase() +
      (e.dataset.testid ? `#${e.dataset.testid.replace(/UserAvatar.*/, 'UserAvatar').replace(/\d+/g, '0')}` : '') +
      (e.getAttribute('role') ? `@${e.getAttribute('role')}` : '');
    const players = all(PLAYERS);
    const around = [];
    for (let e = players[0]; e && e !== document.body && around.length < 40; e = e.parentElement) {
      if (e.dataset.testid || e.getAttribute('role') || e.tagName === 'ARTICLE') around.push(name(e));
    }
    const article = players[0]?.closest('article');
    return {
      articles: all('article').length,
      tweets: all('article[data-testid="tweet"]').length,
      videos: all('video').length,
      players: players.length,
      groups: all('[role="group"]').length,
      replyGroups: all('[role="group"]').filter((g) => g.querySelector('[data-testid="reply"]')).length,
      timeLinks: all('a[href*="/status/"] time').length,
      statusLinks: all('a[href*="/status/"]').length,
      identified: articles().filter((a) => identify(a)).length,
      withRow: articles().filter((a) => actionRow(a)).length,
      inArticle: Boolean(article),
      viewer: VIEWER.test(location.pathname),
      outsidePosts: players.filter((p) => !p.closest('article')).map(name),
      around,
      rows: article ? all('[role="group"]', article).map((g) => all('button, a', g).map(name)) : [],
    };
  }

  function pageScript() {
    return new Promise((resolve) => {
      const done = (value) => {
        window.removeEventListener('message', heard);
        resolve(value);
      };
      const heard = (e) => {
        if (e.source === window && e.data?.postMediaSaver === 'pong') {
          const recent = (Array.isArray(e.data.recent) ? e.data.recent : []).slice(-3).map((r) => ({
            withVideo: Number(r?.withVideo) || 0,
            unowned: Number(r?.unowned) || 0,
            paths: (Array.isArray(r?.paths) ? r.paths : []).slice(0, 3).map((path) => String(path).replace(/[^\w.#]/g, '').slice(0, 300)),
          }));
          const seen = (Array.isArray(e.data.seen) ? e.data.seen : []).slice(-12).map((r) => ({
            op: String(r?.op ?? '').replace(/[^\w.]/g, '').slice(0, 40),
            how: String(r?.how ?? '').slice(0, 20),
            type: String(r?.type ?? '').slice(0, 40),
            size: Number(r?.size) || 0,
            keys: (Array.isArray(r?.keys) ? r.keys : []).map((key) => String(key).replace(/\W/g, '')).slice(0, 8),
          }));
          done({ running: true, answers: Number(e.data.answers) || 0, recent, seen });
        }
      };
      window.addEventListener('message', heard);
      window.postMessage({ postMediaSaver: 'ping' }, location.origin);
      setTimeout(() => done({ running: false, answers: 0 }), 500);
    });
  }

  ext.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg?.type !== 'status') return undefined;
    pageScript().then((page) => {
      // Posts, not buttons: the viewer has one for a post that's also behind it.
      const buttons = new Set([...document.querySelectorAll('.pms-slot')].map((slot) => slot.dataset.pmsPost)).size;
      const onPost = /\/status\/\d+/.test(location.pathname);
      reply({
        buttons,
        players: document.querySelectorAll(PLAYERS).length,
        details: {
          version: ext.runtime.getManifest().version,
          page: onPost ? 'post' : location.pathname === '/home' ? 'home' : 'other',
          pageScript: page,
          lastMenu,
          lastRead,
          ownLinks: ownLinks(),
          // X's API calls as the page's own record has them (names and who made them), to compare with
          // what the page script heard, and media key names in the page's own scripts.
          requests: performance
            .getEntriesByType('resource')
            .filter((r) => /graphql/.test(r.name))
            .slice(-12)
            .map((r) => `${new URL(r.name).pathname.split('/').pop().replace(/[^\w.]/g, '').slice(0, 40)}:${r.initiatorType}`),
          inPage: ['video_info', 'media_info', 'media_entities2', 'extended_entities'].filter((key) => [...document.scripts].some((x) => !x.src && x.textContent.includes(key))),
          postsWithVideo: [...posts.values()].filter((p) => p.videos.length).length,
          buttons,
          lastError,
          settings: { corner: document.documentElement.dataset.pmsCorner, show: document.documentElement.dataset.pmsShow },
          keyboard: 'pmsKeyboard' in document.documentElement.dataset,
          // Why each button shows (or doesn't), for the first few: no names or text.
          states: [...document.querySelectorAll('.pms-slot')].slice(0, 6).map((slot) => {
            const button = slot.querySelector('.pms-button');
            return {
              shown: getComputedStyle(button).opacity,
              focused: document.activeElement === button,
              videoHovered: Boolean(slot.parentElement?.matches(':hover')),
              classes: slot.className.replace(/\bpms-/g, ''),
            };
          }),
          ...layout(),
        },
      });
    });
    return true;
  });

  // ---------- keeping up with the page ----------

  let scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    // A timer rather than requestAnimationFrame, which doesn't run in a background tab.
    setTimeout(() => {
      scheduled = false;
      if (!document.body) return;
      for (const article of articles()) {
        try {
          update(article);
        } catch (err) {
          lastError = String(err?.message ?? err); // one odd post shouldn't stop the others
        }
      }
      try {
        updateViewer();
      } catch (err) {
        lastError = String(err?.message ?? err);
      }
      document.documentElement.classList.toggle('pms-on-dark', isDark());
      if (menu && !menu.entry.button.isConnected) closeMenu();
    }, 150);
  }
  const observer = new MutationObserver(schedule);
  observer.observe(document, { childList: true, subtree: true });

  // When the extension is updated, reloaded or switched off, the browser leaves this copy running in
  // open tabs, cut off from the extension (and a new copy only starts when the tab is reloaded). Then
  // this one takes its buttons away, so an old version doesn't linger on the page.
  const alive = setInterval(() => {
    if (ext.runtime?.id) return;
    clearInterval(alive);
    clearInterval(following);
    observer.disconnect();
    closeMenu();
    for (const leftover of document.querySelectorAll('.pms-slot')) leftover.remove();
  }, 2000);
  schedule();
})();
