(function () {
  if (window.__ytPairPhoneCastBridgeInstalled) {
    return;
  }
  window.__ytPairPhoneCastBridgeInstalled = true;
  var ENABLE_LOGGING = false;

  var castState = {
    available: true,
    connected: false,
    receiverName: "YT Pair With Code",
    receiverId: "ytpairphone-screen",
    playback: null,
    mdx: {
      screenId: null,
      loungeToken: null,
      loungeTokenRefreshIntervalMs: 3600000,
    },
  };
  var availabilityListeners = [];
  var sessionListeners = [];
  var currentSession = null;
  var lastAvailability = null;
  var lastSessionAlive = null;
  var gCastApiSignaled = false;
  var castButtonTickTimer = null;
  var lastCastLogMessage = "";
  var lastCastLogAt = 0;

  function debugLog() {
    if (!ENABLE_LOGGING) {
      return;
    }
    try {
      var args = Array.prototype.slice.call(arguments);
      args.unshift("[yt-pair-phone-cast]");
      console.log.apply(console, args);
    } catch (_e) {}
  }

  function signalGCastApiAvailableOnce() {
    if (gCastApiSignaled) {
      return;
    }
    if (typeof window.__onGCastApiAvailable !== "function") {
      return;
    }
    try {
      window.__onGCastApiAvailable(true);
      gCastApiSignaled = true;
      debugLog("signaled __onGCastApiAvailable(true)");
    } catch (_e) {}
  }

  function hookGCastCallbackAssignment() {
    var current = window.__onGCastApiAvailable;
    try {
      Object.defineProperty(window, "__onGCastApiAvailable", {
        configurable: true,
        enumerable: false,
        get: function () {
          return current;
        },
        set: function (fn) {
          current = fn;
          signalGCastApiAvailableOnce();
        },
      });
    } catch (_e) {
      // Ignore if property cannot be redefined; polling below still handles late assignment.
    }
  }

  function notifyAvailability() {
    var availability = castState.available ? "available" : "unavailable";
    if (availability === lastAvailability) {
      return;
    }
    lastAvailability = availability;
    debugLog("availability", availability);
    for (var i = 0; i < availabilityListeners.length; i += 1) {
      try {
        availabilityListeners[i](availability);
      } catch (_e) {}
    }
  }

  function notifySession(isAlive) {
    if (isAlive === lastSessionAlive) {
      return;
    }
    lastSessionAlive = isAlive;
    debugLog("session-alive", isAlive);
    for (var i = 0; i < sessionListeners.length; i += 1) {
      try {
        sessionListeners[i](isAlive);
      } catch (_e) {}
    }
  }

  function createReceiver() {
    return {
      receiverType: "cast",
      friendlyName: castState.receiverName,
      label: castState.receiverName,
      receiverId: castState.receiverId,
      capabilities: ["video_out", "audio_out"],
      volume: { level: 1, muted: false },
      isActiveInput: !!castState.connected,
      displayStatus: null,
      ipAddress: "127.0.0.1",
    };
  }

  function createSession() {
    var updateListeners = [];
    var messageListeners = [];
    var mediaListeners = [];

    function parseMessagePayload(message) {
      if (typeof message === "string") {
        try {
          return JSON.parse(message);
        } catch (_e) {
          return { type: "unknown", data: { raw: message } };
        }
      }
      if (message && typeof message === "object") {
        return message;
      }
      return { type: "unknown", data: {} };
    }

    function emitMessage(namespace, payload) {
      var text = typeof payload === "string" ? payload : JSON.stringify(payload);
      for (var i = 0; i < messageListeners.length; i += 1) {
        var entry = messageListeners[i];
        if (entry.namespace !== namespace) {
          continue;
        }
        try {
          entry.listener(namespace, text);
        } catch (_e) {}
      }
    }

    function dispatchBridgeCommand(type, data) {
      window.dispatchEvent(
        new CustomEvent("yt-pair-phone-cast-command", {
          detail: {
            type: type,
            data: data || {},
          },
        })
      );
    }

    function replyMdx(namespace, payload) {
      setTimeout(function () {
        emitMessage(namespace, payload);
      }, 30);
    }

    function requestFreshStatusFromBridge(timeoutMs) {
      return new Promise(function (resolve) {
        var requestId = "cast-status-" + Date.now() + "-" + Math.random().toString(36).slice(2);
        var settled = false;
        var timeout = null;

        function cleanup() {
          window.removeEventListener("yt-pair-phone-cast-status-response", onResponse);
          if (timeout) {
            clearTimeout(timeout);
          }
        }

        function done(status) {
          if (settled) {
            return;
          }
          settled = true;
          cleanup();
          resolve(status || null);
        }

        function onResponse(event) {
          var detail = event && event.detail ? event.detail : {};
          if (detail.requestId !== requestId) {
            return;
          }
          done(detail.status || null);
        }

        window.addEventListener("yt-pair-phone-cast-status-response", onResponse);

        timeout = setTimeout(function () {
          done(null);
        }, Number(timeoutMs || 350));

        window.dispatchEvent(
          new CustomEvent("yt-pair-phone-cast-request-status", {
            detail: { requestId: requestId },
          })
        );
      });
    }

    var session = {
      sessionId: "ytpairphone-session",
      status: castState.connected ? "connected" : "disconnected",
      receiver: createReceiver(),
      media: [],
      namespaces: [],
      transportId: "ytpairphone-transport",
      addUpdateListener: function (listener) {
        if (typeof listener === "function") {
          updateListeners.push(listener);
        }
      },
      removeUpdateListener: function (listener) {
        var idx = updateListeners.indexOf(listener);
        if (idx >= 0) {
          updateListeners.splice(idx, 1);
        }
      },
      addMessageListener: function (namespace, listener) {
        if (typeof listener === "function") {
          messageListeners.push({ namespace: namespace, listener: listener });
        }
      },
      removeMessageListener: function (namespace, listener) {
        messageListeners = messageListeners.filter(function (entry) {
          return !(entry.namespace === namespace && entry.listener === listener);
        });
      },
      addMediaListener: function (listener) {
        if (typeof listener === "function") {
          mediaListeners.push(listener);
        }
      },
      removeMediaListener: function (listener) {
        var idx = mediaListeners.indexOf(listener);
        if (idx >= 0) {
          mediaListeners.splice(idx, 1);
        }
      },
      sendMessage: function (namespace, message, success, _error) {
        var parsed = parseMessagePayload(message);
        var messageType = parsed && parsed.type ? parsed.type : null;

        if (namespace === "urn:x-cast:com.google.youtube.mdx") {
          if (messageType === "getMdxSessionStatus" || messageType === "getLoungeToken") {
            requestFreshStatusFromBridge(500).then(function (freshStatus) {
              var freshMdx =
                freshStatus && freshStatus.mdx && typeof freshStatus.mdx === "object"
                  ? freshStatus.mdx
                  : null;
              if (freshMdx) {
                castState.mdx = freshMdx;
              }

              var mdx = castState.mdx || {};
              if (messageType === "getMdxSessionStatus") {
                replyMdx(namespace, {
                  type: "mdxSessionStatus",
                  data: {
                    screenId: mdx.screenId || "",
                    loungeToken: mdx.loungeToken || "",
                    loungeTokenRefreshIntervalMs: Number(mdx.loungeTokenRefreshIntervalMs || 3600000),
                  },
                });
              } else {
                replyMdx(namespace, {
                  type: "loungeToken",
                  data: {
                    loungeToken: mdx.loungeToken || "",
                    loungeTokenRefreshIntervalMs: Number(mdx.loungeTokenRefreshIntervalMs || 3600000),
                  },
                });
              }
            });
          } else {
            dispatchBridgeCommand(messageType || "mdxMessage", parsed && parsed.data ? parsed.data : {});
          }
        } else {
          dispatchBridgeCommand(messageType || "castMessage", parsed && parsed.data ? parsed.data : {});
        }

        if (typeof success === "function") {
          success();
        }
      },
      stop: function (success, _error) {
        castState.connected = false;
        session.status = "stopped";
        session.receiver = createReceiver();
        notifySession(false);
        for (var i = 0; i < updateListeners.length; i += 1) {
          try {
            updateListeners[i](false);
          } catch (_e) {}
        }
        if (typeof success === "function") {
          success();
        }
      },
      leave: function (success, _error) {
        if (typeof success === "function") {
          success();
        }
      },
    };

    session.media = buildSessionMedia();

    return session;
  }

  function mapPlaybackState(stateValue) {
    if (stateValue === 1 || stateValue === 3) {
      return "PLAYING";
    }
    if (stateValue === 2 || stateValue === 0 || stateValue === -1) {
      return "PAUSED";
    }
    return "IDLE";
  }

  function buildSessionMedia() {
    var playback = castState.playback || {};
    if (!playback.videoId) {
      return [];
    }

    return [
      {
        mediaSessionId: 1,
        currentItemId: 0,
        playerState: mapPlaybackState(playback.state),
        currentTime: Number(playback.currentTime || 0),
        supportedMediaCommands: 0,
        volume: {
          level: Math.max(0, Math.min(1, Number(playback.volume || 0) / 100)),
          muted: Boolean(playback.muted),
        },
        media: {
          contentId: String(playback.videoId),
          streamType: "BUFFERED",
          contentType: "video/mp4",
          metadata: {
            metadataType: 0,
            title: "YouTube",
            subtitle: String(playback.videoId),
          },
          duration: Number(playback.duration || 0),
        },
      },
    ];
  }

  function installCastApiShim() {
    if (!window.chrome) {
      window.chrome = {};
    }
    var cast = {
      isAvailable: true,
      ReceiverAvailability: { AVAILABLE: "available", UNAVAILABLE: "unavailable" },
      ReceiverType: { CAST: "cast", DIAL: "dial", CUSTOM: "custom", HANGOUT: "hangout" },
      ReceiverAction: { CAST: "cast", STOP: "stop" },
      AutoJoinPolicy: {
        TAB_AND_ORIGIN_SCOPED: "tab_and_origin_scoped",
        ORIGIN_SCOPED: "origin_scoped",
        PAGE_SCOPED: "page_scoped",
      },
      DefaultActionPolicy: { CREATE_SESSION: "create_session", CAST_THIS_TAB: "cast_this_tab" },
      Capability: {
        AUDIO_IN: "audio_in",
        AUDIO_OUT: "audio_out",
        VIDEO_IN: "video_in",
        VIDEO_OUT: "video_out",
      },
      ErrorCode: {
        CANCEL: "cancel",
        TIMEOUT: "timeout",
        API_NOT_INITIALIZED: "api_not_initialized",
        INVALID_PARAMETER: "invalid_parameter",
        EXTENSION_NOT_COMPATIBLE: "extension_not_compatible",
        EXTENSION_MISSING: "extension_missing",
        RECEIVER_UNAVAILABLE: "receiver_unavailable",
        SESSION_ERROR: "session_error",
        CHANNEL_ERROR: "channel_error",
        LOAD_MEDIA_FAILED: "load_media_failed",
      },
      SessionStatus: { CONNECTED: "connected", DISCONNECTED: "disconnected", STOPPED: "stopped" },
      timeout: { requestSession: 60000 },
      VERSION: [1, 2],
      ApiConfig: function (
        sessionRequest,
        sessionListener,
        receiverListener,
        autoJoinPolicy,
        defaultActionPolicy
      ) {
        this.sessionRequest = sessionRequest;
        this.sessionListener = sessionListener;
        this.receiverListener = receiverListener;
        this.autoJoinPolicy = autoJoinPolicy;
        this.defaultActionPolicy = defaultActionPolicy;
        this.customDialLaunchCallback = null;
      },
      SessionRequest: function (appId, capabilities) {
        this.appId = appId;
        this.capabilities = capabilities || [];
        this.dialRequest = null;
        this.androidReceiverCompatible = false;
      },
      DialRequest: function (appName) {
        this.appName = appName;
      },
      Receiver: function (label, friendlyName, capabilities, volume) {
        this.label = label;
        this.friendlyName = friendlyName;
        this.capabilities = capabilities || [];
        this.volume = volume || null;
        this.receiverType = "cast";
        this.displayStatus = null;
      },
      ReceiverDisplayStatus: function (statusText, appImages) {
        this.statusText = statusText;
        this.appImages = appImages;
        this.showStop = false;
      },
    };

    cast.initialize = function (apiConfig, successCallback, _errorCallback) {
      // YouTube may call initialize multiple times; keep only the latest listeners.
      availabilityListeners = [];
      sessionListeners = [];
      debugLog("cast.initialize called");

      if (apiConfig && typeof apiConfig.receiverListener === "function") {
        availabilityListeners.push(apiConfig.receiverListener);
        window._castReceiverListener = apiConfig.receiverListener;
      }
      if (apiConfig && typeof apiConfig.sessionListener === "function") {
        sessionListeners.push(apiConfig.sessionListener);
        window._castSessionListener = apiConfig.sessionListener;
      }
      window._castCustomDialCallback =
        apiConfig && typeof apiConfig.customDialLaunchCallback === "function"
          ? apiConfig.customDialLaunchCallback
          : null;

      notifyAvailability();
      if (currentSession && typeof apiConfig.sessionListener === "function") {
        try {
          apiConfig.sessionListener(currentSession);
        } catch (_e) {}
      }

      if (typeof successCallback === "function") {
        successCallback();
      }

      signalGCastApiAvailableOnce();
    };

    cast.requestSession = function (successCallback, errorCallback) {
      debugLog("cast.requestSession called", { available: castState.available });
      if (!castState.available) {
        if (typeof errorCallback === "function") {
          errorCallback({ code: cast.ErrorCode.RECEIVER_UNAVAILABLE });
        }
        return;
      }

      castState.connected = true;
      if (!currentSession) {
        currentSession = createSession();
      }
      currentSession.receiver = createReceiver();
      currentSession.media = buildSessionMedia();
      notifySession(true);

      if (typeof window._castSessionListener === "function") {
        try {
          window._castSessionListener(currentSession);
        } catch (_e) {}
      }

      if (typeof successCallback === "function") {
        successCallback(currentSession);
      }
    };

    cast.setCustomReceivers = function (_receivers, onSuccess, _onError) {
      if (typeof onSuccess === "function") {
        onSuccess();
      }
    };

    cast.setReceiverDisplayStatus = function (_receiver, onSuccess, _onError) {
      if (typeof onSuccess === "function") {
        onSuccess();
      }
    };

    cast.addReceiverActionListener = function (listener) {
      window._castReceiverActionListener = listener;
    };

    cast.removeReceiverActionListener = function (_listener) {
      window._castReceiverActionListener = null;
    };

    cast.logMessage = function (msg) {
      if (!ENABLE_LOGGING) {
        return;
      }
      var text = String(msg || "");
      var now = Date.now();
      if (text === lastCastLogMessage && now - lastCastLogAt < 1000) {
        return;
      }
      lastCastLogMessage = text;
      lastCastLogAt = now;
      try {
        console.log("cast.logMessage:", msg);
      } catch (_e) {}
    };

    cast.unescape = function (str) {
      return str;
    };

    window.chrome.cast = cast;
  }

  function revealCastButtons() {
    var selectors = [
      "button.ytp-cast-button",
      ".ytp-cast-button",
      "ytd-button-renderer.ytp-cast-button",
      "button[aria-label*='Cast']",
      "button[title*='Cast']",
    ];
    selectors.forEach(function (selector) {
      var items = document.querySelectorAll(selector);
      items.forEach(function (item) {
        item.hidden = false;
        item.removeAttribute("hidden");
        item.style.display = "inline-flex";
        item.style.visibility = "visible";
        item.style.opacity = "1";
      });
    });
  }

  function tick() {
    revealCastButtons();
  }

  function applyIncomingState(state) {
    if (!state || typeof state !== "object") {
      return;
    }
    castState.available = castState.available || !!state.available;
    castState.connected = !!state.connected;
    castState.receiverName = state.receiverName || castState.receiverName;
    castState.receiverId = state.receiverId || castState.receiverId;
    castState.playback = state.playback || castState.playback;
    castState.mdx = state.mdx || castState.mdx;
    debugLog("state", {
      available: castState.available,
      connected: castState.connected,
      receiverName: castState.receiverName,
      receiverId: castState.receiverId,
    });

    if (!castState.connected) {
      currentSession = null;
      notifySession(false);
    } else {
      if (!currentSession) {
        currentSession = createSession();
      }
      currentSession.receiver = createReceiver();
      currentSession.media = buildSessionMedia();
    }
    notifyAvailability();
    tick();
  }

  window.addEventListener("yt-pair-phone-cast-state", function (event) {
    applyIncomingState(event && event.detail ? event.detail : null);
  });

  installCastApiShim();
  debugLog("shim installed");
  hookGCastCallbackAssignment();
  signalGCastApiAvailableOnce();

  // Keep button visible across YouTube SPA toolbar rerenders.
  if (!castButtonTickTimer) {
    castButtonTickTimer = setInterval(function () {
      tick();
      if (!gCastApiSignaled) {
        signalGCastApiAvailableOnce();
      }
    }, 1200);
  }
  tick();

  var observer = new MutationObserver(function () {
    tick();
  });
  observer.observe(document.documentElement || document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["style", "class", "hidden", "aria-hidden"],
  });
})();
