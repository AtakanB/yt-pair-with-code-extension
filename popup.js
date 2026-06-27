const DEVICES_KEY = "ytPairPhoneDevices";
const ACTIVE_DEVICE_KEY = "ytPairPhoneActiveDeviceId";
const ENABLE_LOGGING = false;

const hintEl = document.getElementById("hint");
const deviceListEl = document.getElementById("deviceList");
const emptyStateEl = document.getElementById("emptyState");
const youtubeContentEl = document.getElementById("youtubeContent");
const notYoutubeStateEl = document.getElementById("notYoutubeState");
const pairModalEl = document.getElementById("pairModal");
const pairingCodeBoxesEl = document.getElementById("pairingCodeBoxes");
const pairModalMessageEl = document.getElementById("pairModalMessage");
const CODE_BOXES = 12;

let activeTabId = null;
let devices = [];
let activeDeviceId = "";
const BACKGROUND_ACTIONS = new Set([
  "getStatus",
  "pair",
  "refreshAuth",
  "exportAuthState",
  "loadAuthState",
]);

function popupLog() {
  if (!ENABLE_LOGGING) {
    return;
  }
  try {
    const args = Array.from(arguments);
    args.unshift("[yt-pair-popup]");
    console.log.apply(console, args);
  } catch (_error) {
    // Ignore logging errors.
  }
}

function t(key, fallback) {
  try {
    const value = chrome.i18n && typeof chrome.i18n.getMessage === "function" ? chrome.i18n.getMessage(key) : "";
    return value || fallback || key;
  } catch (_error) {
    return fallback || key;
  }
}

function applyI18n() {
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    const key = el.getAttribute("data-i18n");
    if (!key) {
      return;
    }
    el.textContent = t(key, el.textContent || "");
  });
}

function queryTabs(queryInfo) {
  return new Promise((resolve) => {
    chrome.tabs.query(queryInfo, (tabs) => {
      resolve(Array.isArray(tabs) ? tabs : []);
    });
  });
}

function isYoutubeUrl(url) {
  if (!url || typeof url !== "string") {
    return false;
  }
  return url.includes("youtube.com") || url.includes("youtu.be");
}

function getTabUrl(tab) {
  if (!tab) {
    return "";
  }
  return tab.url || tab.pendingUrl || "";
}

function storageGet(keys) {
  return new Promise((resolve) => {
    chrome.storage.local.get(keys, (result) => resolve(result || {}));
  });
}

function storageSet(obj) {
  return new Promise((resolve) => {
    chrome.storage.local.set(obj, () => resolve());
  });
}

function sendToBackground(action, payload) {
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

function sendToTab(action, payload) {
  function ensureReceiver(tabId) {
    return new Promise((resolve, reject) => {
      chrome.scripting.executeScript(
        {
          target: { tabId, frameIds: [0] },
          files: ["lib/ytlounge.js", "content.js"],
        },
        () => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          resolve();
        }
      );
    });
  }

  function sendOnce(tabId) {
    return new Promise((resolve, reject) => {
      chrome.tabs.sendMessage(
        tabId,
        {
          target: "yt-pair-phone-content",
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

  return new Promise((resolve, reject) => {
    if (!activeTabId) {
      reject(new Error("No active YouTube tab"));
      return;
    }

    popupLog("sendToTab", { action, activeTabId });

    sendOnce(activeTabId)
      .then(resolve)
      .catch(async (error) => {
        const errorText = String(error && error.message ? error.message : error);
        popupLog("sendToTab failed", {
          action,
          message: errorText,
        });

        const shouldRetry =
          errorText.includes("Receiving end does not exist") ||
          errorText.includes("message port closed before a response was received") ||
          errorText.includes("The message port closed before a response was received");

        if (!shouldRetry) {
          reject(error);
          return;
        }

        try {
          popupLog("sendToTab retrying after ensureReceiver", { action, activeTabId });
          await ensureReceiver(activeTabId);
          const retried = await sendOnce(activeTabId);
          resolve(retried);
        } catch (retryError) {
          popupLog("sendToTab retry failed", {
            action,
            message: retryError && retryError.message ? retryError.message : String(retryError),
          });
          reject(retryError);
        }
      });
  });
}

async function ensureYoutubeTab() {
  const [focusedActive, currentActive] = await Promise.all([
    queryTabs({ active: true, lastFocusedWindow: true }),
    queryTabs({ active: true, currentWindow: true }),
  ]);

  const candidates = [...focusedActive, ...currentActive];
  let tab = candidates.find((item) => item && item.id && isYoutubeUrl(getTabUrl(item))) || null;

  if (!tab) {
    const lastFocusedTabs = await queryTabs({ lastFocusedWindow: true });
    tab = lastFocusedTabs.find((item) => item && item.active && item.id && isYoutubeUrl(getTabUrl(item))) || null;
  }

  popupLog("ensureYoutubeTab", tab ? { id: tab.id, url: getTabUrl(tab) } : { tab: null });
  if (!tab || !tab.id || !isYoutubeUrl(getTabUrl(tab))) {
    activeTabId = null;
    setYoutubeMode(false);
    hintEl.textContent = t(
      "errorNeedYoutubeTab",
      "You need to be focused to a YouTube tab to use this extension"
    );
    return false;
  }
  activeTabId = tab.id;
  setYoutubeMode(true);
  return true;
}

function setHint(text) {
  hintEl.textContent = text;
}

function setYoutubeMode(isYoutube) {
  if (youtubeContentEl) {
    youtubeContentEl.hidden = !isYoutube;
  }
  if (notYoutubeStateEl) {
    notYoutubeStateEl.hidden = isYoutube;
  }
  if (!isYoutube) {
    closePairModal();
  }
}

async function persistDevices() {
  await storageSet({
    [DEVICES_KEY]: devices,
    [ACTIVE_DEVICE_KEY]: activeDeviceId,
  });
}

function openPairModal() {
  pairModalEl.hidden = false;
  pairModalMessageEl.hidden = true;
  pairModalMessageEl.textContent = "";
  resetCodeBoxes();
  focusCodeBox(0);
}

function closePairModal() {
  pairModalEl.hidden = true;
  pairModalMessageEl.hidden = true;
  pairModalMessageEl.textContent = "";
}

function setPairModalMessage(message) {
  if (!message) {
    pairModalMessageEl.hidden = true;
    pairModalMessageEl.textContent = "";
    return;
  }
  pairModalMessageEl.hidden = false;
  pairModalMessageEl.textContent = message;
}

function createCodeBoxes() {
  pairingCodeBoxesEl.innerHTML = "";
  for (let i = 0; i < CODE_BOXES; i += 1) {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "code-box";
    input.maxLength = 1;
    input.inputMode = "text";
    input.autocapitalize = "characters";
    input.autocomplete = "one-time-code";
    input.dataset.index = String(i);
    pairingCodeBoxesEl.appendChild(input);

    if ((i + 1) % 3 === 0 && i < CODE_BOXES - 1) {
      const sep = document.createElement("span");
      sep.className = "code-sep";
      sep.textContent = "-";
      pairingCodeBoxesEl.appendChild(sep);
    }
  }
}

function getCodeBoxes() {
  return Array.from(pairingCodeBoxesEl.querySelectorAll(".code-box"));
}

function focusCodeBox(index) {
  const boxes = getCodeBoxes();
  if (index < 0 || index >= boxes.length) {
    return;
  }
  boxes[index].focus();
  boxes[index].select();
}

function resetCodeBoxes() {
  const boxes = getCodeBoxes();
  boxes.forEach((box) => {
    box.value = "";
  });
}

function getPairingCodeFromBoxes() {
  const boxes = getCodeBoxes();
  return boxes
    .map((box) => String(box.value || "").trim().toUpperCase())
    .join("");
}

function fillCodeBoxesFromText(text) {
  const chars = String(text || "")
    .replace(/[^a-zA-Z0-9]/g, "")
    .toUpperCase()
    .slice(0, CODE_BOXES);
  const boxes = getCodeBoxes();
  boxes.forEach((box, idx) => {
    box.value = chars[idx] || "";
  });
  const nextIndex = Math.min(chars.length, CODE_BOXES - 1);
  focusCodeBox(nextIndex);
}

function setupCodeBoxes() {
  createCodeBoxes();

  pairingCodeBoxesEl.addEventListener("input", (event) => {
    const target = event.target;
    if (!target || !target.classList.contains("code-box")) {
      return;
    }

    const idx = Number(target.dataset.index || 0);
    const char = String(target.value || "")
      .replace(/[^a-zA-Z0-9]/g, "")
      .toUpperCase()
      .slice(-1);
    target.value = char;
    if (char && idx < CODE_BOXES - 1) {
      focusCodeBox(idx + 1);
    }
  });

  pairingCodeBoxesEl.addEventListener("keydown", (event) => {
    const target = event.target;
    if (!target || !target.classList.contains("code-box")) {
      return;
    }

    const idx = Number(target.dataset.index || 0);
    if (event.key === "Backspace") {
      if (!target.value && idx > 0) {
        focusCodeBox(idx - 1);
      }
      return;
    }

    if (event.key === "ArrowLeft" && idx > 0) {
      event.preventDefault();
      focusCodeBox(idx - 1);
      return;
    }

    if (event.key === "ArrowRight" && idx < CODE_BOXES - 1) {
      event.preventDefault();
      focusCodeBox(idx + 1);
      return;
    }

    if (event.key === "Enter") {
      event.preventDefault();
      void pairNewDevice();
    }
  });

  pairingCodeBoxesEl.addEventListener("paste", (event) => {
    event.preventDefault();
    const text = event.clipboardData ? event.clipboardData.getData("text") : "";
    fillCodeBoxesFromText(text);
  });
}

function upsertSavedDevice(authState, screenName) {
  const id = authState && authState.screenId ? authState.screenId : null;
  if (!id) {
    return;
  }

  const existing = devices.find((device) => device.id === id);
  const name = screenName || (existing && existing.name) || t("defaultDeviceName", "YouTube TV");
  const item = {
    id,
    name,
    authState,
    updatedAt: Date.now(),
  };

  if (existing) {
    Object.assign(existing, item);
  } else {
    devices.unshift(item);
  }

  activeDeviceId = id;
}

function removeDevice(deviceId) {
  devices = devices.filter((item) => item.id !== deviceId);
  if (activeDeviceId === deviceId) {
    activeDeviceId = devices.length > 0 ? devices[0].id : "";
  }
}

function renderDevices() {
  deviceListEl.innerHTML = "";

  if (devices.length === 0) {
    emptyStateEl.hidden = false;
    deviceListEl.hidden = true;
    setHint(t("hintNoDeviceSelected", "No device selected. Add a device to enable Cast integration."));
    return;
  }

  emptyStateEl.hidden = true;
  deviceListEl.hidden = false;

  devices.forEach((device) => {
    const row = document.createElement("div");
    row.className = "device-row";

    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "selectedDevice";
    radio.checked = device.id === activeDeviceId;
    radio.addEventListener("change", async () => {
      activeDeviceId = device.id;
      await persistDevices();
      await loadSelectedDeviceToTab();
      renderDevices();
    });

    const name = document.createElement("div");
    name.className = "device-name";
    name.textContent = device.name;

    const trash = document.createElement("button");
    trash.className = "trash-btn";
    trash.title = t("deleteDevice", "Delete device");
    trash.textContent = "X";
    trash.addEventListener("click", async () => {
      removeDevice(device.id);
      await persistDevices();
      renderDevices();
    });

    row.appendChild(radio);
    row.appendChild(name);
    row.appendChild(trash);
    deviceListEl.appendChild(row);
  });

  setHint(t("hintSelectedDevice", "Selected device is used by YouTube Cast."));
}

async function runAction(action, payload) {
  popupLog("runAction", { action, payload: payload || null });

  let response;
  if (BACKGROUND_ACTIONS.has(action)) {
    response = await sendToBackground(action, payload);
  } else {
    const ok = await ensureYoutubeTab();
    if (!ok) {
      throw new Error(
        t("errorOpenYoutubeTab", "You need to be focused to a YouTube tab to use this extension")
      );
    }
    response = await sendToTab(action, payload);
  }

  if (!response || !response.ok) {
    popupLog("runAction response error", { action, response: response || null });
    throw new Error(response && response.error ? response.error.message : "Unknown error");
  }
  popupLog("runAction success", { action });
  return response;
}

async function loadSelectedDeviceToTab() {
  if (!activeDeviceId) {
    return;
  }
  const found = devices.find((device) => device.id === activeDeviceId);
  if (!found) {
    return;
  }

  try {
    await runAction("loadAuthState", { authState: found.authState });
    await runAction("refreshAuth").catch(() => null);
  } catch (_error) {
    // Best effort when selecting from popup.
  }
}

async function pairNewDevice() {
  const pairingCode = getPairingCodeFromBoxes();
  if (pairingCode.length !== CODE_BOXES) {
    setPairModalMessage(t("errorPairingCodeRequired", "Pairing code is required."));
    return;
  }

  try {
    popupLog("pair attempt", { pairingCodeLength: pairingCode.length });
    await runAction("pair", { pairingCode });
    const authExport = await runAction("exportAuthState");
    if (authExport && authExport.authState) {
      upsertSavedDevice(authExport.authState, authExport.screenName);
      await persistDevices();
      renderDevices();
      setPairModalMessage("");
      closePairModal();
      setHint(t("hintDeviceAdded", "Device added and selected."));
    } else {
      throw new Error("Missing auth state");
    }
  } catch (error) {
    const errorMessage = error && error.message ? error.message : String(error);
    popupLog("pair failed", errorMessage);
    if (
      error &&
      error.message ===
        t("errorOpenYoutubeTab", "You need to be focused to a YouTube tab to use this extension")
    ) {
      setPairModalMessage(
        t("errorOpenYoutubeTab", "You need to be focused to a YouTube tab to use this extension")
      );
      return;
    }
    setPairModalMessage(t("errorCheckTvCode", "Something went wrong, check the TV code"));
  }
}

async function loadInitialState() {
  const data = await storageGet([DEVICES_KEY, ACTIVE_DEVICE_KEY]);
  devices = Array.isArray(data[DEVICES_KEY]) ? data[DEVICES_KEY] : [];
  activeDeviceId = typeof data[ACTIVE_DEVICE_KEY] === "string" ? data[ACTIVE_DEVICE_KEY] : "";

  if (!activeDeviceId && devices.length > 0) {
    activeDeviceId = devices[0].id;
    await persistDevices();
  }

  const isYoutube = await ensureYoutubeTab().catch(() => false);
  if (!isYoutube) {
    return;
  }

  try {
    const statusResponse = await runAction("getStatus");
    const status = statusResponse && statusResponse.status ? statusResponse.status : null;
    const currentScreenId = status && status.mdx ? status.mdx.screenId : null;
    if (currentScreenId && devices.some((device) => device.id === currentScreenId)) {
      activeDeviceId = currentScreenId;
      await persistDevices();
    }
  } catch (_error) {
    // Popup should still work without status sync.
  }

  renderDevices();
  await loadSelectedDeviceToTab();
}

document.getElementById("openAddModalBtn").addEventListener("click", openPairModal);
document.getElementById("closePairModalXBtn").addEventListener("click", closePairModal);
document.getElementById("pairBtn").addEventListener("click", () => {
  void pairNewDevice();
});

pairModalEl.addEventListener("click", (event) => {
  if (event.target === pairModalEl) {
    closePairModal();
  }
});

setupCodeBoxes();
applyI18n();
setYoutubeMode(false);

void loadInitialState();
