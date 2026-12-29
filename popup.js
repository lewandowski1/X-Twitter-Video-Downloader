// The toolbar panel: whether the extension is working on the tab in front, and the support, website and
// X links. "Copy details" copies how the page is built (element names and counts only, see layout() in
// content.js) for reporting a problem.
const ext = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);

const LINKS = {
  donate: 'https://nikma.xyz/donate/',
  website: 'https://nikma.xyz',
  contact: 'https://x.com/xnikma',
};
for (const [id, url] of Object.entries(LINKS)) $(id).href = url;

// ---------- the button's settings ----------

const { KEY, normalize } = globalThis.PMS_SETTINGS;
let settings = normalize(null);

function showSettings() {
  for (const input of document.querySelectorAll('input[name="corner"], input[name="show"]')) {
    input.checked = settings[input.name] === input.value;
  }
  $('show-hint').textContent =
    settings.show === 'hover' ? 'It shows while the pointer is on the video.' : 'It shows on every video, all the time.';
}

Promise.all([ext.storage.sync.get(KEY), ext.storage.local.get('picked')]).then(([stored, local]) => {
  settings = normalize(stored[KEY]);
  picked = local.picked ?? null;
  showSettings();
  showSave();
  checkFolder();
});
for (const input of document.querySelectorAll('input[name="corner"], input[name="show"]')) {
  input.addEventListener('change', () => {
    settings = normalize({ ...settings, [input.name]: input.value });
    ext.storage.sync.set({ [KEY]: settings }); // content.js picks it up on open X tabs
    showSettings();
  });
}
showSettings();
// ---------- where files go ----------

// The folder that the user picked, { name }, kept on this device (see picked.js). Only Chrome has the
// picker; elsewhere "Change" names a folder in Downloads.
let picked = null;
const CAN_PICK = 'showDirectoryPicker' in window;

function showSave() {
  const ask = settings.save === 'ask';
  const inDownloads = !ask && !picked && settings.save === 'folder';
  $('folder-name').textContent = ask ? 'Asks each time' : picked ? picked.name : inDownloads ? settings.folder : 'Downloads';
  $('folder-parent').textContent = inDownloads ? 'Downloads' : '';
  $('reset-folder').hidden = ask || (!picked && !inDownloads);
  $('ask').checked = ask;
  if (document.activeElement !== $('folder')) $('folder').value = settings.folder;
}

// `button`: the one that puts it right, if any.
function showSaveHint(text, button = null) {
  $('save-hint-text').textContent = text;
  for (const id of ['allow-folder', 'hint-reload']) $(id).hidden = id !== button;
  $('save-hint').hidden = !text;
}

// Whether the picked folder can still be written in.
async function checkFolder() {
  if (!picked || settings.save === 'ask') return;
  const state = await ext.runtime.sendMessage({ type: 'folder-state' }).catch(() => null);
  if (state?.problem === 'permission') {
    showSaveHint('Chrome needs your OK again to save here. Until then, files go to Downloads.', 'allow-folder');
  } else if (state?.problem === 'gone') {
    showSaveHint("This folder wasn't found, so files go to Downloads. Choose another, or connect its drive.");
  }
}

async function askForFolder(again = false) {
  const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
  const answer = await ext.runtime.sendMessage({ type: 'choose-folder', from: tab?.id, again }).catch(() => null);
  if (answer?.ok) window.close();
  else if (answer?.error) showSaveHint(`That didn't work: ${answer.error}`);
  else showSaveHint(OLD_VERSION_RUNNING, 'hint-reload'); // a background script from before 1.5.0
}

function storeSave(change) {
  settings = normalize({ ...settings, ...change });
  ext.storage.sync.set({ [KEY]: settings });
  showSave();
}

$('choose-folder').addEventListener('click', () => {
  if (CAN_PICK) return void askForFolder();
  $('folder-row').hidden = false;
  showSaveHint('Your browser lets extensions save in the Downloads folder only, so this is a folder inside it.');
  $('folder').select();
});
$('allow-folder').addEventListener('click', () => askForFolder(true));
$('reset-folder').addEventListener('click', () => {
  picked = null;
  ext.storage.local.remove('picked');
  $('folder-row').hidden = true;
  showSaveHint('');
  storeSave({ save: 'downloads' });
});
$('ask').addEventListener('change', () => {
  $('folder-row').hidden = true;
  showSaveHint('');
  storeSave({ save: $('ask').checked ? 'ask' : 'downloads' });
  checkFolder();
});
// The name is cleaned as it's kept: an empty or unusable one goes back to the default.
$('folder').addEventListener('change', () => {
  storeSave({ save: 'folder', folder: $('folder').value });
  $('folder').value = settings.folder;
});
$('folder').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('folder').blur();
});
$('folder').addEventListener('blur', () => {
  $('folder').value = settings.folder;
});
showSave();

// ---------- new files, old version running ----------

// An extension loaded from a folder reads this panel from disk each time it opens, but keeps running its
// old background script until it's reloaded, and that one ignores what it doesn't know.
const OLD_VERSION_RUNNING = 'Your browser is still running the old version of this extension. Reload it to finish the update.';

fetch(ext.runtime.getURL('manifest.json'), { cache: 'no-store' }).then((res) => res.json()).then(({ version }) => {
  const running = ext.runtime.getManifest().version;
  if (version === running) return;
  $('update-text').textContent = `Version ${version} is ready, but ${running} is still running.`;
  $('update').hidden = false;
}).catch(() => {});
for (const button of document.querySelectorAll('.reload')) button.addEventListener('click', () => ext.runtime.reload());

$('version').textContent = ext.runtime.getManifest().version;

function show(state, status, hint = '') {
  $('status').dataset.state = state;
  $('status-text').textContent = status;
  $('hint').textContent = hint;
}

async function look() {
  const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
  let answer = null;
  try {
    answer = await ext.tabs.sendMessage(tab.id, { type: 'status' });
  } catch {
    // no content script there
  }
  if (!answer) {
    // A tab that was open before the extension was installed or updated doesn't have it yet.
    show('off', "It isn't running on this tab.", 'It works on x.com. If this is x.com, reload the tab.');
    $('reload').hidden = false;
    $('reload').addEventListener('click', () => {
      ext.tabs.reload(tab.id);
      window.close();
    });
    return;
  }
  const { buttons, players, details } = answer;
  if (buttons) {
    show('found', `Found ${buttons} ${buttons === 1 ? 'post' : 'posts'} with a video here.`, 'Point at one: the button is in a corner of its video.');
  } else if (players) {
    show('missing', "There's a video here, but no save button.", 'X may be built differently than expected. Copy the details below and send them to the developer.');
    $('trouble').open = true;
  } else {
    show('none', 'No videos on this page yet.', 'It only works on posts with a video or GIF. Scroll to one and open this again.');
  }
  $('trouble').hidden = false;
  $('copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(details));
      $('copied').textContent = 'Copied';
    } catch {
      $('copied').textContent = "Couldn't copy";
    }
  });
}

look();
