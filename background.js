importScripts("lib/ytlounge.js");

const DEVICE_NAME = "YT Pair With Code";
const AUTH_STATE_KEY = "ytPairPhoneAuthState";
const ENABLE_LOGGING = false;

const logger = ENABLE_LOGGING
  ? console
  : {
      log: function () {},
      info: function () {},
      warn: function () {},
      error: function () {},
      debug: function () {},
    };

let api = null;
let subscribeLoopPromise = null;
let nowPlayingPollTimer = null;
let latestPlayback = {
  videoId: null,
  currentTime: 0,
  duration: 0,
  state: null,
  volume: 0,
  muted: false,
  adPlaying: false,
  adSkippable: false,
};

function safeRuntimeSendMessage(message) {
  try {
    chrome.runtime.sendMessage(message, () => {
      // Swallow "Receiving end does not exist" when popup/content listeners are not open.
      void chrome.runtime.lastError;
    });
  } catch (_error) {
    // Keep worker resilient if runtime messaging is temporarily unavailable.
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

function getStorage(key) {
  return new Promise((resolve) => {
    chrome.storage.local.get([key], (result) => {
      resolve(result[key]);
    });
  });
}

function setStorage(key, value) {
  return new Promise((resolve) => {
    chrome.storage.local.set({ [key]: value }, () => resolve());
  });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function safeScreenName() {
  try {
    return api && api.screenName ? api.screenName : null;
  } catch (_e) {
    return null;
  }
}

function safeScreenDeviceName() {
  try {
    return api && api.screenDeviceName ? api.screenDeviceName : null;
  } catch (_e) {
    return null;
  }
}

function getStatus() {
  const mdx =
    api && api.linked()
      ? {
          screenId: api.auth && api.auth.screenId ? api.auth.screenId : null,
          loungeToken: api.auth && api.auth.loungeIdToken ? api.auth.loungeIdToken : null,
          loungeTokenRefreshIntervalMs: 3600000,
        }
      : {
          screenId: null,
          loungeToken: null,
          loungeTokenRefreshIntervalMs: 3600000,
        };

  if (!api) {
    return {
      initialized: false,
      paired: false,
      linked: false,
      connected: false,
      screenName: null,
      screenDeviceName: null,
      playback: latestPlayback,
      mdx,
    };
  }

  return {
    initialized: true,
    paired: api.paired(),
    linked: api.linked(),
    connected: api.connected(),
    screenName: safeScreenName(),
    screenDeviceName: safeScreenDeviceName(),
    playback: latestPlayback,
    mdx,
  };
}

function broadcastStatus() {
  safeRuntimeSendMessage({
    source: "yt-pair-phone",
    type: "status",
    status: getStatus(),
  });
}

async function saveAuthState() {
  if (!api) {
    return;
  }
  await setStorage(AUTH_STATE_KEY, api.storeAuthState());
}

async function ensureApi() {
  if (api) {
    return;
  }

  api = new YtLounge.YtLoungeApi(DEVICE_NAME, {
    eventListener: {
      playback_state_changed: (event) => {
        latestPlayback.currentTime = Number(event.currentTime || 0);
        latestPlayback.duration = Number(event.duration || 0);
        latestPlayback.state = event.state;
        safeRuntimeSendMessage({
          source: "yt-pair-phone",
          type: "event",
          eventName: "playback_state_changed",
          event,
        });
      },
      now_playing_changed: (event) => {
        latestPlayback.videoId = event.videoId || latestPlayback.videoId;
        latestPlayback.currentTime = Number(event.currentTime || 0);
        latestPlayback.duration = Number(event.duration || 0);
        latestPlayback.state = event.state;
        safeRuntimeSendMessage({
          source: "yt-pair-phone",
          type: "event",
          eventName: "now_playing_changed",
          event,
        });
      },
      volume_changed: (event) => {
        latestPlayback.volume = Number(event.volume || 0);
        latestPlayback.muted = Boolean(event.muted);
        safeRuntimeSendMessage({
          source: "yt-pair-phone",
          type: "event",
          eventName: "volume_changed",
          event,
        });
      },
      ad_playing_changed: async (event) => {
        latestPlayback.adPlaying = true;
        latestPlayback.adSkippable = Boolean(event.isSkippable || event.isSkipEnabled);
        safeRuntimeSendMessage({
          source: "yt-pair-phone",
          type: "event",
          eventName: "ad_playing_changed",
          event,
        });
        if (latestPlayback.adSkippable && api && api.connected()) {
          try {
            await api.skipAd();
          } catch (_error) {
            // Best effort.
          }
        }
      },
      ad_state_changed: (event) => {
        latestPlayback.adPlaying = Number(event.adState || 0) > 0;
      },
      disconnected: async (event) => {
        safeRuntimeSendMessage({
          source: "yt-pair-phone",
          type: "event",
          eventName: "disconnected",
          event,
        });
        await saveAuthState();
        broadcastStatus();
      },
    },
    logger,
  });

  const authState = await getStorage(AUTH_STATE_KEY);
  if (authState) {
    api.loadAuthState(authState);
  }
}

function ensureSubscribeLoop() {
  if (!api || !api.connected() || subscribeLoopPromise) {
    return;
  }

  subscribeLoopPromise = (async () => {
    while (api && api.connected()) {
      try {
        await api.subscribe();
      } catch (error) {
        if (error && error.name === "AbortError") {
          break;
        }
        await wait(1200);
      }
    }
  })().finally(() => {
    subscribeLoopPromise = null;
    if (nowPlayingPollTimer) {
      clearInterval(nowPlayingPollTimer);
      nowPlayingPollTimer = null;
    }
    broadcastStatus();
  });

  if (!nowPlayingPollTimer) {
    nowPlayingPollTimer = setInterval(async () => {
      if (!api || !api.connected()) {
        return;
      }
      try {
        await api.getNowPlaying();
      } catch (_error) {
        // Best effort.
      }
    }, 1500);
  }
}

async function runAction(message) {
  await ensureApi();
  if (ENABLE_LOGGING) {
    logger.log("[yt-pair-bg] action", message && message.action ? message.action : "unknown");
  }

  switch (message.action) {
    case "getStatus":
      return { ok: true, status: getStatus() };

    case "pair":
      if (!message.pairingCode) {
        throw new Error("pairingCode is required");
      }
      if (ENABLE_LOGGING) {
        logger.log("[yt-pair-bg] pairing code length", String(message.pairingCode).trim().length);
      }
      await api.pair(message.pairingCode.trim());
      await saveAuthState();
      return { ok: true, status: getStatus() };

    case "refreshAuth":
      await api.refreshAuth();
      await saveAuthState();
      return { ok: true, status: getStatus() };

    case "exportAuthState":
      return {
        ok: true,
        authState: api.storeAuthState(),
        screenName: safeScreenName(),
        status: getStatus(),
      };

    case "loadAuthState":
      if (!message.authState || typeof message.authState !== "object") {
        throw new Error("authState is required");
      }
      api.loadAuthState(message.authState);
      await saveAuthState();
      return { ok: true, status: getStatus() };

    case "connect":
      await api.connect();
      ensureSubscribeLoop();
      await api.getNowPlaying().catch(() => {});
      return { ok: true, status: getStatus() };

    case "disconnect":
      await api.disconnect();
      await saveAuthState();
      return { ok: true, status: getStatus() };

    case "play":
      await api.play();
      return { ok: true, status: getStatus() };

    case "pause":
      await api.pause();
      return { ok: true, status: getStatus() };

    case "next":
      await api.next();
      return { ok: true, status: getStatus() };

    case "previous":
      await api.previous();
      return { ok: true, status: getStatus() };

    case "playVideo":
      if (!message.videoId) {
        throw new Error("videoId is required");
      }
      await api.playVideo(message.videoId.trim());
      return { ok: true, status: getStatus() };

    case "seekTo":
      await api.seekTo(Number(message.timeSeconds || 0));
      return { ok: true, status: getStatus() };

    case "setVolume":
      await api.setVolume(Number(message.volume || 0));
      return { ok: true, status: getStatus() };

    case "skipAd":
      await api.skipAd();
      return { ok: true, status: getStatus() };

    default:
      throw new Error("Unknown action: " + message.action);
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.target !== "yt-pair-phone-background") {
    return;
  }

  runAction(message)
    .then((result) => {
      if (ENABLE_LOGGING) {
        logger.log("[yt-pair-bg] action success", message.action);
      }
      broadcastStatus();
      sendResponse(result);
    })
    .catch((error) => {
      if (ENABLE_LOGGING) {
        logger.error("[yt-pair-bg] action failed", message.action, error);
      }
      sendResponse({ ok: false, error: serializeError(error), status: getStatus() });
    });

  return true;
});

ensureApi().then(() => {
  broadcastStatus();
});
