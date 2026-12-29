// The page behind "Change" in the toolbar panel: asks for a folder (Chrome only). The panel can't ask
// itself, because it closes when the folder picker opens.
//
// Chrome gives a folder's permission until the extension's last page closes, and offers "Allow on every
// visit" only when it's asked for a second time after that. So this page comes in two steps, each in a
// tab of its own: background.js closes the tab, sees whether the permission lasted, and opens the
// second step if it didn't. After the first folder it lasts right away.
import { askAllowed, askFolder, getHandle, putHandle } from './picked.js';

const $ = (id) => document.getElementById(id);
const query = new URLSearchParams(location.search);
const step = query.get('step') === '2' ? 2 : 1;

const bold = (text) => Object.assign(document.createElement('b'), { textContent: text });
const next = await getHandle('next').catch(() => null);

if (step === 1 || !next) {
  $('title').textContent = 'Where should your videos go?';
  $('text').append('Pick any folder. When Chrome asks whether the extension can save there, click ', bold('Allow'), '.');
  $('go').textContent = 'Choose a folder';
  $('note').textContent = 'Chrome doesn’t give out Desktop, Documents or Downloads themselves. A folder inside them is fine.';
} else {
  $('step').textContent = query.has('again') ? 'That was only for now' : 'One last click';
  $('title').textContent = `Keep saving to “${next.name}”`;
  $('text').append('Chrome forgets the folder unless you allow it for good. Click Continue, then ', bold('Allow on every visit'), '.');
  $('go').textContent = 'Continue';
  // After a "Don't allow", Chrome leaves the lasting choice out once.
  $('note').textContent = 'If Chrome only shows Allow, click that, and this page comes back once more.';
}

$('go').addEventListener('click', async () => {
  $('go').disabled = true;
  try {
    if (step === 1 || !next) {
      await putHandle('next', await askFolder());
    } else if (!(await askAllowed(next))) {
      $('note').textContent = 'Chrome wasn’t allowed to. Click Continue to be asked again, or close this tab to leave things as they were.';
      return;
    }
    // background.js closes this tab and goes on from there.
    await chrome.runtime.sendMessage({ type: 'folder-given', from: Number(query.get('from')) || null, asked: step === 2 });
  } catch (err) {
    // Closing the picker, or "Don't allow", isn't a fault.
    $('note').textContent = err?.name === 'AbortError' ? 'No folder was chosen. Files still go where they went before.' : `That didn’t work: ${err?.message ?? err}`;
  } finally {
    $('go').disabled = false;
  }
});
$('go').focus();
