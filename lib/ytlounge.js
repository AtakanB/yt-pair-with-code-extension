/*
 * ytlounge.js — browser-compatible YouTube Lounge API client
 *
 * Based on pyytlounge by FabioGNR
 * https://github.com/FabioGNR/pyytlounge
 *
 * Copyright (C) 2024  FabioGNR and contributors
 * Copyright (C) 2024  YT Pair With Code contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.YtLounge = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : window, function () {
  "use strict";

  var API_BASE = "https://www.youtube.com/api/lounge";
  var AUTH_VERSION_V1 = 0;
  var CURRENT_AUTH_VERSION = AUTH_VERSION_V1;
  var BLACKLISTED_CLIENTS = ["TVHTML5_FOR_KIDS"];

  var State = Object.freeze({
    Stopped: -1,
    Buffering: 0,
    Playing: 1,
    Paused: 2,
    Starting: 3,
    Advertisement: 1081,
  });

  var DpadCommand = Object.freeze({
    UP: "UP",
    DOWN: "DOWN",
    LEFT: "LEFT",
    RIGHT: "RIGHT",
    ENTER: "ENTER",
    BACK: "BACK",
  });

  function parseState(stateValue) {
    var parsed = Number(stateValue);
    switch (parsed) {
      case State.Stopped:
      case State.Buffering:
      case State.Playing:
      case State.Paused:
      case State.Starting:
      case State.Advertisement:
        return parsed;
      default:
        return State.Stopped;
    }
  }

  function getThumbnailUrl(videoId, thumbnailIdx) {
    var idx = typeof thumbnailIdx === "number" ? thumbnailIdx : 0;
    return "https://img.youtube.com/vi/" + videoId + "/" + idx + ".jpg";
  }

  function toFormUrlEncoded(data) {
    var params = new URLSearchParams();
    Object.keys(data || {}).forEach(function (key) {
      if (typeof data[key] !== "undefined" && data[key] !== null) {
        params.set(key, String(data[key]));
      }
    });
    return params;
  }

  function buildUrl(base, path, query) {
    var url = new URL(path, base + "/");
    Object.keys(query || {}).forEach(function (key) {
      if (typeof query[key] !== "undefined" && query[key] !== null) {
        url.searchParams.set(key, String(query[key]));
      }
    });
    return url.toString();
  }

  async function getAvailableCaptions(apiKey, videoId, fetchImpl) {
    var globalFetch =
      typeof globalThis !== "undefined" && typeof globalThis.fetch === "function"
        ? globalThis.fetch.bind(globalThis)
        : typeof window !== "undefined" && typeof window.fetch === "function"
          ? window.fetch.bind(window)
          : null;
    var fetchFn = fetchImpl || globalFetch;
    if (!fetchFn) {
      throw new Error("No fetch implementation available.");
    }

    var url = new URL("https://www.googleapis.com/youtube/v3/captions");
    url.searchParams.set("part", "snippet");
    url.searchParams.set("videoId", videoId);
    url.searchParams.set("key", apiKey);

    var response = await fetchFn(url.toString());
    if (!response.ok) {
      throw new Error("Request failed with status " + response.status);
    }

    var data = await response.json();
    var languages = [];
    (data.items || []).forEach(function (item) {
      var snippet = item && item.snippet ? item.snippet : {};
      var language = snippet.language;
      if (language && languages.indexOf(language) < 0) {
        languages.push(language);
      }
    });
    return languages;
  }

  function YtLoungeError(message) {
    this.name = "YtLoungeError";
    this.message = message || "YtLounge error";
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, YtLoungeError);
    }
  }
  YtLoungeError.prototype = Object.create(Error.prototype);
  YtLoungeError.prototype.constructor = YtLoungeError;

  function NotConnectedError(message) {
    YtLoungeError.call(this, message || "Not connected");
    this.name = "NotConnectedError";
  }
  NotConnectedError.prototype = Object.create(YtLoungeError.prototype);
  NotConnectedError.prototype.constructor = NotConnectedError;

  function NotPairedError(message) {
    YtLoungeError.call(this, message || "Must be paired");
    this.name = "NotPairedError";
  }
  NotPairedError.prototype = Object.create(YtLoungeError.prototype);
  NotPairedError.prototype.constructor = NotPairedError;

  function NotLinkedError(message) {
    YtLoungeError.call(this, message || "Not linked");
    this.name = "NotLinkedError";
  }
  NotLinkedError.prototype = Object.create(YtLoungeError.prototype);
  NotLinkedError.prototype.constructor = NotLinkedError;

  function NotSupportedError(message) {
    YtLoungeError.call(this, message || "Unsupported client");
    this.name = "NotSupportedError";
  }
  NotSupportedError.prototype = Object.create(YtLoungeError.prototype);
  NotSupportedError.prototype.constructor = NotSupportedError;

  function PlaybackStateEvent(data) {
    data = data || {};
    this.currentTime = Number(data.currentTime || 0);
    this.duration = Number(data.duration || 0);
    this.state = parseState(data.state);
  }

  function NowPlayingEvent(data) {
    data = data || {};
    this.videoId = data.videoId || null;
    this.currentTime = typeof data.currentTime !== "undefined" ? Number(data.currentTime) : null;
    this.duration = typeof data.duration !== "undefined" ? Number(data.duration) : null;
    this.state = typeof data.state !== "undefined" ? parseState(data.state) : State.Stopped;
  }
  NowPlayingEvent.prototype.getThumbnailUrl = function (thumbnailIdx) {
    if (!this.videoId) {
      return null;
    }
    return getThumbnailUrl(this.videoId, thumbnailIdx);
  };

  function VolumeChangedEvent(data) {
    data = data || {};
    this.volume = Number(data.volume || 0);
    this.muted = String(data.muted) === "true";
  }

  function AutoplayModeChangedEvent(data) {
    data = data || {};
    this.enabled = data.autoplayMode === "ENABLED";
    this.supported = data.autoplayMode !== "UNSUPPORTED";
  }

  function AdStateEvent(data) {
    data = data || {};
    this.adState = parseState(data.adState);
    this.currentTime = Number(data.currentTime || 0);
    this.isSkipEnabled = String(data.isSkipEnabled) === "true";
  }

  function AdPlayingEvent(data) {
    data = data || {};
    this.adVideoId = data.adVideoId || null;
    this.adVideoUri = data.adVideoUri || null;
    this.adTitle = data.adTitle || "";
    this.isBumper = String(data.isBumper) === "true";
    this.isSkippable = String(data.isSkippable) === "true";
    this.isSkipEnabled = String(data.isSkipEnabled) === "true";
    this.clickThroughUrl = data.clickThroughUrl || "";
    this.adSystem = data.adSystem || "";
    this.adNextParams = data.adNextParams || "";
    this.remoteSlotsData = data.remoteSlotsData || null;
    this.adState = parseState(data.adState);
    this.contentVideoId = data.contentVideoId || "";
    this.duration = Number(data.duration || 0);
    this.currentTime = Number(data.currentTime || 0);
  }

  function SubtitlesTrackEvent(data) {
    data = data || {};
    this.videoId = data.videoId || "";
    this.trackName = data.trackName || null;
    this.languageCode = data.languageCode || null;
    this.sourceLanguageCode = data.sourceLanguageCode || null;
    this.languageName = data.languageName || null;
    this.kind = data.kind || null;
    this.vssId = data.vss_id || null;
    this.captionId = data.captionId || null;
    this.style = data.style || null;
  }

  function AutoplayUpNextEvent(data) {
    data = data || {};
    this.videoId = data.videoId || "";
  }

  function PlaybackSpeedEvent(data) {
    data = data || {};
    this.playbackSpeed = Number(data.playbackSpeed || 1);
  }

  function DisconnectedEvent(data) {
    this.reason = data && data.reason ? data.reason : null;
  }

  async function* iterResponseLines(readableStream) {
    if (!readableStream || !readableStream.getReader) {
      return;
    }

    var reader = readableStream.getReader();
    var decoder = new TextDecoder();
    var buffer = "";
    try {
      while (true) {
        var readResult = await reader.read();
        if (readResult.done) {
          if (buffer.length > 0) {
            yield buffer;
          }
          break;
        }
        buffer += decoder.decode(readResult.value, { stream: true });
        var parts = buffer.split("\n");
        buffer = parts.pop() || "";
        for (var i = 0; i < parts.length; i += 1) {
          yield parts[i];
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  async function* parseEventChunks(linesAsyncIterable) {
    var chunkRemaining = 0;
    var currentChunk = "";

    for await (var line of linesAsyncIterable) {
      if (chunkRemaining <= 0) {
        var parsedLength = parseInt(String(line).trim(), 10);
        if (!Number.isNaN(parsedLength)) {
          chunkRemaining = parsedLength;
          currentChunk = "";
        }
      } else {
        var cleanLine = String(line).replace(/\n/g, "");
        currentChunk += cleanLine;
        chunkRemaining -= cleanLine.length + 1;

        if (chunkRemaining === 0) {
          yield JSON.parse(currentChunk);
        }
      }
    }
  }

  /**
   * @typedef {Object} EventListener
   * @property {(event: PlaybackStateEvent) => (void|Promise<void>)} [playback_state_changed]
   * @property {(event: NowPlayingEvent) => (void|Promise<void>)} [now_playing_changed]
   * @property {(event: VolumeChangedEvent) => (void|Promise<void>)} [volume_changed]
   * @property {(event: AutoplayModeChangedEvent) => (void|Promise<void>)} [autoplay_changed]
   * @property {(event: AdStateEvent) => (void|Promise<void>)} [ad_state_changed]
   * @property {(event: AdPlayingEvent) => (void|Promise<void>)} [ad_playing_changed]
   * @property {(event: SubtitlesTrackEvent) => (void|Promise<void>)} [subtitles_track_changed]
   * @property {(event: AutoplayUpNextEvent) => (void|Promise<void>)} [autoplay_up_next_changed]
   * @property {(event: PlaybackSpeedEvent) => (void|Promise<void>)} [playback_speed_changed]
   * @property {(event: DisconnectedEvent) => (void|Promise<void>)} [disconnected]
   */

  function YtLoungeApi(deviceName, options) {
    options = options || {};
    if (!deviceName) {
      throw new Error("deviceName is required");
    }
    this.deviceName = deviceName;
    this.auth = {
      version: CURRENT_AUTH_VERSION,
      screenId: null,
      loungeIdToken: null,
      refreshToken: null,
      expiry: null,
    };

    this._sid = null;
    this._gsession = null;
    this._lastEventId = null;
    this._commandOffset = 1;
    this._screenName = null;
    this._deviceInfo = null;
    this._apiBase = options.apiBase || API_BASE;
    var boundFetch =
      typeof globalThis !== "undefined" && typeof globalThis.fetch === "function"
        ? globalThis.fetch.bind(globalThis)
        : typeof window !== "undefined" && typeof window.fetch === "function"
          ? window.fetch.bind(window)
          : null;
    this._fetch = options.fetch || boundFetch;
    this._logger = options.logger || console;
    this._eventListener = options.eventListener || {};
    this._eventHandlers = new Map();
    this._subscribeAbortController = null;

    if (!this._fetch) {
      throw new Error("No fetch implementation available.");
    }
  }

  YtLoungeApi.prototype.paired = function () {
    return this.auth.screenId !== null;
  };

  YtLoungeApi.prototype.linked = function () {
    return this.paired() && this.auth.loungeIdToken !== null;
  };

  YtLoungeApi.prototype.connected = function () {
    return this._sid !== null && this._gsession !== null;
  };

  Object.defineProperty(YtLoungeApi.prototype, "screenName", {
    get: function () {
      if (!this.linked()) {
        throw new NotLinkedError("Not linked");
      }
      return this._screenName;
    },
  });

  Object.defineProperty(YtLoungeApi.prototype, "screenDeviceName", {
    get: function () {
      if (!this.connected()) {
        throw new NotConnectedError("Not connected");
      }
      if (!this._deviceInfo) {
        return null;
      }
      return this._deviceInfo.brand + " " + this._deviceInfo.model;
    },
  });

  YtLoungeApi.prototype.on = function (eventName, callback) {
    if (!this._eventHandlers.has(eventName)) {
      this._eventHandlers.set(eventName, new Set());
    }
    this._eventHandlers.get(eventName).add(callback);
    return this;
  };

  YtLoungeApi.prototype.off = function (eventName, callback) {
    if (!this._eventHandlers.has(eventName)) {
      return this;
    }
    if (!callback) {
      this._eventHandlers.delete(eventName);
      return this;
    }
    this._eventHandlers.get(eventName).delete(callback);
    return this;
  };

  YtLoungeApi.prototype._emit = async function (eventName, payload) {
    var handlers = this._eventHandlers.get(eventName);
    if (!handlers) {
      return;
    }
    for (var handler of handlers) {
      await handler(payload);
    }
  };

  YtLoungeApi.prototype._callListener = async function (methodName, payload, eventName) {
    var fn = this._eventListener && this._eventListener[methodName];
    if (typeof fn === "function") {
      await fn(payload);
    }
    await this._emit(eventName, payload);
  };

  YtLoungeApi.prototype.pairWithScreenId = async function (screenId, screenName) {
    this.auth.screenId = screenId;
    this._screenName = typeof screenName === "string" ? screenName : null;
    return this.refreshAuth();
  };

  YtLoungeApi.prototype._postForm = async function (path, data, query, init) {
    var url = buildUrl(this._apiBase, path, query || {});
    var response = await this._fetch(
      url,
      Object.assign(
        {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
          },
          body: toFormUrlEncoded(data || {}),
        },
        init || {}
      )
    );
    return response;
  };

  YtLoungeApi.prototype._get = async function (path, query, init) {
    var url = buildUrl(this._apiBase, path, query || {});
    return this._fetch(url, Object.assign({ method: "GET" }, init || {}));
  };

  YtLoungeApi.prototype.pair = async function (pairingCode) {
    var response = await this._postForm("pairing/get_screen", { pairing_code: pairingCode });
    var screens = await response.json();
    var screen = screens.screen;
    this._screenName = screen.name;
    this.auth.screenId = screen.screenId;
    this.auth.loungeIdToken = screen.loungeToken;
    return this.linked();
  };

  YtLoungeApi.prototype.refreshAuth = async function () {
    if (!this.paired()) {
      throw new NotPairedError("Must be paired");
    }

    var response = await this._postForm("pairing/get_lounge_token_batch", {
      screen_ids: this.auth.screenId,
    });

    var screens = await response.json();
    var screen = screens.screens[0];
    this.auth.screenId = screen.screenId;
    this.auth.loungeIdToken = screen.loungeToken;
    return this.linked();
  };

  YtLoungeApi.prototype.storeAuthState = function () {
    return {
      version: this.auth.version,
      screenId: this.auth.screenId,
      loungeIdToken: this.auth.loungeIdToken,
      refreshToken: this.auth.refreshToken,
      expiry: this.auth.expiry,
    };
  };

  YtLoungeApi.prototype.loadAuthState = function (data) {
    this.auth.version = data.version || CURRENT_AUTH_VERSION;
    this.auth.screenId = data.screenId || null;
    this.auth.loungeIdToken = data.loungeIdToken || data.lounge_id_token || null;
    this.auth.refreshToken = data.refreshToken || data.refresh_token || null;
    this.auth.expiry = data.expiry || null;
  };

  YtLoungeApi.prototype._loungeTokenExpired = function () {
    this.auth.loungeIdToken = null;
  };

  YtLoungeApi.prototype._connectionLost = function () {
    this._sid = null;
    this._gsession = null;
    this._lastEventId = null;
  };

  YtLoungeApi.prototype._processEvent = async function (eventType, args) {
    if (eventType === "onStateChange") {
      await this._callListener(
        "playback_state_changed",
        new PlaybackStateEvent(args[0]),
        "playback_state_changed"
      );
    } else if (eventType === "nowPlaying") {
      await this._callListener(
        "now_playing_changed",
        new NowPlayingEvent(args[0]),
        "now_playing_changed"
      );
    } else if (eventType === "onVolumeChanged") {
      await this._callListener(
        "volume_changed",
        new VolumeChangedEvent(args[0]),
        "volume_changed"
      );
    } else if (eventType === "onAutoplayModeChanged") {
      await this._callListener(
        "autoplay_changed",
        new AutoplayModeChangedEvent(args[0]),
        "autoplay_changed"
      );
    } else if (eventType === "onAdStateChange") {
      await this._callListener(
        "ad_state_changed",
        new AdStateEvent(args[0]),
        "ad_state_changed"
      );
    } else if (eventType === "adPlaying") {
      await this._callListener(
        "ad_playing_changed",
        new AdPlayingEvent(args[0]),
        "ad_playing_changed"
      );
    } else if (eventType === "onSubtitlesTrackChanged") {
      await this._callListener(
        "subtitles_track_changed",
        new SubtitlesTrackEvent(args[0]),
        "subtitles_track_changed"
      );
    } else if (eventType === "autoplayUpNext" && args && args.length > 0) {
      await this._callListener(
        "autoplay_up_next_changed",
        new AutoplayUpNextEvent(args[0]),
        "autoplay_up_next_changed"
      );
    } else if (eventType === "onPlaybackSpeedChanged") {
      await this._callListener(
        "playback_speed_changed",
        new PlaybackSpeedEvent(args[0]),
        "playback_speed_changed"
      );
      await this.getNowPlaying();
    } else if (eventType === "loungeStatus") {
      var data = args[0] || {};
      var devices = JSON.parse(data.devices || "[]");
      for (var i = 0; i < devices.length; i += 1) {
        var device = devices[i];
        if (device.type === "LOUNGE_SCREEN") {
          this._screenName = device.name;
          this._deviceInfo = JSON.parse(device.deviceInfo || "null");
          if (
            this._deviceInfo &&
            BLACKLISTED_CLIENTS.indexOf(this._deviceInfo.clientName || "") >= 0
          ) {
            throw new NotSupportedError("Unsupported client");
          }
          break;
        }
      }
    } else if (eventType === "loungeScreenDisconnected") {
      await this._callListener(
        "disconnected",
        new DisconnectedEvent(args && args.length > 0 ? args[0] : null),
        "disconnected"
      );
      this._connectionLost();
      this._loungeTokenExpired();
    }

    await this._emit("raw_event", { eventType: eventType, args: args });
  };

  YtLoungeApi.prototype._processEvents = async function (events) {
    for (var i = 0; i < events.length; i += 1) {
      var eventTuple = events[i];
      var payload = eventTuple[1] || [];
      var eventType = payload[0];
      var args = payload.slice(1);

      if (eventType === "c") {
        this._sid = args[0];
      } else if (eventType === "S") {
        this._gsession = args[0];
      } else {
        await this._processEvent(eventType, args);
      }
    }

    if (events.length > 0) {
      this._lastEventId = events[events.length - 1][0];
    }
  };

  YtLoungeApi.prototype._handleSessionResult = function (statusCode, reason) {
    var text = reason || "";
    if (statusCode === 400 && text.indexOf("Unknown SID") >= 0) {
      this._connectionLost();
      return false;
    }
    if (statusCode === 410 && text.indexOf("Gone") >= 0) {
      this._connectionLost();
      return false;
    }
    if (statusCode === 401 && text.indexOf("Expired") >= 0) {
      this._connectionLost();
      this._loungeTokenExpired();
      return false;
    }
    return true;
  };

  YtLoungeApi.prototype._commonConnectionParameters = function () {
    return {
      name: this.deviceName,
      loungeIdToken: this.auth.loungeIdToken,
      SID: this._sid,
      AID: this._lastEventId,
      gsessionid: this._gsession,
      device: "REMOTE_CONTROL",
      app: "youtube-desktop",
      VER: "8",
      v: "2",
    };
  };

  YtLoungeApi.prototype.isAvailable = async function () {
    if (!this.linked()) {
      throw new NotLinkedError("Not linked");
    }
    var response = await this._postForm("pairing/get_screen_availability", {
      lounge_token: this.auth.loungeIdToken,
    });
    var status = await response.json();
    if (status.screens && status.screens.length > 0) {
      return status.screens[0].status === "online";
    }
    return false;
  };

  YtLoungeApi.prototype.connect = async function () {
    if (!this.linked()) {
      throw new NotLinkedError("Not linked");
    }

    var connectBody = {
      app: "web",
      "mdx-version": "3",
      name: this.deviceName,
      id: this.auth.screenId,
      device: "REMOTE_CONTROL",
      capabilities: "que,dsdtr,atp,vsp",
      magnaKey: "cloudPairedDevice",
      ui: "false",
      deviceContext:
        "user_agent=dunno&window_width_points=&window_height_points=&os_name=android&ms=",
      theme: "cl",
      loungeIdToken: this.auth.loungeIdToken,
    };

    var response = await this._postForm("bc/bind", connectBody, {
      RID: 1,
      VER: 8,
      CVER: 1,
      auth_failure_option: "send_error",
    });

    var text = await response.text();
    if (response.status === 401) {
      this._loungeTokenExpired();
      return false;
    }
    if (response.status !== 200) {
      if (this._logger && typeof this._logger.warn === "function") {
        this._logger.warn("Unknown reply to connect", response.status, response.statusText);
      }
      return false;
    }

    var lines = text.split(/\r?\n/);
    async function* lineIterator() {
      for (var i = 0; i < lines.length; i += 1) {
        if (lines[i].length > 0) {
          yield lines[i];
        }
      }
    }

    for await (var events of parseEventChunks(lineIterator())) {
      await this._processEvents(events);
    }

    this._commandOffset = 1;
    return this.connected();
  };

  YtLoungeApi.prototype.subscribe = async function () {
    if (!this.connected()) {
      throw new NotConnectedError("Not connected");
    }

    this._subscribeAbortController = new AbortController();
    var params = Object.assign({}, this._commonConnectionParameters(), {
      RID: "rpc",
      CI: "0",
      TYPE: "xmlhttp",
    });

    var response = await this._get("bc/bind", params, {
      signal: this._subscribeAbortController.signal,
    });

    var reasonText = response.statusText || "";
    if (!this._handleSessionResult(response.status, reasonText)) {
      return;
    }

    for await (var chunk of parseEventChunks(iterResponseLines(response.body))) {
      await this._processEvents(chunk);
      if (!this.connected()) {
        break;
      }
    }
  };

  YtLoungeApi.prototype.stopSubscribe = function () {
    if (this._subscribeAbortController) {
      this._subscribeAbortController.abort();
      this._subscribeAbortController = null;
    }
  };

  YtLoungeApi.prototype.disconnect = async function () {
    if (!this.connected()) {
      throw new NotConnectedError("Not connected");
    }

    var commandBody = {
      ui: "",
      TYPE: "terminate",
      clientDisconnectReason: "MDX_SESSION_DISCONNECT_REASON_DISCONNECTED_BY_USER",
    };

    var params = Object.assign({}, this._commonConnectionParameters(), {
      CVER: 1,
      RID: this._commandOffset,
      auth_failure_option: "send_error",
    });

    var response = await this._postForm("bc/bind", commandBody, params);
    var responseText = await response.text();
    if (!this._handleSessionResult(response.status, responseText)) {
      return false;
    }
    if (!response.ok) {
      throw new Error("Disconnect failed with status " + response.status);
    }
    this.stopSubscribe();
    this._connectionLost();
    return true;
  };

  YtLoungeApi.prototype._command = async function (command, commandParameters) {
    if (!this.connected()) {
      throw new NotConnectedError("Not connected");
    }

    var body = {
      count: 1,
      ofs: this._commandOffset,
      req0__sc: command,
    };
    var paramsObj = commandParameters || {};
    Object.keys(paramsObj).forEach(function (key) {
      body["req0_" + key] = paramsObj[key];
    });

    this._commandOffset += 1;
    var params = Object.assign({}, this._commonConnectionParameters(), {
      RID: this._commandOffset,
    });

    var response = await this._postForm("bc/bind", body, params);
    var responseText = await response.text();
    if (!this._handleSessionResult(response.status, responseText)) {
      return false;
    }
    if (!response.ok) {
      throw new Error("Command failed with status " + response.status);
    }
    return true;
  };

  YtLoungeApi.prototype.play = function () {
    return this._command("play");
  };

  YtLoungeApi.prototype.playVideo = function (videoId) {
    return this._command("setPlaylist", { videoId: videoId });
  };

  YtLoungeApi.prototype.pause = function () {
    return this._command("pause");
  };

  YtLoungeApi.prototype.previous = function () {
    return this._command("previous");
  };

  YtLoungeApi.prototype.next = function () {
    return this._command("next");
  };

  YtLoungeApi.prototype.seekTo = function (timeSeconds) {
    return this._command("seekTo", { newTime: timeSeconds });
  };

  YtLoungeApi.prototype.skipAd = function () {
    return this._command("skipAd");
  };

  YtLoungeApi.prototype.setAutoPlayMode = function (enabled) {
    return this._command("setAutoplayMode", {
      autoplayMode: enabled ? "ENABLED" : "DISABLED",
    });
  };

  YtLoungeApi.prototype.setVolume = function (volume) {
    return this._command("setVolume", { volume: volume });
  };

  YtLoungeApi.prototype.setPlaybackSpeed = function (speed) {
    return this._command("setPlaybackSpeed", { playbackSpeed: speed });
  };

  YtLoungeApi.prototype.sendDpadCommand = function (buttonInput) {
    return this._command("dpadCommand", { key: buttonInput });
  };

  YtLoungeApi.prototype.setClosedCaptions = function (languageCode, videoId) {
    return this._command("setSubtitlesTrack", {
      languageCode: languageCode === null ? "" : languageCode,
      videoId: videoId,
    });
  };

  YtLoungeApi.prototype.getNowPlaying = function () {
    return this._command("getNowPlaying");
  };

  return {
    API_BASE: API_BASE,
    State: State,
    DpadCommand: DpadCommand,
    YtLoungeApi: YtLoungeApi,
    YtLoungeError: YtLoungeError,
    NotConnectedError: NotConnectedError,
    NotPairedError: NotPairedError,
    NotLinkedError: NotLinkedError,
    NotSupportedError: NotSupportedError,
    PlaybackStateEvent: PlaybackStateEvent,
    NowPlayingEvent: NowPlayingEvent,
    VolumeChangedEvent: VolumeChangedEvent,
    AutoplayModeChangedEvent: AutoplayModeChangedEvent,
    AdStateEvent: AdStateEvent,
    AdPlayingEvent: AdPlayingEvent,
    SubtitlesTrackEvent: SubtitlesTrackEvent,
    AutoplayUpNextEvent: AutoplayUpNextEvent,
    PlaybackSpeedEvent: PlaybackSpeedEvent,
    DisconnectedEvent: DisconnectedEvent,
    parseState: parseState,
    getThumbnailUrl: getThumbnailUrl,
    getAvailableCaptions: getAvailableCaptions,
  };
});