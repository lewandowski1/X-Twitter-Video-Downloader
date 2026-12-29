// The settings, chosen in the toolbar panel (popup.js) and used on X (content.js) and when saving
// (background.js). They're kept in the browser's sync storage, so they follow the browser's own sync
// between the user's devices.
(() => {
  const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
  const SHOW = ['hover', 'always']; // only while the pointer is on the video, or all the time
  // Where files go: the Downloads folder, a folder in it, or wherever the user says each time (the
  // browser's Save As). In Chrome the user can also pick any folder (picked.js); that one is kept on
  // this device, in storage.local's `picked`, and goes before the first two.
  const SAVE = ['downloads', 'folder', 'ask'];
  const FOLDER = 'X Videos';

  // A folder name that every system accepts: no slashes or other reserved characters, no dot or space
  // at either end, and none of the names Windows keeps for devices.
  function cleanFolder(text) {
    const name = String(text ?? '')
      .normalize('NFC')
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
      .replace(/\s+/g, ' ')
      .replace(/^[\s.]+|[\s.]+$/g, '')
      .slice(0, 60)
      .replace(/[\s.]+$/, '');
    return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name) ? '' : name;
  }

  globalThis.PMS_SETTINGS = {
    KEY: 'settings',
    CORNERS,
    SHOW,
    SAVE,
    FOLDER,
    cleanFolder,
    normalize: (saved) => ({
      corner: CORNERS.includes(saved?.corner) ? saved.corner : 'top-left',
      show: SHOW.includes(saved?.show) ? saved.show : 'hover',
      save: SAVE.includes(saved?.save) ? saved.save : 'downloads',
      folder: cleanFolder(saved?.folder) || FOLDER,
    }),
  };
})();
