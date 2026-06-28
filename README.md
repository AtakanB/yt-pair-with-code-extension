# YT Pair With Code

A Chrome extension that pairs your browser with a YouTube TV device using a pairing code, so the YouTube Cast button appears and you can control playback as if you were casting.

[![available in the chrome web store](https://developer.chrome.com/static/docs/webstore/branding/image/HRs9MPufa1J1h5glNhut.png)](https://chromewebstore.google.com/detail/yt-pair-with-code/eeehkcjnlggagaiflkjbbimcapcdcnjd)

---

## How it works

YouTube TV exposes a lounge API where any client can join a screen session using a short pairing code shown on the TV. This extension:

1. Lets you save one or more TV devices by pairing code.
2. Injects a Cast API shim into youtube.com so the native Cast button appears in the player.
3. Routes cast commands (play, pause, seek, volume, skip ad, etc.) from YouTube's player UI to the paired TV via the lounge API.

---

## Install (unpacked)

1. Open Chrome and go to `chrome://extensions`.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the `chrome-extension-yt-pair-phone` folder.

---

## Usage

1. On your TV, open YouTube and go to **Settings → Watch on TV → Enter TV Code**. Note the 12-character pairing code.
2. In your browser, open a YouTube tab (`youtube.com`).
3. Click the extension icon in the toolbar to open the popup.
4. Click **Add device** and enter the 12-character code from your TV.
5. The Cast button will appear in the YouTube player. Click it to start a cast session — playback controls will now also control your TV.

> The popup only works when a YouTube tab is active. If you open it on a non-YouTube page, a message is shown instead.

---

## License

This project is licensed under the **GNU General Public License v3.0**.

The lounge API client (`lib/ytlounge.js`) is derived from [pyytlounge](https://github.com/FabioGNR/pyytlounge) by [FabioGNR](https://github.com/FabioGNR), which is also released under the GPL v3. In accordance with the GPL, this project is distributed under the same license.

See the full license text at <https://www.gnu.org/licenses/gpl-3.0.html>.
