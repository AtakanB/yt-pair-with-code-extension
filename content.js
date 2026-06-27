const ENABLE_LOGGING = false;
const DEVICES_KEY = "ytPairPhoneDevices";

let castBridgeInjected = false;
let lastCastBridgeStateJson = "";
let remoteStatus = {
  initialized: false,
  paired: false,
  linked: false,
  connected: false,
  screenName: null,
  screenDeviceName: null,
  playback: {
    videoId: null,
    currentTime: 0,
    duration: 0,
    state: null,
    volume: 0,
    muted: false,
    adPlaying: false,
    adSkippable: false,
  },
  mdx: {
    screenId: null,
    loungeToken: null,
    loungeTokenRefreshIntervalMs: 3600000,
  },
};

function bridgeLog() {
  if (!ENABLE_LOGGING) {
    return;
  }
  try {
    const args = Array.from(arguments);
    args.unshift("[yt-pair-phone-bridge]");
    console.log.apply(console, args);
  } catch (_error) {
    // Ignore console errors.
  }
}

function serializeError(error) {
  if (!error) {
    return { name: "Error", message: "Unknown error" };
  }
  return {
    name: error.name || "Error",
    message: error.message || String(error),
    stack: error.stack || "",
  };
}

function storageGet(keys) {
  return new Promise((resolve) => {
    chrome.storage.local.get(keys, (result) => resolve(result || {}));
  });
}

async function hasSavedDevices() {
  const data = await storageGet([DEVICES_KEY]);
  return Array.isArray(data[DEVICES_KEY]) && data[DEVICES_KEY].length > 0;
}

function backgroundAction(action, payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(
      {
        target: "yt-pair-phone-background",
        action,
        ...(payload || {}),
      },
      (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve(response);
      }
    );
  });
}

async function refreshRemoteStatus() {
  const response = await backgroundAction("getStatus");
  if (!response || !response.ok) {
    throw new Error(response && response.error ? response.error.message : "Unknown error");
  }
  if (response.status) {
    remoteStatus = Object.assign({}, remoteStatus, response.status);
  }
}

function getStatus() {
  return {
    initialized: Boolean(remoteStatus.initialized),
    paired: Boolean(remoteStatus.paired),
    linked: Boolean(remoteStatus.linked),
    connected: Boolean(remoteStatus.connected),
    screenName: remoteStatus.screenName || null,
    screenDeviceName: remoteStatus.screenDeviceName || null,
    castBridgeInjected,
    playback: remoteStatus.playback || null,
    mdx: remoteStatus.mdx || null,
    url: location.href,
  };
}

function dispatchCastBridgeState() {
  const status = getStatus();
  const receiverName = status.screenName || status.screenDeviceName || "YT Pair With Code";
  const receiverId = status.screenName
    ? "ytpairphone-" + String(status.screenName).toLowerCase().replace(/[^a-z0-9_-]+/g, "-")
    : "ytpairphone-screen";

  const detail = {
    available: true,
    connected: Boolean(status.connected),
    receiverName,
    receiverId,
    playback: status.playback || null,
    mdx: status.mdx || null,
  };

  const nextJson = JSON.stringify(detail);
  if (nextJson === lastCastBridgeStateJson) {
    return;
  }
  lastCastBridgeStateJson = nextJson;

  window.dispatchEvent(
    new CustomEvent("yt-pair-phone-cast-state", {
      detail,
    })
  );
}

function broadcastStatus() {
  chrome.runtime.sendMessage(
    { source: "yt-pair-phone", type: "status", status: getStatus() },
    () => { void chrome.runtime.lastError; }
  );
  dispatchCastBridgeState();
}

async function ensureCastBridge() {
  if (!(await hasSavedDevices())) {
    return;
  }

  if (window.top !== window) {
    return;
  }

  if (
    location.href === "about:blank" ||
    !/^https?:\/\//.test(location.href) ||
    !location.hostname.includes("youtube.com")
  ) {
    return;
  }

  if (castBridgeInjected) {
    return;
  }

  const styleId = "yt-pair-phone-cast-force-style";
  if (!document.getElementById(styleId)) {
    const style = document.createElement("style");
    style.id = styleId;
    style.textContent = [
      "button.ytp-cast-button, .ytp-cast-button {",
      "  display: inline-flex !important;",
      "  visibility: visible !important;",
      "  opacity: 1 !important;",
      "}",
      ".ytp-cast-button[hidden] {",
      "  display: inline-flex !important;",
      "}",
    ].join("\n");
    (document.head || document.documentElement).appendChild(style);
  }

  try {
    const script = document.createElement("script");
    script.src = chrome.runtime.getURL("injected/youtube-cast-bridge.js");
    script.dataset.ytPairPhone = "1";
    script.onload = () => {
      script.remove();
      bridgeLog("cast bridge loaded");
    };
    (document.head || document.documentElement).appendChild(script);
  } catch (_error) {
    return;
  }

  castBridgeInjected = true;
  dispatchCastBridgeState();
}

function setupBridgeEvents() {
  window.addEventListener("yt-pair-phone-cast-command", async (event) => {
    const detail = event && event.detail ? event.detail : {};
    const type = detail.type;
    const data = detail.data || {};
    if (!type) {
      return;
    }

    try {
      if (type === "play") {
        await backgroundAction("play");
      } else if (type === "pause") {
        await backgroundAction("pause");
      } else if (type === "next") {
        await backgroundAction("next");
      } else if (type === "previous") {
        await backgroundAction("previous");
      } else if (type === "skipAd") {
        await backgroundAction("skipAd");
      } else if (type === "seekTo") {
        await backgroundAction("seekTo", { timeSeconds: Number(data.newTime || data.time || 0) });
      } else if (type === "setVolume") {
        await backgroundAction("setVolume", { volume: Number(data.volume || 0) });
      } else if (type === "setPlaylist" || type === "playVideo") {
        if (data.videoId) {
          await backgroundAction("playVideo", { videoId: String(data.videoId) });
        }
      } else if (type === "getNowPlaying") {
        await backgroundAction("getStatus");
      }

      await refreshRemoteStatus().catch(() => {});
      dispatchCastBridgeState();
    } catch (_error) {
      // Keep bridge resilient; injected side can continue without hard-failing.
    }
  });

  window.addEventListener("yt-pair-phone-cast-request-status", async (event) => {
    const detail = event && event.detail ? event.detail : {};
    const requestId = detail.requestId;
    if (!requestId) {
      return;
    }

    try {
      await refreshRemoteStatus();
    } catch (_error) {
      // Best effort.
    }

    window.dispatchEvent(
      new CustomEvent("yt-pair-phone-cast-status-response", {
        detail: {
          requestId,
          status: getStatus(),
        },
      })
    );
  });
}

async function runAction(message) {
  await ensureCastBridge();

  if (message.action === "getStatus") {
    await refreshRemoteStatus().catch(() => {});
    return { ok: true, status: getStatus() };
  }

  if (message.action === "forceCastUi") {
    return { ok: true, status: getStatus() };
  }

  const response = await backgroundAction(message.action, message);
  if (!response || !response.ok) {
    throw new Error(response && response.error ? response.error.message : "Unknown error");
  }
  if (response.status) {
    remoteStatus = Object.assign({}, remoteStatus, response.status);
  }
  return {
    ok: true,
    status: getStatus(),
    authState: response.authState,
    screenName: response.screenName,
  };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message && message.source === "yt-pair-phone" && message.type === "status" && message.status) {
    remoteStatus = Object.assign({}, remoteStatus, message.status);
    dispatchCastBridgeState();
    return;
  }

  if (!message || message.target !== "yt-pair-phone-content") {
    return;
  }

  runAction(message)
    .then((result) => {
      if (message.action !== "getStatus") {
        broadcastStatus();
      }
      sendResponse(result);
    })
    .catch((error) => {
      sendResponse({ ok: false, error: serializeError(error), status: getStatus() });
    });

  return true;
});

(async function init() {
  await refreshRemoteStatus().catch(() => {});
  await ensureCastBridge();
  setupBridgeEvents();
  broadcastStatus();
})();
