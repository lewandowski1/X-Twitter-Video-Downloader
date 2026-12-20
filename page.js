// Runs in the page's own world. X loads posts as JSON; this reads the video addresses out of those
// answers and hands them to content.js. It changes nothing and sends nothing anywhere.
(() => {
  'use strict';
  if (window.__postMediaSaver) return;
  window.__postMediaSaver = true;

  // X's own servers. What isn't JSON about videos is skipped in read().
  function isApi(url) {
    try {
      return /(^|\.)(x|twitter)\.com$/.test(new URL(String(url), location.href).hostname);
    } catch {
      return false;
    }
  }

  let answers = 0; // JSON answers seen that mention videos, for the popup's details
  // What the last few of them held, for the popup's details: counts, and the key names on the way to a
  // video (numbers as #). No ids, names or text.
  const recent = [];
  // X's last few API answers, for the popup's details: the operation's name (TweetDetail…), how it came,
  // its type and size, and which of these key names are in it. No ids or text.
  const seen = [];
  const KEYS = ['video_info', 'media_info', 'variants', 'media_entities2', 'extended_entities', 'media_results', 'quoted_tweet_results'];
  function note(url, how, type, text) {
    try {
      const path = new URL(String(url), location.href).pathname;
      const keys = typeof text === 'string' ? KEYS.filter((key) => text.includes(key)) : [];
      if (!path.includes('graphql') && !keys.length) return;
      seen.push({ op: path.split('/').pop().replace(/[^\w.]/g, '').slice(0, 40), how, type: String(type ?? '').split(';')[0].slice(0, 40), size: typeof text === 'string' ? text.length : -1, keys });
      if (seen.length > 12) seen.shift();
    } catch {
      // only for the details
    }
  }
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.data?.postMediaSaver !== 'ping') return;
    window.postMessage({ postMediaSaver: 'pong', answers, recent, seen }, location.origin);
  });

  const digits = (value) => (typeof value === 'string' && /^\d{1,25}$/.test(value) ? value : null);

  // A post, in any of the shapes X has used: a GraphQL result (rest_id) or an older post object (id_str
  // with its text). The people in X's answers have a rest_id too; they aren't posts.
  function postId(node) {
    if (/User/.test(node.__typename ?? '') || node.screen_name || node.legacy?.screen_name || node.core?.screen_name) return null;
    return digits(node.rest_id) ?? ('full_text' in node || 'extended_entities' in node ? digits(node.id_str) : null);
  }

  // The post it quotes. Since December 2026 X sends quoted_tweet_results; before, quoted_status_id_str.
  function quotedId(node) {
    const result = node.quoted_tweet_results ?? node.quoted_status_result;
    return (
      digits(node.quoted_status_id_str) ??
      digits(node.legacy?.quoted_status_id_str) ??
      digits(result?.rest_id) ??
      digits(result?.result?.rest_id) ??
      digits(result?.result?.tweet?.rest_id)
    );
  }

  // Only what content.js needs of a post: whose it is, its videos and the post it quotes. A video belongs
  // to the nearest post around it, wherever X keeps it in there: until December 2026 that was
  // legacy.extended_entities.media, now it's media_entities2. Its place in its list is its place in the
  // post, as in /status/123/video/2.
  function collect(json) {
    const found = new Map(); // post id -> { videos, quoted, seen }
    const entry = (id) => {
      if (!found.has(id)) found.set(id, { videos: [], quoted: null, seen: new Set() });
      return found.get(id);
    };
    const stack = [{ node: json, owner: null, place: 0, key: '', up: null }];
    const paths = new Set();
    let unowned = 0;
    const pathOf = (at) => {
      const keys = [];
      for (let step = at; step?.up; step = step.up) keys.unshift(step.key);
      return keys.join('.');
    };
    while (stack.length) {
      const at = stack.pop();
      const { node, owner, place } = at;
      if (!node || typeof node !== 'object') continue;
      const id = Array.isArray(node) ? null : postId(node);
      const post = id ?? owner;
      if (id) {
        const quoted = quotedId(node);
        if (quoted && quoted !== id) entry(id).quoted ??= quoted;
      }
      if (Array.isArray(node.video_info?.variants) && paths.size < 3) paths.add(pathOf(at));
      if (!post && node.video_info) unowned++;
      if (post && Array.isArray(node.video_info?.variants)) {
        const into = entry(post);
        // The same video can come twice for one post, e.g. while X sends both shapes.
        const key = node.id_str ?? node.video_info.variants.find((v) => v?.url)?.url ?? `#${place}`;
        if (!into.seen.has(key)) {
          into.seen.add(key);
          into.videos.push({
            type: node.type,
            at: place,
            poster: node.media_url_https,
            original_info: { width: node.original_info?.width, height: node.original_info?.height },
            video_info: { duration_millis: node.video_info.duration_millis, variants: node.video_info.variants },
          });
        }
        continue;
      }
      if (Array.isArray(node)) node.forEach((child, i) => child && typeof child === 'object' && stack.push({ node: child, owner: post, place: i + 1, key: '#', up: at }));
      else for (const [key, child] of Object.entries(node)) if (child && typeof child === 'object') stack.push({ node: child, owner: post, place: 0, key, up: at });
    }
    const posts = [...found]
      .filter(([, p]) => p.videos.length || p.quoted)
      .map(([id, p]) => [id, { videos: p.videos.sort((a, b) => a.at - b.at), quoted: p.quoted }]);
    if (posts.length) window.postMessage({ postMediaSaver: 'media', posts }, location.origin);
    if (paths.size || unowned) {
      recent.push({ withVideo: posts.filter(([, p]) => p.videos.length).length, unowned, paths: [...paths] });
      if (recent.length > 3) recent.shift();
    }
  }

  function read(text) {
    if (typeof text !== 'string' || !/video_info|quoted_status_id_str|quoted_tweet_results/.test(text)) return;
    answers++;
    try {
      collect(JSON.parse(text));
    } catch {
      // not JSON after all
    }
  }

  // ---------- a video read from the page itself ----------

  // X's app for signed-in people (since December 2026) can show a post without loading it: its data
  // comes with the page, or from what the app kept. Then the video's description is still in the page,
  // where React keeps what it draws with: the props and state of the parts that draw the video. They are
  // only read here, never changed.
  const MP4 = /^https:\/\/video\.twimg\.com\/[^?#]+\.mp4(?:[?#]|$)/;

  function fiberOf(node) {
    if (!node) return null;
    for (const key of Object.keys(node)) if (key.startsWith('__reactFiber$') || key.startsWith('__reactInternalInstance$')) return node[key];
    return null;
  }

  // A video as X describes it, in the shapes it has used: { type, video_info: { variants } }, or the
  // same in camelCase, or variants straight on it.
  function asVideo(node) {
    let info = null;
    for (const candidate of [node.video_info, node.videoInfo, node.media_info, node.mediaInfo, node]) {
      if (Array.isArray(candidate?.variants)) {
        info = candidate;
        break;
      }
    }
    if (!info || !info.variants.some((v) => MP4.test(v?.url ?? ''))) return null;
    const preview = info.preview_image ?? info.previewImage ?? node.preview_image ?? node.previewImage;
    const original = node.original_info ?? node.originalInfo;
    return {
      type: /gif/i.test(`${node.type ?? ''} ${node.__typename ?? ''} ${info.__typename ?? ''}`) ? 'animated_gif' : 'video',
      poster: node.media_url_https ?? node.mediaUrlHttps ?? preview?.original_img_url ?? preview?.originalImgUrl ?? preview?.url,
      original_info: {
        width: original?.width ?? preview?.original_img_width ?? preview?.originalImgWidth,
        height: original?.height ?? preview?.original_img_height ?? preview?.originalImgHeight,
      },
      video_info: {
        duration_millis: info.duration_millis ?? info.durationMillis ?? node.duration_millis ?? node.durationMillis,
        variants: info.variants
          .filter((v) => typeof v?.url === 'string')
          .map((v) => ({
            url: v.url,
            content_type: MP4.test(v.url) ? 'video/mp4' : String(v.content_type ?? v.contentType ?? ''),
            bitrate: Number(v.bitrate ?? v.bit_rate ?? v.bitRate) || 0,
          })),
      },
    };
  }

  // Videos in one value, breadth first, within a budget; whether the post's id is in it; and loose MP4
  // addresses (X's player gets the one it plays as progressiveSrc). React elements are searched too:
  // their props are where X hands the video's description to the player's controls.
  function search(value, id, budget, start, seen) {
    const found = { videos: [], hasId: false, paths: [], loose: [] };
    const queue = [{ node: value, depth: 0, place: 0, path: start }];
    for (let i = 0; i < queue.length && budget.left > 0; i++) {
      budget.left--;
      const { node, depth, place, path } = queue[i];
      if (seen.has(node) || node instanceof Node || node === window) continue;
      seen.add(node);
      let video = null;
      let entries = [];
      try {
        video = asVideo(node);
        if (!video && depth < 9) entries = Array.isArray(node) ? node.map((v, n) => [n, v]) : Object.entries(node);
      } catch {
        continue; // a getter that throws: not data
      }
      if (video) {
        found.videos.push({ ...video, at: place });
        if (found.paths.length < 3) found.paths.push(path);
        continue;
      }
      for (const [key, child] of entries) {
        if (child === id) found.hasId = true;
        if (typeof child === 'string' && MP4.test(child) && found.loose.length < 12) found.loose.push(child);
        if (!child || typeof child !== 'object' || (typeof key === 'string' && key.startsWith('_'))) continue;
        const list = Array.isArray(node);
        queue.push({ node: child, depth: depth + 1, place: list ? key + 1 : 0, path: `${path}.${list ? '#' : key}`.slice(0, 200) });
      }
    }
    return found;
  }

  // From the video up through the parts that draw it, to the first that knows its videos. Inside the
  // post's own box that's enough; above it, the part has to name the post too.
  function dig(element, id) {
    const report = { fiber: false, fibers: 0, foundAt: -1, inside: false, hasId: false, where: '', paths: [], src: '' };
    const video = element.matches('video') ? element : element.querySelector('video');
    const src = video?.currentSrc ?? '';
    report.src = !src ? 'none' : src.startsWith('blob:') ? 'blob' : MP4.test(src) ? 'mp4' : /\.m3u8/.test(src) ? 'm3u8' : 'other';
    const twimg = performance.getEntriesByType('resource').filter((r) => r.name.startsWith('https://video.twimg.com/'));
    report.twimg = ['mp4', 'm3u8', 'm4s', 'ts'].map((kind) => `${kind}:${twimg.filter((r) => new URL(r.name).pathname.endsWith(`.${kind}`)).length}`).join(' ');
    const article = element.closest('article');
    // The <video> itself is made by X's player, not by React: start at the nearest element React drew.
    let fiber = null;
    for (let node = video ?? element; node && !fiber && node !== document.body; node = node.parentElement) fiber = fiberOf(node);
    report.fiber = Boolean(fiber);
    const budget = { left: 60000 };
    const seen = new Set();
    const loose = new Set(); // MP4 addresses near the video, for when no description is found
    let inside = true;
    let above = 0;
    for (let step = 0; fiber && step < 150 && above < 40 && budget.left > 0; step++, fiber = fiber.return) {
      report.fibers = step + 1;
      if (!inside) above++;
      const places = [['props', fiber.memoizedProps]];
      // State: the hooks of a function component, one after another.
      for (let hook = fiber.memoizedState, n = 0; hook && typeof hook === 'object' && n < 40; hook = hook.next, n++) {
        if ('memoizedState' in hook) places.push(['state', hook.memoizedState]);
        if (!('next' in hook)) break;
      }
      for (const [where, value] of places) {
        if (!value || typeof value !== 'object') continue;
        const found = search(value, id, budget, where, seen);
        if (inside || found.hasId) for (const url of found.loose) loose.add(url);
        if (found.videos.length && (found.hasId || inside)) {
          Object.assign(report, { foundAt: step, inside, hasId: found.hasId, where, paths: found.paths });
          const unique = [];
          const urls = new Set();
          for (const v of found.videos) {
            const key = v.video_info.variants.find((x) => MP4.test(x.url))?.url;
            if (!urls.has(key)) {
              urls.add(key);
              unique.push(v);
            }
          }
          return { videos: unique.sort((a, b) => a.at - b.at), report };
        }
      }
      if (article && fiber.stateNode === article) inside = false;
    }
    // No description: the MP4 addresses found near the video, and the player's own file if it plays an
    // MP4 straight from X's video server, one video per media id in them.
    if (MP4.test(src)) loose.add(src);
    const byMedia = new Map();
    for (const url of loose) {
      const media = url.match(/^https:\/\/video\.twimg\.com\/[^/]+\/(\d+)\//)?.[1] ?? url;
      if (!byMedia.has(media)) byMedia.set(media, []);
      byMedia.get(media).push(url);
    }
    if (byMedia.size) {
      report.where = 'loose';
      report.loose = loose.size;
      const seconds = Number.isFinite(video?.duration) ? video.duration : 0;
      const videos = [...byMedia.values()].map((urls) => ({
        type: /tweet_video/.test(urls[0]) ? 'animated_gif' : 'video',
        at: 0,
        original_info: { width: video?.videoWidth, height: video?.videoHeight },
        video_info: { duration_millis: seconds * 1000, variants: urls.map((url) => ({ url, content_type: 'video/mp4', bitrate: 0 })) },
      }));
      return { videos, report };
    }
    return { videos: [], report };
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window || e.data?.postMediaSaver !== 'dig') return;
    const { token, id } = e.data;
    let result = { videos: [], report: { error: 'not found' } };
    try {
      const element = document.querySelector(`[data-pms-dig="${CSS.escape(String(token))}"]`);
      if (element && digits(id)) result = dig(element, id);
    } catch (error) {
      result.report = { error: String(error?.message ?? error).slice(0, 120) };
    }
    if (result.videos.length) window.postMessage({ postMediaSaver: 'media', posts: [[id, { videos: result.videos, quoted: null }]] }, location.origin);
    window.postMessage({ postMediaSaver: 'dug', token, report: result.report }, location.origin);
  });

  const { open } = XMLHttpRequest.prototype;
  XMLHttpRequest.prototype.open = function (method, url) {
    if (isApi(url)) {
      this.addEventListener('load', () => {
        try {
          const text = this.responseType === '' || this.responseType === 'text' ? this.responseText : null;
          note(url, `xhr:${this.responseType || 'text'}`, this.getResponseHeader('content-type'), text);
          if (text !== null) read(text);
          else if (this.responseType === 'json') collect(this.response);
        } catch {
          // never get in X's way
        }
      });
    }
    return open.apply(this, arguments);
  };

  const { fetch } = window;
  window.fetch = function (input) {
    const answer = fetch.apply(this, arguments);
    const url = input?.url ?? input;
    if (isApi(url)) {
      answer
        .then((res) => {
          const type = res.headers.get('content-type') ?? '';
          if (!/json/.test(type)) return note(url, 'fetch', type, null);
          return res.clone().text().then((text) => {
            note(url, 'fetch', type, text);
            return text;
          });
        })
        .then(read)
        .catch(() => {});
    }
    return answer;
  };
})();
