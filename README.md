# X/Twitter Video Downloader

A Chrome and Firefox extension that saves the videos and GIFs of posts on X (Twitter) as an **MP4**, a **GIF** or an **MP3**, from a small button on the video.

It was called X/Twitter Media Downloader until version 1.3.3. That name lives on in its Firefox add-on ID, `x-twitter-media-downloader@nikma.xyz` (Mozilla never lets an ID change), and the website forwards the old page address, `/extensions/x-twitter-media-downloader/`, to the new one.

## Install

**From the website:** [nikma.xyz](https://nikma.xyz/extensions/x-twitter-video-downloader/) has the zip for Chrome and the add-on for Firefox (signed by Mozilla, but not listed on Firefox Add-ons), with the steps.

**Chrome, from this folder:** open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose this folder. Reload any open X tabs.

**Firefox (for trying out changes):** run `site\make-zip.ps1`, open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on** and choose `store\x-twitter-video-downloader-firefox.zip`. It stays until Firefox is closed.

After changing the files, click the reload icon on its card in `chrome://extensions`, then reload the X tab.

## Use

Point at a video in a post: a save icon appears in its top-left corner (or the corner chosen in the toolbar panel). It sits over the video rather than among X's buttons, because X rearranges its action rows to fit and a button there made them flicker. Click it and choose:

- **MP4**: **Original** is the largest that X has (X re-encodes every upload and doesn't keep the file itself), then **High** (when X has four sizes), **Medium** and **Low**. With fewer sizes there are fewer choices. Each shows its file size, from X's video server.
- The toolbar panel sets the button's corner of the video, whether it waits for the pointer (**On hover**, the default) or shows all the time (**Always**), and where files go (below). They're kept in the browser's sync storage (`settings.js`).
- **MP3**: the sound, at 192 kbps, with its size worked out from the length. Not offered for GIFs, which have none.
- **GIF**: up to 480 pixels wide, 600 high and 30 seconds long. Its size depends on the picture, so it isn't known before it's made.

It's there in X's full-screen viewer too (addresses ending in `/video/1`), where the menu opens on the video that's showing.

A ring around the icon shows the progress; click it to cancel. The file goes to the Downloads folder as `user-postid.mp4` and so on.

**Where files go** is on the **Save to** card in the toolbar panel: **Downloads** at first. In Chrome, **Change** opens a page that asks for a folder with the system's own picker, and files go straight there from then on, also after a restart. Chrome asks twice the first time: **Allow**, then **Allow on every visit** (it only offers the lasting permission the second time). It doesn't give out Desktop, Documents or Downloads themselves, but folders inside them are fine. If Chrome takes the permission back, or the folder is gone, files go to Downloads and both the page and the panel say so. Firefox has no such picker, so there **Change** names a folder inside Downloads. The arrow goes back to Downloads, and **Ask where to save each file** opens the browser's Save As every time. A post with several videos lists them all, and so does one that quotes a post with videos.

Click the toolbar icon to see whether it is running on the tab and found videos there. **Support the creator** opens the donate page on nikma.xyz (Ko-fi and crypto), **Visit creator website** opens nikma.xyz and **Contact the creator on X** opens @xnikma on X (all three are in `LINKS` in `popup.js`). Under **Something not working?**, **Copy details** copies how the page is built, as element names and counts only, for reporting a problem.

Only save videos you own or have permission to use.

## How it works

| File | What it does |
| --- | --- |
| `page.js` | Runs in X's own page and reads the video addresses out of the JSON that X loads anyway (both its layout since December 2026, `media_entities2`, and the older `extended_entities`). When X shows a post without loading it, it reads them from the page itself: the props React keeps for X's video player. |
| `content.js`, `content.css` | The button and the menu. |
| `background.js` | Checks each request and downloads the files. MP4s come straight from `video.twimg.com`. |
| `picked.js` | The folder the user picked in Chrome: keeps it, checks it and writes files in it. |
| `folder.html`, `folder.js`, `folder.css` | The page that asks for that folder (Chrome only; left out of the Firefox zip). |
| `convert.js`, `encode-worker.js` | Make MP3s and GIFs on this computer: in Chrome in an offscreen document (`offscreen.html`), in Firefox in the background page. |
| `popup.html`, `popup.js` | The toolbar panel. |
| `vendor/` | [gifenc](https://github.com/mattdesl/gifenc) 1.0.3 (MIT) and [@breezystack/lamejs](https://github.com/shijinyu/lamejs) 1.2.7, a JavaScript port of [LAME](https://lame.sourceforge.io) (LGPL-3.0), both unmodified apart from gifenc's source map line. |

If a post's video can't be found either way, the menu asks X's public embed service (`cdn.syndication.twimg.com`) for it, which only knows public posts (since December 2026 it refuses these requests). Nothing is sent anywhere else.

Limits: MP3s of videos up to 20 minutes, because the whole sound is held in memory. Live videos can't be saved.

## Download page

`site/` holds what [nikma.xyz](https://nikma.xyz/extensions/x-twitter-video-downloader/) shows for the extension: the demo video (`demo.mp4`, with `poster.webp` as its first frame), a smaller copy for the extensions overview (`card.mp4`), the logo (`icon.png`), a still picture (`screenshot.webp`, not used by the pages) and the download, `x-twitter-video-downloader.zip`. The website copies them with `npm run sync` (see `../extensions-site/README.md`). After changing the extension, rebuild the zips:

```powershell
powershell -ExecutionPolicy Bypass -File site\make-zip.ps1
```

It writes the website's zip (the files in a folder, for **Load unpacked** after unzipping) and `store\`'s zips for the Chrome Web Store and Firefox Add-ons.

The Firefox download, `site/x-twitter-video-downloader.xpi`, is the Firefox zip signed by Mozilla. For a new version, raise `version` in `manifest.json` (Mozilla signs each version once), rebuild the zips, then in `../extensions-site` run `npm run firefox -- x-twitter-video-downloader`, which has it signed and saves the `.xpi` here, and `npm run sync`. Firefox doesn't update it by itself: people install the new one from the website.

The zips and the `.xpi` are built files, so they aren't in git.

## If it breaks

X changes its page from time to time. If the button goes missing in the viewer, look at `viewerPlayer()` in `content.js`, which goes by the address and the largest video outside a post. Elsewhere, look at `identify()`, `videoSpot()` and the `article[data-testid="tweet"]` selector in `content.js`. If the menu finds no videos, look at `collect()` in `page.js`.

## License

MIT (see `LICENSE`), except for the libraries in `vendor/`, which have their own licenses.

Not affiliated with X Corp.
