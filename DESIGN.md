## File structure

```
chrome-extension-yt-pair-phone/
├── manifest.json                  – Extension manifest (MV3)
├── background.js                  – Service worker: lounge API, pairing, auth, playback state
├── content.js                     – YouTube tab bridge: injects cast shim, relays commands
├── popup.html / popup.js          – Popup UI: device list and pairing modal
├── popup.css                      – Popup styles
├── injected/
│   └── youtube-cast-bridge.js    – Page-world script: mocks chrome.cast for YouTube player
├── lib/
│   └── ytlounge.js               – Browser-compatible YouTube Lounge API client
└── _locales/
    └── en/
        └── messages.json         – Localised strings
```

---

## Architecture

```
┌────────────┐   chrome.runtime.sendMessage   ┌──────────────────┐
│  popup.js  │ ──────────────────────────────▶ │  background.js   │
│            │ ◀────────────────────────────── │  (YtLoungeApi)   │
└────────────┘                                 └──────────────────┘
                                                       ▲ ▼
┌────────────┐   chrome.runtime.sendMessage   ┌──────────────────┐
│ content.js │ ──────────────────────────────▶ │  background.js   │
│ (yt tab)   │ ◀────────────────────────────── │                  │
└─────┬──────┘                                 └──────────────────┘
      │ CustomEvent (window)
      ▼
┌─────────────────────────────┐
│ youtube-cast-bridge.js      │
│ (page world, mocks cast API)│
└─────────────────────────────┘
```

- **background.js** owns the single `YtLoungeApi` instance and all lounge network calls. Auth state is persisted in `chrome.storage.local`.
- **content.js** runs in the YouTube tab, injects the bridge script into the page world, and proxies cast events to the background worker.
- **youtube-cast-bridge.js** runs in the page world (not extension context) and makes `chrome.cast` available so YouTube's own player code treats the session as a cast device.
- **popup.js** talks directly to the background for pairing/auth actions, and to the content script for tab-specific actions.

---

## Permissions

| Permission | Reason |
|---|---|
| `storage` | Persist paired device auth state and device list |
| `tabs` | Read the active tab URL to detect YouTube pages |
| `scripting` | Inject content script if not yet running in the YouTube tab |
| `host_permissions` (youtube.com, music.youtube.com) | Run content script and make lounge API calls |
