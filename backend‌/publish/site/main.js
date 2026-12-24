import {
  decodeCloudSessionResponse,
  decodePublishedProject,
  encodeCloudSessionRequest,
  evaluateLight3dPolicy,
  evaluateTelemetryThresholds,
  FLATBUFFERS_CONTENT_TYPE,
  mountPublishedProject,
  normalizePublishedPayload,
  openOfflineProject,
  probeRuntimeCapabilities,
} from "./charts.js?v=m5-12";

const viewport = document.querySelector(".viewport");
let canvas = document.querySelector(".scene");
const statusWrap = document.querySelector(".status-wrap");
const status = document.querySelector(".status");
const loaderVisual = document.querySelector(".loader-visual");
const loaderStageEl = document.querySelector(".loader-stage");
const loaderProgressEl = document.querySelector(".loader-progress");

// Loading-indicator copy: Chinese for CN/HK/MO/TW time zones, English elsewhere.
// Plain-JS mirror of editor/src/lib/loaderLocale.ts (kept in sync by canvasLoadingUi.test.ts).
const LOADER_TEXT = {
  zh: {
    stages: {
      opening: "正在打开项目",
      checking: "正在检查设备",
      downloading: "正在下载资源",
      building: "正在搭建场景",
    },
    idle: "正在加载",
    ariaCanvas: "正在加载数字孪生画布",
  },
  en: {
    stages: {
      opening: "Opening project",
      checking: "Checking your device",
      downloading: "Downloading resources",
      building: "Building the scene",
    },
    idle: "Loading",
    ariaCanvas: "Loading digital twin canvas",
  },
};
const CHINESE_TIME_ZONES = new Set([
  "Asia/Shanghai",
  "Asia/Chongqing",
  "Asia/Chungking",
  "Asia/Harbin",
  "Asia/Urumqi",
  "Asia/Kashgar",
  "PRC",
  "Asia/Hong_Kong",
  "Hongkong",
  "Asia/Macau",
  "Asia/Macao",
  "Asia/Taipei",
  "ROC",
]);

function resolveLoaderLocale() {
  let timeZone;
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    timeZone = undefined;
  }
  return timeZone && CHINESE_TIME_ZONES.has(timeZone) ? "zh" : "en";
}

const loaderText = LOADER_TEXT[resolveLoaderLocale()];
if (loaderStageEl) loaderStageEl.textContent = loaderText.stages.opening;
if (loaderVisual) loaderVisual.setAttribute("aria-label", loaderText.ariaCanvas);
const oemLoadingLogoEl = document.querySelector(".oem-loading-logo");
const offlineLoader = document.querySelector(".offline-loader");
const offlineFileInput = document.querySelector(".offline-file-input");
const watermarkLayer = document.querySelector(".watermark-layer");
const missingDataBadge = document.querySelector(".missing-data-badge");
const light3dPlottingOverlay = document.querySelector(".light3d-plotting-overlay");
const capabilityBanner = document.querySelector(".capability-banner");
const capabilityText = document.querySelector(".capability-text");
const capabilityCloseBtn = document.querySelector(".capability-close");
const debugHud = document.querySelector(".debug-hud");
const light3dPrompt = document.querySelector(".light3d-prompt");
const light3dFullBtn = document.querySelector(".light3d-full-btn");
const light3dLiteBtn = document.querySelector(".light3d-lite-btn");
const passwordGate = document.querySelector(".password-gate");
const passwordForm = document.querySelector(".password-gate .password-card");
const passwordInput = document.querySelector(".password-input");
const passwordError = document.querySelector(".password-error");
const viewerBar = document.querySelector(".viewer-bar");
const titleLabel = document.querySelector(".project-title");
const editLockBadge = document.querySelector(".edit-lock-badge");
const guestBadge = document.querySelector(".guest-badge");
const guestLogoutBtn = document.querySelector(".guest-logout-btn");
const boardControls = document.querySelector(".board-controls");
const prevBoardBtn = document.querySelector(".prev-board-btn");
const selection = document.querySelector(".board-selection");
const nextBoardBtn = document.querySelector(".next-board-btn");
const carouselBtn = document.querySelector(".carousel-btn");
const displayModeSelection = document.querySelector(".display-mode-selection");
const cloudControls = document.querySelector(".cloud-controls");
const cloudStatusPill = document.querySelector(".cloud-status-pill");
const cloudQualitySelect = document.querySelector(".cloud-quality-select");
const cloudResolutionSelect = document.querySelector(".cloud-resolution-select");
const cloudAspectSelect = document.querySelector(".cloud-aspect-select");
const cloudImeBtn = document.querySelector(".cloud-ime-btn");
const cloudImeOverlay = document.querySelector(".cloud-ime-overlay");
const cloudImeInput = document.querySelector(".cloud-ime-input");
const cloudImeSend = document.querySelector(".cloud-ime-send");
const syncRefreshBtn = document.querySelector(".sync-refresh-btn");
const toggleBarBtn = document.querySelector(".toggle-bar-btn");
const fullscreenBtn = document.querySelector(".fullscreen-btn");

const RESERVED_PARAMS = new Set(["project", "board", "manifest", "deployment"]);
const PLOTTING_NODE_KINDS = new Set([
  "marker",
  "flyline",
  "fence",
  "pipeline",
  "streamer",
  "polygon",
  "heatmap",
  "militaryPlot",
  "videoFusion",
]);
let activePlayer = null;
let viewerCleanup = null;
let cloudCleanup = null;
let realtimeCleanup = null;
let latestRealtimeDiscovery = null;
let verifiedGuestPassword = "";
let latestRealtimeStatus = { engine: "none", state: "idle", transport: "none", detail: "" };

function setRealtimeStatus(engine, state, transport, detail = "") {
  latestRealtimeStatus = {
    engine: engine || "none",
    state: state || "idle",
    transport: transport || "none",
    detail: detail || "",
  };
  document.documentElement.dataset.realtimeEngine = latestRealtimeStatus.engine;
  document.documentElement.dataset.realtimeState = latestRealtimeStatus.state;
  document.documentElement.dataset.realtimeTransport = latestRealtimeStatus.transport;
}

function resolveRealtimeWsUrl(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("ws://") || trimmed.startsWith("wss://")) return trimmed;
  if (trimmed.startsWith("https://")) return `wss://${trimmed.slice("https://".length)}`;
  if (trimmed.startsWith("http://")) return `ws://${trimmed.slice("http://".length)}`;
  try {
    const resolved = new URL(trimmed, window.location.href);
    resolved.protocol = resolved.protocol === "https:" ? "wss:" : "ws:";
    return resolved.toString();
  } catch {
    return trimmed;
  }
}

function stopLoaderStages() {}

function setLoaderStage(stage) {
  if (!loaderStageEl) return;
  const text = loaderText.stages[stage] ?? loaderText.idle;
  if (loaderStageEl.textContent === text) return;
  loaderStageEl.textContent = text;
  loaderStageEl.classList.remove("is-changing");
  void loaderStageEl.offsetWidth;
  loaderStageEl.classList.add("is-changing");
}

function setLoaderProgress(progress) {
  if (!loaderProgressEl) return;
  if (!progress || !Number.isFinite(progress.total) || progress.total <= 0) {
    loaderProgressEl.hidden = true;
    loaderProgressEl.textContent = "";
    return;
  }
  const percent = Math.max(0, Math.min(100, Math.round(progress.percent || 0)));
  const settled = Math.max(0, Math.min(progress.total, progress.settled || 0));
  const BYTES_PER_MIB = 1024 * 1024;
  const SMALL_BYTES_THRESHOLD = BYTES_PER_MIB * 0.05;
  let bytesSuffix = "";
  if (Number.isFinite(progress.bytesLoaded)) {
    const loaded = progress.bytesLoaded > 0 ? progress.bytesLoaded : 0;
    const total = Number.isFinite(progress.bytesTotal) && progress.bytesTotal > 0 ? progress.bytesTotal : 0;
    if (total > 0 && total >= loaded) {
      bytesSuffix =
        total < SMALL_BYTES_THRESHOLD
          ? loaded > 0
            ? " · <0.1 MiB"
            : ""
          : ` · ${(loaded / BYTES_PER_MIB).toFixed(1)}/${(total / BYTES_PER_MIB).toFixed(1)} MiB`;
    } else if (loaded > 0) {
      bytesSuffix =
        loaded < SMALL_BYTES_THRESHOLD
          ? " · <0.1 MiB"
          : ` · ${(loaded / BYTES_PER_MIB).toFixed(1)} MiB`;
    }
  }
  loaderProgressEl.textContent = `${percent}% (${settled}/${progress.total})${bytesSuffix}`;
  loaderProgressEl.hidden = false;
}

function showLoadingHud() {
  setLoaderStage("opening");
  setLoaderProgress(null);
  if (statusWrap) {
    statusWrap.hidden = false;
    statusWrap.dataset.state = "loading";
  }
  if (loaderVisual) loaderVisual.hidden = false;
  if (status) status.hidden = true;
}

function showStatusNotice(message, state = "notice") {
  setLoaderProgress(null);
  if (statusWrap) {
    statusWrap.hidden = false;
    statusWrap.dataset.state = state;
  }
  if (loaderVisual) loaderVisual.hidden = true;
  status.hidden = false;
  status.textContent = message;
}

function hideStatusHud() {
  setLoaderProgress(null);
  if (statusWrap) statusWrap.hidden = true;
  if (loaderVisual) loaderVisual.hidden = true;
  status.hidden = true;
}

function nonEmpty(value) {
  if (typeof value !== "string") return "";
  return value.trim();
}

function isSafeAssetUrl(raw) {
  if (typeof raw !== "string" || raw.length === 0) return false;
  if (raw !== raw.trim()) return false;
  let compact = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x5c) return false;
    if (code !== 0x20) compact += raw[i];
  }
  const compactLower = compact.toLowerCase();
  if (
    compactLower.startsWith("javascript:") ||
    compactLower.startsWith("vbscript:") ||
    compactLower.startsWith("file:") ||
    compactLower.startsWith("builtin:") ||
    compactLower.startsWith("data:text/") ||
    compactLower.startsWith("data:application/javascript") ||
    compactLower.startsWith("data:image/svg")
  ) {
    return false;
  }
  const lower = raw.toLowerCase();
  if (lower.startsWith("data:image/")) {
    if (raw.length > 4 * 1024 * 1024) return false;
    const prefixMatch = /^data:image\/(?:png|jpeg|jpg|webp|gif|avif|bmp);base64,/i.exec(raw);
    if (!prefixMatch) return false;
    const payload = raw.slice(prefixMatch[0].length);
    if (payload.length < 4 || payload.length % 4 !== 0) return false;
    let padCount = 0;
    for (let i = 0; i < payload.length; i += 1) {
      const code = payload.charCodeAt(i);
      if (code === 0x3d) {
        padCount += 1;
        if (padCount > 2) return false;
      } else {
        if (padCount > 0) return false;
        const isB64 =
          (code >= 0x41 && code <= 0x5a) ||
          (code >= 0x61 && code <= 0x7a) ||
          (code >= 0x30 && code <= 0x39) ||
          code === 0x2b ||
          code === 0x2f;
        if (!isB64) return false;
      }
    }
    return true;
  }
  if (raw.length > 2048) return false;
  if (lower.startsWith("blob:")) {
    return true;
  }

  function isSafeHttpAuthority(authority) {
    if (!authority || /\s/.test(authority) || /%2f|%5c/i.test(authority)) return false;
    let hostPort = authority;
    const atIdx = authority.lastIndexOf("@");
    if (atIdx >= 0) {
      const userinfo = authority.slice(0, atIdx);
      hostPort = authority.slice(atIdx + 1);
      if (!userinfo || !hostPort) return false;
    }
    let host = "";
    if (hostPort.startsWith("[")) {
      const closeIdx = hostPort.indexOf("]");
      if (closeIdx <= 1) return false;
      const inner = hostPort.slice(1, closeIdx);
      const rest = hostPort.slice(closeIdx + 1);
      if (rest.length > 0) {
        if (!rest.startsWith(":")) return false;
        if (!/^\d+$/.test(rest.slice(1))) return false;
      }
      host = inner;
    } else {
      if (hostPort.includes("[") || hostPort.includes("]")) return false;
      const colonIdx = hostPort.indexOf(":");
      if (colonIdx >= 0) {
        host = hostPort.slice(0, colonIdx);
        if (!/^\d+$/.test(hostPort.slice(colonIdx + 1))) return false;
      } else {
        host = hostPort;
      }
    }
    const decodedHost = host.replace(/%2e/gi, ".");
    if (
      !decodedHost ||
      decodedHost === "." ||
      decodedHost === ".." ||
      decodedHost.startsWith(".") ||
      decodedHost.endsWith(".") ||
      decodedHost.includes("..")
    ) {
      return false;
    }
    return true;
  }

  function hasTraversalSegments(part) {
    if (!part) return false;
    const segs = part.split(/\/|%2f/i);
    for (let i = 0; i < segs.length; i += 1) {
      const normalized = segs[i].replace(/%2e/gi, ".");
      if (normalized === "." || normalized === "..") return true;
    }
    return false;
  }

  const clean = raw.split(/[?#]/)[0] || "";
  if (/%5c/i.test(clean)) return false;
  if (lower.startsWith("https://") || lower.startsWith("http://")) {
    const afterScheme = clean.slice(clean.indexOf("://") + 3);
    if (!afterScheme) return false;
    const slashIdx = afterScheme.indexOf("/");
    if (slashIdx >= 0) {
      const authority = afterScheme.slice(0, slashIdx);
      const path = afterScheme.slice(slashIdx + 1);
      return isSafeHttpAuthority(authority) && !hasTraversalSegments(path);
    }
    return isSafeHttpAuthority(afterScheme);
  }
  if (raw.startsWith("/") && !raw.startsWith("//")) {
    if (/^\/%2f/i.test(clean)) return false;
    return !hasTraversalSegments(clean.slice(1));
  }
  return false;
}

function isSafeRedirectUrl(raw) {
  if (typeof raw !== "string") return false;
  const lower = raw.toLowerCase();
  if (
    !lower.startsWith("http://") &&
    !lower.startsWith("https://") &&
    !(raw.startsWith("/") && !raw.startsWith("//"))
  ) {
    return false;
  }
  return isSafeAssetUrl(raw);
}

function showBlockingError(message) {
  if (passwordGate) passwordGate.hidden = true;
  if (viewerBar) viewerBar.hidden = true;
  if (oemLoadingLogoEl) oemLoadingLogoEl.hidden = true;
  if (capabilityBanner && capabilityText) {
    capabilityBanner.dataset.severity = "blocking";
    capabilityText.textContent = message;
    capabilityBanner.hidden = false;
  }
  showStatusNotice(message, "error");
}

function applyFavicon(faviconUrl) {
  const trimmed = nonEmpty(faviconUrl);
  if (!trimmed || !isSafeAssetUrl(trimmed)) return;
  let link = document.querySelector('link[rel="icon"]');
  if (!link) {
    link = document.createElement("link");
    link.rel = "icon";
    document.head.append(link);
  }
  link.href = trimmed;
}

function applyOemLoadingLogo(logoUrl) {
  if (!oemLoadingLogoEl) return;
  const trimmed = nonEmpty(logoUrl);
  if (trimmed && isSafeAssetUrl(trimmed)) {
    oemLoadingLogoEl.src = trimmed;
    oemLoadingLogoEl.hidden = false;
    if (statusWrap) statusWrap.dataset.oemLogo = "true";
  } else {
    oemLoadingLogoEl.removeAttribute("src");
    oemLoadingLogoEl.hidden = true;
    if (statusWrap) delete statusWrap.dataset.oemLogo;
  }
}

function applyOemLoginBg(bgUrl) {
  if (!passwordGate) return;
  const trimmed = nonEmpty(bgUrl);
  if (trimmed && isSafeAssetUrl(trimmed)) {
    passwordGate.style.backgroundImage = `url("${trimmed.replace(/"/g, '\\"')}")`;
    passwordGate.dataset.hasBg = "true";
  } else {
    passwordGate.style.backgroundImage = "";
    delete passwordGate.dataset.hasBg;
  }
}

function applyMobileViewportScale(mobileScale) {
  const meta = document.querySelector('meta[name="viewport"]');
  if (!meta) return;
  meta.setAttribute(
    "content",
    mobileScale === false ? "width=1280" : "width=device-width, initial-scale=1",
  );
}

function applyWatermark(text) {
  const trimmed = nonEmpty(text);
  watermarkLayer.replaceChildren();
  if (!trimmed) {
    watermarkLayer.hidden = true;
    return;
  }
  for (let i = 0; i < 16; i += 1) {
    const item = document.createElement("span");
    item.className = "watermark-item";
    item.textContent = trimmed;
    watermarkLayer.append(item);
  }
  watermarkLayer.hidden = false;
}

function checkClientIframeAccess(deployment) {
  const accessMode = deployment?.accessMode;
  if (!accessMode || accessMode === "directAndIframe") return true;
  let inIframe = false;
  try {
    inIframe = window.self !== window.top;
  } catch {
    inIframe = true;
  }
  if (!inIframe) return true;
  if (accessMode === "directOnly") {
    return false;
  }
  if (accessMode === "iframeWhitelist") {
    const whitelist = Array.isArray(deployment.iframeWhitelist) ? deployment.iframeWhitelist : [];
    const allowedOrigins = new Set();
    for (const raw of whitelist) {
      try {
        const parsed = new URL(raw);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          allowedOrigins.add(parsed.origin);
        }
      } catch {
        // ignore invalid entries
      }
    }
    if (allowedOrigins.size === 0) return false;
    try {
      const refOrigin = document.referrer ? new URL(document.referrer).origin : "";
      return Boolean(refOrigin && (refOrigin === location.origin || allowedOrigins.has(refOrigin)));
    } catch {
      return false;
    }
  }
  return true;
}

function extractInitialParams(url) {
  const params = {};
  for (const [key, value] of url.searchParams.entries()) {
    if (!RESERVED_PARAMS.has(key) && key) {
      params[key] = value;
    }
  }
  return params;
}

function guestSessionKey(projectKey) {
  return `dt:guest-session:${projectKey}`;
}

function isGuestAuthenticated(projectKey) {
  try {
    return sessionStorage.getItem(guestSessionKey(projectKey)) === "1";
  } catch {
    return false;
  }
}

function guestTokenKey(projectKey) {
  return `dt:guest-token:${projectKey}`;
}

function getGuestToken(projectKey) {
  try {
    return sessionStorage.getItem(guestTokenKey(projectKey)) || "";
  } catch {
    return "";
  }
}

function setGuestAuthenticated(projectKey, ok, token = "") {
  try {
    if (ok) {
      sessionStorage.setItem(guestSessionKey(projectKey), "1");
      sessionStorage.setItem("dt:guest-session", "1");
      if (token) {
        sessionStorage.setItem(guestTokenKey(projectKey), token);
      }
    } else {
      sessionStorage.removeItem(guestSessionKey(projectKey));
      sessionStorage.removeItem(guestTokenKey(projectKey));
      sessionStorage.removeItem("dt:guest-session");
      localStorage.removeItem("dt:guest-session");
    }
  } catch {
    // ignore storage restrictions
  }
}

function awaitPasswordGate(projectKey, expectedPassword, displayTitle, slug = "") {
  return new Promise((resolve) => {
    passwordInput.value = "";
    passwordError.hidden = true;
    passwordError.textContent = "";
    const titleEl = passwordGate.querySelector(".password-title");
    if (titleEl) {
      titleEl.textContent = displayTitle ? `${displayTitle} · 访客验证` : "访客验证";
    }
    passwordGate.hidden = false;
    hideStatusHud();
    passwordInput.focus();

    const finishSuccess = (token = "") => {
      setGuestAuthenticated(projectKey, true, token);
      verifiedGuestPassword = token;
      passwordGate.hidden = true;
      passwordForm.removeEventListener("submit", onSubmit);
      resolve();
    };

    const showFailure = (msg) => {
      passwordError.textContent = msg || "访问密码不正确，请重试。";
      passwordError.hidden = false;
      passwordInput.select();
    };

    const onSubmit = async (event) => {
      event.preventDefault();
      const candidate = passwordInput.value;
      // Online published projects verify passwords server-side against `publications_vault`
      // so plaintext passwords are never shipped in public `DTPJ`.
      if (slug && !projectKey.startsWith("offline:")) {
        try {
          const resp = await fetch(`/api/public/projects/${encodeURIComponent(slug)}/guest-auth`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password: candidate }),
          });
          if (resp.ok) {
            const data = await resp.json();
            finishSuccess(typeof data?.token === "string" ? data.token : "");
            return;
          }
          const data = await resp.json().catch(() => ({}));
          showFailure(typeof data?.error === "string" ? data.error : "访问密码不正确，请重试。");
        } catch {
          showFailure("访客验证请求失败，请检查网络连接后重试。");
        }
        return;
      }
      if (candidate === expectedPassword) {
        finishSuccess("");
      } else {
        showFailure("访问密码不正确，请重试。");
      }
    };
    passwordForm.addEventListener("submit", onSubmit);
  });
}

async function fetchDtpjWithMeta(url, errorLabel) {
  const response = await fetch(url, {
    cache: "no-store",
    headers: { Accept: FLATBUFFERS_CONTENT_TYPE },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${errorLabel} failed with ${response.status}`);
  const wsUrl = response.headers.get("x-dt-realtime-ws");
  const wtUrl = response.headers.get("x-dt-realtime-wt");
  const certSha256Hex = response.headers.get("x-dt-wt-cert-sha256");
  const discovery = wsUrl ? { wsUrl, wtUrl, certSha256Hex } : null;
  return {
    project: decodePublishedProject(await response.arrayBuffer()),
    discovery,
  };
}

async function fetchDtpjBuffer(url, errorLabel) {
  const loaded = await fetchDtpjWithMeta(url, errorLabel);
  return loaded ? loaded.project : null;
}

async function loadProjectBySlug(slug) {
  const loaded = await fetchDtpjWithMeta(
    `/api/public/projects/${encodeURIComponent(slug)}`,
    "Published scene request",
  );
  if (!loaded) return null;
  latestRealtimeDiscovery = loaded.discovery;
  return loaded.project;
}

async function loadDeploymentById(projectId) {
  return fetchDtpjBuffer(
    `/api/projects/${encodeURIComponent(projectId)}/deployment`,
    "Deployment request",
  );
}

async function loadManifestByUrl(manifestParam) {
  const resolved = new URL(manifestParam, location.href);
  if (resolved.origin !== location.origin) {
    throw new Error("仅支持同源部署文件地址。");
  }
  return fetchDtpjBuffer(resolved.href, "Deployment file request");
}

function acquireOfflineBroadcastSlot(sourceKey, sessionId, maxConcurrency) {
  return new Promise((resolve) => {
    if (typeof BroadcastChannel !== "function") {
      resolve({
        state: {
          allowed: true,
          activeCount: 1,
          maxConcurrency,
          ttlSec: 30,
          cloudRenderEnabled: true,
        },
        release: () => {},
      });
      return;
    }
    const channel = new BroadcastChannel(`dt:cloud-sim:${sourceKey}`);
    const peers = new Set([sessionId]);
    const onMessage = (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "ping" && msg.sessionId && msg.sessionId !== sessionId) {
        peers.add(msg.sessionId);
        channel.postMessage({ type: "pong", sessionId });
      } else if (msg.type === "pong" && msg.sessionId) {
        peers.add(msg.sessionId);
      } else if (msg.type === "release" && msg.sessionId) {
        peers.delete(msg.sessionId);
      }
    };
    channel.addEventListener("message", onMessage);
    channel.postMessage({ type: "ping", sessionId });
    window.setTimeout(() => {
      const activeCount = peers.size;
      const allowed = activeCount <= maxConcurrency;
      if (!allowed) {
        channel.postMessage({ type: "release", sessionId });
        channel.removeEventListener("message", onMessage);
        channel.close();
      }
      resolve({
        state: {
          allowed,
          activeCount,
          maxConcurrency,
          ttlSec: 30,
          cloudRenderEnabled: true,
        },
        release: () => {
          try {
            channel.postMessage({ type: "release", sessionId });
            channel.removeEventListener("message", onMessage);
            channel.close();
          } catch {
            // ignore channel close errors
          }
        },
      });
    }, 80);
  });
}

async function postCloudSession(slug, sessionId, action) {
  const reqBytes = encodeCloudSessionRequest(sessionId, action);
  const response = await fetch(
    `/api/public/projects/${encodeURIComponent(slug)}/cloud-session`,
    {
      method: "POST",
      headers: {
        "Content-Type": FLATBUFFERS_CONTENT_TYPE,
        Accept: FLATBUFFERS_CONTENT_TYPE,
      },
      body: reqBytes,
      keepalive: action === "release",
    },
  );
  if (!response.ok) {
    throw new Error(`Cloud session request failed with ${response.status}`);
  }
  return decodeCloudSessionResponse(await response.arrayBuffer());
}

async function acquireCloudSession(slug, sourceKey, deployment, cloudSim) {
  const sessionId =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const maxConcurrency = Math.max(
    1,
    Math.min(64, Number(deployment?.cloudMaxConcurrency ?? cloudSim?.maxConcurrency ?? 4)),
  );
  const configuredOverflow =
    nonEmpty(deployment?.cloudOverflowUrl) || nonEmpty(cloudSim?.overflowRedirectUrl);

  if (slug) {
    const res = await postCloudSession(slug, sessionId, "acquire");
    if (!res.allowed) {
      return {
        allowed: false,
        state: res,
        overflowUrl: nonEmpty(res.overflowUrl) || configuredOverflow,
        cleanup: () => {},
      };
    }
    const timer = window.setInterval(() => {
      void postCloudSession(slug, sessionId, "heartbeat").catch(() => {});
    }, 10_000);
    return {
      allowed: true,
      state: res,
      overflowUrl: nonEmpty(res.overflowUrl) || configuredOverflow,
      cleanup: () => {
        window.clearInterval(timer);
        const bytes = encodeCloudSessionRequest(sessionId, "release");
        const endpoint = `/api/public/projects/${encodeURIComponent(slug)}/cloud-session`;
        if (typeof navigator.sendBeacon === "function") {
          const blob = new Blob([bytes], { type: FLATBUFFERS_CONTENT_TYPE });
          if (navigator.sendBeacon(endpoint, blob)) return;
        }
        void postCloudSession(slug, sessionId, "release").catch(() => {});
      },
    };
  }

  const offlineSlot = await acquireOfflineBroadcastSlot(sourceKey, sessionId, maxConcurrency);
  return {
    allowed: offlineSlot.state.allowed,
    state: offlineSlot.state,
    overflowUrl: configuredOverflow,
    cleanup: offlineSlot.release,
  };
}

function disposeCurrentPlayer() {
  stopLoaderStages();
  if (realtimeCleanup) {
    realtimeCleanup();
    realtimeCleanup = null;
  }
  if (cloudCleanup) {
    cloudCleanup();
    cloudCleanup = null;
  }
  if (viewerCleanup) {
    viewerCleanup();
    viewerCleanup = null;
  }
  if (activePlayer) {
    activePlayer.dispose();
    activePlayer = null;
  }
  syncLight3dPlottingOverlay(false, null);
}

function has3dSceneContent(project) {
  const boards = Array.isArray(project.boards) ? project.boards : [];
  return boards.some((board) => {
    const scene = board?.scene;
    if (!scene) return false;
    if (scene.view === "scene") return true;
    const layers = Array.isArray(scene.cuboids) ? scene.cuboids : [];
    return layers.some(
      (l) => Boolean(l?.twinScene) || l?.presetId === "3d-whaletwin" || l?.presetId?.startsWith("3d-whaletwin"),
    );
  });
}

function findLight3dSettings(project) {
  const boards = Array.isArray(project.boards) ? project.boards : [];
  for (const board of boards) {
    const scene = board?.scene;
    if (scene?.sceneSettings?.light3d) return scene.sceneSettings.light3d;
    for (const layer of scene?.cuboids ?? []) {
      if (layer?.twinScene?.sceneSettings?.light3d) {
        return layer.twinScene.sceneSettings.light3d;
      }
    }
  }
  return undefined;
}

function applyLight3dOverride(project, enableLight3d) {
  const mode = enableLight3d ? "on" : "off";
  if (project && "wires" in project) {
    project.wires = undefined;
    delete project.wires;
  }
  const boards = Array.isArray(project.boards) ? project.boards : [];
  for (const board of boards) {
    if (board?.scene?.sceneSettings?.light3d) {
      board.scene.sceneSettings.light3d.mode = mode;
    }
    for (const layer of board?.scene?.cuboids ?? []) {
      if (layer?.twinScene?.sceneSettings?.light3d) {
        layer.twinScene.sceneSettings.light3d.mode = mode;
      }
    }
  }
}

function awaitLight3dPrompt() {
  return new Promise((resolve) => {
    if (!light3dPrompt || !light3dFullBtn || !light3dLiteBtn) {
      resolve(false);
      return;
    }
    light3dPrompt.hidden = false;
    const cleanup = (choice) => {
      light3dPrompt.hidden = true;
      light3dFullBtn.removeEventListener("click", onFull);
      light3dLiteBtn.removeEventListener("click", onLite);
      resolve(choice);
    };
    const onFull = () => cleanup(false);
    const onLite = () => cleanup(true);
    light3dFullBtn.addEventListener("click", onFull);
    light3dLiteBtn.addEventListener("click", onLite);
  });
}

function hasRemoteCompanionQuery(search) {
  return /[?&](remoteApp|remote_app|companionApp|companion_app)=1\b/i.test(search || "");
}

function collectActivePlottingNodes(board) {
  const scene = board?.scene;
  if (!scene) return [];
  const result = [];
  const collectFromNodes = (nodes) => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (node && PLOTTING_NODE_KINDS.has(node.kind) && node.visible !== false) {
        result.push(node);
      }
    }
  };
  collectFromNodes(scene.nodes);
  if (Array.isArray(scene.cuboids)) {
    for (const layer of scene.cuboids) {
      if (!layer || layer.hidden) continue;
      collectFromNodes(layer.twinScene?.nodes);
    }
  }
  return result;
}

function syncLight3dPlottingOverlay(active, board) {
  if (!light3dPlottingOverlay) return;
  light3dPlottingOverlay.replaceChildren();
  if (!active || !board) {
    light3dPlottingOverlay.hidden = true;
    return;
  }
  const plottingNodes = collectActivePlottingNodes(board);
  if (plottingNodes.length === 0) {
    light3dPlottingOverlay.hidden = true;
    return;
  }
  for (const node of plottingNodes) {
    const chip = document.createElement("span");
    chip.className = "twin-plotting-layer";
    chip.dataset.layerKind = "plotting";
    if (node.id) {
      chip.dataset.nodeId = String(node.id);
    }
    chip.dataset.nodeKind = String(node.kind);
    chip.textContent = nonEmpty(node.name) || String(node.kind);
    light3dPlottingOverlay.append(chip);
  }
  light3dPlottingOverlay.hidden = false;
}

function applyLight3dDomState(active) {
  if (canvas) {
    canvas.dataset.light3d = active ? "true" : "false";
  }
  if (viewport) {
    viewport.dataset.light3d = active ? "active" : "inactive";
  }
}

function renderDebugHud(telemetry, capabilities, light3dActiveOverride) {
  if (!debugHud) return;
  const evalResult = evaluateTelemetryThresholds(telemetry, capabilities, undefined, light3dActiveOverride);
  const fps = telemetry ? telemetry.fps.toFixed(1) : "--";
  const drawCalls = telemetry?.drawCalls ?? 0;
  const vertices = telemetry?.vertices ?? 0;
  const maxTex = telemetry?.maxTexturePx ?? 0;
  const memMb = (telemetry?.memoryMb ?? 0).toFixed(1);
  const gpu = telemetry?.gpuTier || capabilities?.gpuTier || "--";
  const backend = telemetry?.backend || "--";
  const pipeline = evalResult.pipeline === "deferredPrepass" ? "Deferred PrePass" : "Forward";
  const originDist = (telemetry?.originDistanceM ?? 0).toFixed(1);
  const mercator = telemetry?.mercatorClamped ? "Clamped" : "OK";
  const lines = [
    `FPS: ${fps} | Backend: ${backend}`,
    `DrawCalls: ${drawCalls} / 1000 | Vertices: ${vertices} / 1000000`,
    `MaxTexture: ${maxTex}px / 1024px | Mem: ${memMb} MB`,
    `GPU: ${gpu}`,
    `Pipeline: ${pipeline} (FX:${evalResult.highCostFxCount}) | Light-3D: ${evalResult.light3dActive ? "Active" : "Off"}`,
    `ENU Origin: ${originDist}m | Mercator ±85°: ${mercator}`,
    `Realtime: ${latestRealtimeStatus.engine} / ${latestRealtimeStatus.transport} (${latestRealtimeStatus.state})`,
  ];
  debugHud.replaceChildren();
  const title = document.createElement("div");
  title.className = "debug-hud-title";
  title.textContent = "3D 性能与诊断 HUD (Ctrl+.)";
  debugHud.append(title);
  for (const line of lines) {
    const row = document.createElement("div");
    row.className = "debug-hud-row";
    row.textContent = line;
    debugHud.append(row);
  }
  for (const warn of evalResult.warnings) {
    const badge = document.createElement("div");
    badge.className = `debug-hud-warn ${warn.severity}`;
    badge.textContent = warn.message;
    debugHud.append(badge);
  }
}

async function launchProject(rawProject, sourceKey, slug = "", sourceInfo = null, restoreState = null) {
  disposeCurrentPlayer();
  setRealtimeStatus("none", "idle", "none", "");
  offlineLoader.hidden = true;
  if (capabilityBanner) capabilityBanner.hidden = true;
  if (debugHud) debugHud.hidden = true;
  if (cloudImeOverlay) cloudImeOverlay.hidden = true;
  if (guestBadge) guestBadge.hidden = true;
  if (guestLogoutBtn) guestLogoutBtn.hidden = true;
  if (viewerBar) delete viewerBar.dataset.guestMode;
  if (viewport) {
    delete viewport.dataset.cloudQuality;
    delete viewport.dataset.cloudResolution;
    delete viewport.dataset.cloudAspect;
    delete viewport.dataset.light3d;
  }
  if (!canvas || !canvas.isConnected) {
    canvas = document.querySelector(".scene");
  }
  if (canvas) {
    canvas.style.maxWidth = "";
    canvas.style.maxHeight = "";
    canvas.style.aspectRatio = "";
    canvas.style.margin = "";
    delete canvas.dataset.cloudScale;
    delete canvas.dataset.cloudDpr;
    delete canvas.dataset.light3d;
    delete canvas.dataset.engine;
  }

  const project = normalizePublishedPayload(rawProject);
  if (slug && !project.publishedSlug) {
    project.publishedSlug = slug;
  }
  const projectSettings = project.projectSettings ?? {};
  const otherSettings = projectSettings.otherSettings ?? {};
  const visitorConfig = projectSettings.visitorConfig ?? {};
  const deployment = project.deployment ?? projectSettings.deployment ?? {};

  const theme = otherSettings.theme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = theme;

  const resolvedTitle =
    nonEmpty(deployment.oemTitle) || nonEmpty(otherSettings.title) || project.name;
  document.title = resolvedTitle;
  titleLabel.textContent = resolvedTitle;
  applyFavicon(nonEmpty(deployment.oemNavIcon) || otherSettings.favicon);
  applyOemLoadingLogo(deployment.oemLoadingLogo);
  applyOemLoginBg(deployment.oemLoginBg);
  applyMobileViewportScale(deployment.mobileScale);

  const isPermanentValidity = deployment.validityMode === "permanent";
  const expiresAtMs = isPermanentValidity
    ? 0
    : Number(deployment.expiresAtMs || visitorConfig.validityExpiresAt || 0);
  if (!isPermanentValidity && Number.isFinite(expiresAtMs) && expiresAtMs > 0 && Date.now() > expiresAtMs) {
    showBlockingError("此发布链接已过期或已失效，请联系项目管理员续期。");
    return;
  }

  if (!checkClientIframeAccess(deployment)) {
    showBlockingError("当前嵌入来源未获授权访问此发布页面。");
    return;
  }

  const effectiveWatermark =
    deployment.watermarkEnabled === true
      ? nonEmpty(deployment.watermarkText) || resolvedTitle
      : deployment.watermarkEnabled === false
        ? ""
        : visitorConfig.watermark;
  applyWatermark(effectiveWatermark);

  const requirePassword =
    deployment.guestPasswordRequired === true ||
    (deployment.guestPasswordRequired === undefined && visitorConfig.requirePassword === true);
  const expectedPassword =
    typeof deployment.guestPassword === "string" && deployment.guestPassword
      ? deployment.guestPassword
      : typeof visitorConfig.password === "string"
        ? visitorConfig.password
        : "";

  if (requirePassword) {
    const savedToken = slug && !sourceKey.startsWith("offline:") ? getGuestToken(sourceKey) : "";
    const needsPrompt =
      slug && !sourceKey.startsWith("offline:")
        ? !savedToken && !verifiedGuestPassword
        : !isGuestAuthenticated(sourceKey);
    if (needsPrompt) {
      await awaitPasswordGate(sourceKey, expectedPassword, resolvedTitle, slug);
    } else if (savedToken) {
      verifiedGuestPassword = savedToken;
    }
  }

  const cloudSimCfg = projectSettings.cloudRenderSim;
  const cloudRenderEnabled = Boolean(deployment.cloudRenderEnabled || cloudSimCfg?.enabled);
  let activeCloudState = null;
  if (cloudRenderEnabled) {
    const slot = await acquireCloudSession(slug, sourceKey, deployment, cloudSimCfg);
    if (!slot.allowed) {
      if (slot.overflowUrl && isSafeRedirectUrl(slot.overflowUrl)) {
        window.location.replace(slot.overflowUrl);
        return;
      }
      showBlockingError(
        `当前云渲染并发人数已满（${slot.state.activeCount}/${slot.state.maxConcurrency}），请稍后重试。`,
      );
      return;
    }
    cloudCleanup = slot.cleanup;
    activeCloudState = slot.state;
  }

  const contains3d = has3dSceneContent(project);
  const isRemoteApp = hasRemoteCompanionQuery(location.search);
  const capabilities = await probeRuntimeCapabilities(
    isRemoteApp ? { companionAppFlag: true } : undefined,
  );
  if (contains3d && !capabilities.canRender3d) {
    const blockWarn = capabilities.warnings.find((w) => w.code === "no-3d-api");
    const msg =
      blockWarn?.message ??
      "当前浏览器不支持 WebGPU 或 WebGL2，无法渲染 3D 场景。请开启硬件加速或使用最新版 Chrome / Edge。";
    showBlockingError(msg);
    return;
  }

  if (contains3d && capabilityBanner && capabilityText) {
    const warns = capabilities.warnings.filter((w) => w.severity === "warning");
    if (warns.length > 0) {
      capabilityBanner.dataset.severity = "warning";
      capabilityText.textContent = warns.map((w) => w.message).join(" · ");
      capabilityBanner.hidden = false;
      if (capabilityCloseBtn) {
        capabilityCloseBtn.onclick = () => {
          capabilityBanner.hidden = true;
        };
      }
    }
  }

  let effectiveLight3dActive = false;
  let light3dSettings;
  if (contains3d) {
    light3dSettings = findLight3dSettings(project);
    const policy = evaluateLight3dPolicy(light3dSettings, capabilities);
    if (policy.promptRequired) {
      const enableLite = await awaitLight3dPrompt();
      applyLight3dOverride(project, enableLite);
      effectiveLight3dActive = enableLite;
    } else {
      effectiveLight3dActive = policy.active;
      if (policy.active && (policy.reason === "mobileOnly" || policy.reason === "autoByPerformance")) {
        applyLight3dOverride(project, true);
      } else if (
        !policy.active &&
        policy.reason === "mobileOnly" &&
        (isRemoteApp || capabilities.platform.isCompanionApp)
      ) {
        applyLight3dOverride(project, false);
      }
    }
  }
  let currentLight3dActive = effectiveLight3dActive;
  let currentBoardObj = null;
  applyLight3dDomState(currentLight3dActive);

  let latestTelemetry = null;
  showLoadingHud({ capabilities, is3d: contains3d });

  const url = new URL(location.href);
  const requestedBoardId = restoreState?.boardId || url.searchParams.get("board");
  const initialParams = extractInitialParams(url);
  if (Array.isArray(restoreState?.params)) {
    for (const entry of restoreState.params) {
      if (entry && typeof entry.key === "string" && entry.key) {
        initialParams[entry.key] = typeof entry.value === "string" ? entry.value : String(entry.value ?? "");
      }
    }
  }

  const syncCarouselBtn = (playing) => {
    carouselBtn.textContent = playing ? "⏸" : "▶";
    carouselBtn.title = playing ? "暂停轮播" : "自动轮播";
    carouselBtn.setAttribute("aria-label", playing ? "暂停轮播" : "自动轮播");
    carouselBtn.setAttribute("aria-pressed", String(Boolean(playing)));
  };

  const syncBoardUi = (board) => {
    if (board.id) {
      selection.value = board.id;
      url.searchParams.set("board", board.id);
      history.replaceState(null, "", url);
    }
    const mode =
      (typeof activePlayer?.getDisplayMode === "function" ? activePlayer.getDisplayMode() : null) ||
      board.scene?.settings?.displayMode ||
      "stretch";
    displayModeSelection.value = mode;
  };

  const isGuestMode = deployment.guestMode === true;

  const handleGuestLogout = () => {
    setGuestAuthenticated(sourceKey, false);
    disposeCurrentPlayer();
    viewerBar.hidden = true;
    delete viewerBar.dataset.guestMode;
    if (guestBadge) guestBadge.hidden = true;
    if (guestLogoutBtn) guestLogoutBtn.hidden = true;
    if (requirePassword) {
      verifiedGuestPassword = "";
      void awaitPasswordGate(sourceKey, expectedPassword, resolvedTitle, slug).then(() =>
        launchProject(project, sourceKey, slug, sourceInfo, restoreState),
      );
    } else {
      showStatusNotice("已退出访客会话", "notice");
    }
  };

  let assetsReadyTimeout = null;
  let initialAssetGateClosed = false;
  let latestCanvasReadyInfo = null;
  const finishInitialLoading = (readyInfo) => {
    if (assetsReadyTimeout) {
      window.clearTimeout(assetsReadyTimeout);
      assetsReadyTimeout = null;
    }
    initialAssetGateClosed = true;
    hideStatusHud();
    if (oemLoadingLogoEl) oemLoadingLogoEl.hidden = true;
    const activeCanvas = readyInfo?.canvas || canvas;
    if (activeCanvas) {
      activeCanvas.dataset.engine = readyInfo?.backend ?? "webgl2";
    }
  };

  const onlineDiscovery = slug && !sourceKey.startsWith("offline:") ? latestRealtimeDiscovery : null;
  const remoteRoomIdParam = url.searchParams.get("room")?.trim() || "";
  let realtimeModule = null;
  let realtimeClientRef = null;
  let triggerRealtimeStart = null;
  const remoteRoomListeners = new Set();
  const remoteTransport =
    onlineDiscovery && onlineDiscovery.wsUrl
      ? {
          sendRemoteRoom: (roomId, role, payloadJson) => {
            realtimeClientRef?.sendRemoteRoom(roomId, role, payloadJson);
          },
          onRemoteRoomFrame: (cb) => {
            remoteRoomListeners.add(cb);
            return () => remoteRoomListeners.delete(cb);
          },
        }
      : undefined;

  const player = mountPublishedProject(canvas, project, requestedBoardId, {
    capabilities,
    initialParams,
    realtimeManaged: Boolean(onlineDiscovery?.wsUrl),
    remoteTransport,
    remoteRoomId: remoteRoomIdParam || undefined,
    onRealtimeRefresh: () => {
      realtimeClientRef?.sendControlAction("refresh");
    },
    onCanvasReplaced: (nextCanvas) => {
      canvas = nextCanvas;
    },
    onBoardChange: (board) => {
      currentBoardObj = board;
      syncBoardUi(board);
      syncLight3dPlottingOverlay(currentLight3dActive, currentBoardObj);
      if (board?.id) {
        realtimeClientRef?.subscribe({ boardId: board.id });
      }
    },
    onParamsChange: (params) => {
      if (!realtimeClientRef || !Array.isArray(params)) return;
      const pairs = params
        .filter((p) => p && typeof p.key === "string" && p.key.trim())
        .map((p) => [p.key, String(p.value ?? "")]);
      realtimeClientRef.subscribe({ params: pairs });
    },
    onStatus: (info) => {
      if (info.ready) {
        latestCanvasReadyInfo = info;
        const activeCanvas = info.canvas || canvas;
        if (activeCanvas) {
          activeCanvas.dataset.engine = info.backend ?? "webgl2";
        }
        triggerRealtimeStart?.();
        const total = info.assetProgress?.total ?? 0;
        if (total === 0 || info.allAssetsReady || info.assetProgress?.allReady || initialAssetGateClosed) {
          finishInitialLoading(info);
        } else {
          setLoaderProgress(info.assetProgress);
          if (!assetsReadyTimeout) {
            assetsReadyTimeout = window.setTimeout(() => {
              finishInitialLoading(latestCanvasReadyInfo);
            }, 12000);
          }
        }
      } else if (info.error) {
        triggerRealtimeStart?.();
        if (assetsReadyTimeout) {
          window.clearTimeout(assetsReadyTimeout);
          assetsReadyTimeout = null;
        }
        showStatusNotice(info.error, "error");
      } else if (info.stage) {
        setLoaderStage(info.stage);
      }
    },
    onAssetProgress: (progress) => {
      if (!initialAssetGateClosed) {
        setLoaderProgress(progress);
      }
    },
    onAllAssetsReady: () => {
      if (!initialAssetGateClosed && latestCanvasReadyInfo) {
        finishInitialLoading(latestCanvasReadyInfo);
      }
    },
    onTelemetry: (telemetry) => {
      latestTelemetry = telemetry;
      const bypassMobileOnly =
        (isRemoteApp || capabilities.platform.isCompanionApp) &&
        light3dSettings?.mode === "mobileOnly";
      const nextLight3dActive = bypassMobileOnly
        ? false
        : Boolean(effectiveLight3dActive || telemetry?.light3dActive);
      currentLight3dActive = nextLight3dActive;
      applyLight3dDomState(nextLight3dActive);
      syncLight3dPlottingOverlay(nextLight3dActive, currentBoardObj);
      renderDebugHud(telemetry, capabilities, bypassMobileOnly ? false : effectiveLight3dActive);
    },
    onCarouselChange: (playing) => {
      syncCarouselBtn(playing);
    },
    onMissingSlotsChange: (missingIds) => {
      missingDataBadge.hidden = !missingIds || missingIds.size === 0;
    },
    onGuestLogout: handleGuestLogout,
  });

  activePlayer = player;
  selection.replaceChildren();

  const onRealtimeControlActionEvent = (event) => {
    const detail = event?.detail;
    if (!detail || typeof detail.action !== "string" || !detail.action.trim()) return;
    realtimeClientRef?.sendControlAction(
      detail.action.trim(),
      typeof detail.sourceId === "string" ? detail.sourceId : undefined,
      typeof detail.targetId === "string" ? detail.targetId : undefined,
      typeof detail.payloadJson === "string"
        ? detail.payloadJson
        : detail.payload !== undefined
          ? JSON.stringify(detail.payload)
          : undefined,
    );
  };
  window.addEventListener("dt:realtime-control-action", onRealtimeControlActionEvent);
  window.__dtPublishPlayer = {
    setParam: (key, value) => player.setParam?.(String(key ?? ""), String(value ?? "")),
    sendControlAction: (action, sourceId, targetId, payloadJson) =>
      realtimeClientRef?.sendControlAction(action, sourceId, targetId, payloadJson) ?? "",
    getRealtimeStatus: () => ({ ...latestRealtimeStatus }),
    getRealtimeStats: () => {
      const raw = player.getRealtimeStats?.();
      if (!Array.isArray(raw) || raw.length < 4) return null;
      return {
        symbolNodes: raw[0] ?? 0,
        telemetryFramesApplied: raw[1] ?? 0,
        telemetryPosesApplied: raw[2] ?? 0,
        telemetryDatagramsRx: raw[3] ?? 0,
      };
    },
  };

  if (onlineDiscovery?.wsUrl) {
    const tableCache = new Map();
    let syncInFlight = false;
    let reauthInFlight = false;
    let controlReqCounter = 0;
    const activeSlug = slug;
    const activeRoomId = remoteRoomIdParam || activeSlug;
    let disposedRealtime = false;
    let realtimeStarted = false;
    let fallbackStartTimer = null;
    const realtimeModPromise = import("./realtime.js");

    realtimeCleanup = () => {
      disposedRealtime = true;
      if (fallbackStartTimer !== null) {
        window.clearTimeout(fallbackStartTimer);
        fallbackStartTimer = null;
      }
      realtimeClientRef?.dispose();
      realtimeClientRef = null;
      remoteRoomListeners.clear();
      setRealtimeStatus("none", "closed", "none", "");
    };

    const resolveSourceMaxRows = (sourceId, tableId) => {
      const topSources = Array.isArray(project.dataSources) ? project.dataSources : [];
      const psSources = Array.isArray(project.boards?.[0]?.scene?.projectSettings?.dataSources)
        ? project.boards[0].scene.projectSettings.dataSources
        : [];
      const sources = topSources.length > 0 ? topSources : psSources;
      const ds = sources.find((s) => {
        if (!s) return false;
        if (s.id === sourceId || s.name === sourceId) return true;
        if (typeof s.config?.channel === "string" && s.config.channel.trim() === sourceId) return true;
        return false;
      });
      if (!ds) return undefined;
      const tbl = Array.isArray(ds.tables)
        ? ds.tables.find((t) => t && (t.id === tableId || t.name === tableId))
        : undefined;
      const raw = tbl?.maxRows ?? ds.maxRows ?? ds.config?.maxRows;
      const n = Number(raw);
      return Number.isFinite(n) && n > 0 ? Math.trunc(n) : undefined;
    };

    const handleColumnarTable = (frame) => {
      if (!realtimeModule || disposedRealtime) return;
      const sourceId = frame.sourceId() || "realtime";
      const tableId = frame.tableId() || sourceId;
      const cacheKey = `${sourceId}::${tableId}`;
      const maxRows = resolveSourceMaxRows(sourceId, tableId);
      const next = realtimeModule.applyColumnarPatch(tableCache.get(cacheKey), frame, tableId, maxRows);
      tableCache.set(cacheKey, next);
      player.applyRealtimeTable?.(sourceId, next);
    };

    const handlePublicationSync = (notice) => {
      const nextRev = notice.newRevision() || "";
      if (!nextRev || nextRev === (project.publishedRevision || "")) return;
      if (deployment.syncMode === "manual") {
        if (syncRefreshBtn) {
          syncRefreshBtn.hidden = false;
          syncRefreshBtn.textContent = "有新版本可同步";
          syncRefreshBtn.dataset.pendingRevision = nextRev;
        }
        return;
      }
      if (syncInFlight) return;
      syncInFlight = true;
      const prevBoardId = player.activeBoardId;
      const prevParams = typeof player.getParams === "function" ? player.getParams() : [];
      void loadProjectBySlug(activeSlug)
        .then((fresh) => {
          if (fresh && activePlayer === player && !disposedRealtime) {
            return launchProject(fresh, sourceKey, activeSlug, sourceInfo, {
              boardId: prevBoardId,
              params: prevParams,
            });
          }
          return undefined;
        })
        .catch((err) => {
          console.warn("[publish] Realtime DTPJ hot-reload failed:", err);
        })
        .finally(() => {
          syncInFlight = false;
        });
    };

    const handleRemoteRoom = (frame) => {
      const pkt = {
        roomId: frame.roomId() || "",
        role: frame.role() || "",
        payloadJson: frame.payloadJson() || "",
      };
      for (const listener of remoteRoomListeners) {
        try {
          listener(pkt);
        } catch {
          // isolate listener errors
        }
      }
    };

    const handleControlAck = (ack) => {
      window.dispatchEvent(
        new CustomEvent("dt:realtime-control-ack", {
          detail: {
            requestId: ack.requestId() || "",
            ok: Boolean(ack.ok()),
            message: ack.message() || "",
            payloadJson: ack.payloadJson() || "",
          },
        }),
      );
    };

    const handleAuthError = (msg) => {
      if (
        requirePassword &&
        !reauthInFlight &&
        !disposedRealtime &&
        typeof msg === "string" &&
        msg.includes("invalid guest password")
      ) {
        reauthInFlight = true;
        verifiedGuestPassword = "";
        setGuestAuthenticated(sourceKey, false);
        realtimeClientRef?.dispose();
        const prevBoardId = player.activeBoardId;
        const prevParams = typeof player.getParams === "function" ? player.getParams() : [];
        void awaitPasswordGate(sourceKey, expectedPassword, resolvedTitle, activeSlug).then(() => {
          if (activePlayer === player) {
            return launchProject(project, sourceKey, activeSlug, sourceInfo, {
              boardId: prevBoardId,
              params: prevParams,
            });
          }
          return undefined;
        });
      }
    };

    const startRealtimeTransport = () => {
      if (realtimeStarted || disposedRealtime || activePlayer !== player) return;
      realtimeStarted = true;
      if (fallbackStartTimer !== null) {
        window.clearTimeout(fallbackStartTimer);
        fallbackStartTimer = null;
      }

      void realtimeModPromise
        .then((mod) => {
          if (disposedRealtime || activePlayer !== player) return;
          realtimeModule = mod;
          const sourceIds =
            typeof player.getRealtimeSourceIds === "function" ? player.getRealtimeSourceIds() : [];
          const liveParams = typeof player.getParams === "function" ? player.getParams() : [];
          const paramPairs =
            Array.isArray(liveParams) && liveParams.length > 0
              ? liveParams
                  .filter((p) => p && typeof p.key === "string" && p.key.trim())
                  .map((p) => [p.key, String(p.value ?? "")])
              : Object.entries(initialParams).map(([k, v]) => [k, String(v)]);
          const guestCredential =
            verifiedGuestPassword ||
            (requirePassword && slug && !sourceKey.startsWith("offline:") ? getGuestToken(sourceKey) : "") ||
            undefined;

          // Prefer Rust WASM publish-realtime transport (`web-transport-wasm` + `tokio-tungstenite-wasm`)
          // whenever Bevy TwinCanvas is loaded and exports `connect_realtime`.
          if (typeof player.hasRealtimeTransport === "function" && player.hasRealtimeTransport()) {
            const wasmCfg = {
              wsUrl: resolveRealtimeWsUrl(onlineDiscovery.wsUrl),
              wtUrl: onlineDiscovery.wtUrl || undefined,
              certSha256Hex: onlineDiscovery.certSha256Hex || undefined,
              slug: activeSlug,
              revision: project.publishedRevision || undefined,
              guestToken: guestCredential,
              boardId: player.activeBoardId || undefined,
              sourceIds,
              params: paramPairs,
              remoteRoomId: activeRoomId || undefined,
            };
            const onWasmFrame = (dtdfBytes) => {
              if (disposedRealtime || activePlayer !== player) return;
              try {
                const env = mod.decodeDtdfEnvelope(dtdfBytes);
                switch (env.kind()) {
                  case mod.DataFeedKind.ColumnarTableFrame: {
                    const frame = env.columnarTable();
                    if (frame) handleColumnarTable(frame);
                    break;
                  }
                  case mod.DataFeedKind.PublicationSyncNotice: {
                    const notice = env.publicationSync();
                    if (notice) handlePublicationSync(notice);
                    break;
                  }
                  case mod.DataFeedKind.RemoteRoomFrame: {
                    const frame = env.remoteRoom();
                    if (frame) handleRemoteRoom(frame);
                    break;
                  }
                  case mod.DataFeedKind.ControlActionAck: {
                    const ack = env.controlActionAck();
                    if (ack) handleControlAck(ack);
                    break;
                  }
                  case mod.DataFeedKind.Error: {
                    handleAuthError(env.errorMessage() || "");
                    break;
                  }
                  default:
                    break;
                }
              } catch (err) {
                console.warn("[publish] Failed to decode WASM-forwarded DTDF frame:", err);
              }
            };
            const onWasmStatus = (state, transport, detail) => {
              if (disposedRealtime || activePlayer !== player) return;
              setRealtimeStatus("wasm", state, transport, detail);
              if (debugHud && !debugHud.hidden) {
                renderDebugHud(latestTelemetry, capabilities, effectiveLight3dActive);
              }
              if (state === "auth_error") {
                handleAuthError(detail || "invalid guest password");
              }
            };
            if (player.connectRealtime?.(JSON.stringify(wasmCfg), onWasmFrame, onWasmStatus)) {
              realtimeClientRef = {
                subscribe: (update) => {
                  player.sendRealtimeSubscribe?.(JSON.stringify(update ?? {}));
                },
                sendControlAction: (action, sourceId, targetId, payloadJson) => {
                  controlReqCounter += 1;
                  const requestId = `req-${Date.now()}-${controlReqCounter}`;
                  player.sendRealtimeControlAction?.(
                    requestId,
                    action,
                    sourceId,
                    targetId,
                    payloadJson,
                  );
                  return requestId;
                },
                sendRemoteRoom: (roomId, role, payloadJson) => {
                  player.sendRealtimeRemoteRoom?.(roomId, role, payloadJson);
                },
                dispose: () => {
                  player.disconnectRealtime?.();
                },
              };
              setRealtimeStatus("wasm", "connecting", "none", "");
              return;
            }
          }

          // Lightweight JS fallback (`publish/dist/realtime.js`) when Bevy WASM lacks `publish-realtime`
          // or failed to boot.
          const client = new mod.PublishRealtimeClient({
            slug: activeSlug,
            revision: project.publishedRevision || undefined,
            boardId: player.activeBoardId,
            clientKind: "web",
            guestPassword: guestCredential,
            params: paramPairs,
            sourceIds,
            remoteRoomId: activeRoomId || undefined,
            discovery: onlineDiscovery,
            onStateChange: (state, transport) => {
              if (disposedRealtime || activePlayer !== player) return;
              setRealtimeStatus("js", state, transport || "none", "");
              if (debugHud && !debugHud.hidden) {
                renderDebugHud(latestTelemetry, capabilities, effectiveLight3dActive);
              }
            },
            onSymbolDictionary: (_dict, rawDtdf) => {
              player.registerRealtimeSymbols?.(rawDtdf);
            },
            onTelemetry: (_frame, rawDtdf) => {
              player.applyRealtimeTelemetry?.(rawDtdf);
            },
            onColumnarTable: handleColumnarTable,
            onPublicationSync: handlePublicationSync,
            onControlAck: handleControlAck,
            onError: handleAuthError,
            onRemoteRoom: handleRemoteRoom,
          });
          realtimeClientRef = client;
          client.start();
        })
        .catch((err) => {
          console.warn("[publish] Optional realtime module unavailable:", err);
        });
    };

    triggerRealtimeStart = startRealtimeTransport;
    if (latestCanvasReadyInfo) {
      startRealtimeTransport();
    } else {
      fallbackStartTimer = window.setTimeout(startRealtimeTransport, 4000);
    }
  }

  if (player.boards.length > 1) {
    for (const board of player.boards) {
      selection.add(new Option(board.name, board.id));
    }
    selection.value = player.activeBoardId;
    boardControls.hidden = false;
  } else {
    boardControls.hidden = true;
  }

  const activeBoardObj =
    player.boards.find((b) => b.id === player.activeBoardId) ?? player.boards[0];
  currentBoardObj = activeBoardObj ?? null;
  if (activeBoardObj) {
    syncBoardUi(activeBoardObj);
  }
  syncLight3dPlottingOverlay(currentLight3dActive, currentBoardObj);
  syncCarouselBtn(player.isCarouselPlaying());

  if (editLockBadge) {
    const code = nonEmpty(deployment.projectCode);
    if (deployment.editLocked || code) {
      editLockBadge.textContent = code ? `只读 · ${code}` : "仅查看";
      editLockBadge.hidden = false;
    } else {
      editLockBadge.hidden = true;
    }
  }

  if (isGuestMode) {
    viewerBar.dataset.guestMode = "true";
    if (guestBadge) guestBadge.hidden = false;
    if (guestLogoutBtn) guestLogoutBtn.hidden = false;
  }

  if (syncRefreshBtn) {
    syncRefreshBtn.hidden = deployment.syncMode !== "manual";
  }

  const applyCloudRuntimeSettings = () => {
    const quality = cloudQualitySelect?.value || "auto";
    const resolution = cloudResolutionSelect?.value || "";
    const aspect = cloudAspectSelect?.value || "";
    const scale = quality === "fluency" ? 0.65 : quality === "balanced" ? 0.85 : 1.0;
    const baseDpr = typeof window.devicePixelRatio === "number" && window.devicePixelRatio > 0
      ? window.devicePixelRatio
      : 1;
    const effectiveDpr = Math.max(0.5, baseDpr * scale);
    if (viewport) {
      viewport.dataset.cloudQuality = quality;
      if (resolution) viewport.dataset.cloudResolution = resolution;
      else delete viewport.dataset.cloudResolution;
      if (aspect) viewport.dataset.cloudAspect = aspect;
      else delete viewport.dataset.cloudAspect;
    }
    if (canvas) {
      canvas.dataset.cloudScale = String(scale);
      canvas.dataset.cloudDpr = effectiveDpr.toFixed(2);
      const resMatch = /^(\d+)x(\d+)$/i.exec(resolution);
      if (resMatch) {
        canvas.style.maxWidth = `${resMatch[1]}px`;
        canvas.style.maxHeight = `${resMatch[2]}px`;
      } else {
        canvas.style.maxWidth = "";
        canvas.style.maxHeight = "";
      }
      const aspectMatch = /^(\d+):(\d+)$/.exec(aspect);
      if (aspectMatch) {
        canvas.style.aspectRatio = `${aspectMatch[1]} / ${aspectMatch[2]}`;
        canvas.style.margin = "auto";
      } else {
        canvas.style.aspectRatio = "";
        canvas.style.margin = resMatch ? "auto" : "";
      }
    }
    window.dispatchEvent(
      new CustomEvent("dt:cloud-settings-changed", {
        detail: { quality, resolution, aspect, scale, dpr: effectiveDpr },
      }),
    );
  };

  if (cloudControls) {
    cloudControls.hidden = !cloudRenderEnabled;
    if (cloudRenderEnabled) {
      if (cloudStatusPill && activeCloudState) {
        cloudStatusPill.textContent = `云渲染 ${activeCloudState.activeCount}/${activeCloudState.maxConcurrency}`;
        cloudStatusPill.hidden = false;
      }
      if (cloudQualitySelect && deployment.cloudQuality) {
        cloudQualitySelect.value = deployment.cloudQuality;
      }
      if (cloudResolutionSelect && deployment.cloudResolution) {
        cloudResolutionSelect.value = deployment.cloudResolution;
      }
      if (cloudAspectSelect && deployment.cloudAspect) {
        cloudAspectSelect.value = deployment.cloudAspect;
      }
      applyCloudRuntimeSettings();
    } else if (cloudStatusPill) {
      cloudStatusPill.hidden = true;
    }
  }

  viewerBar.hidden = false;
  let pinnedHidden = deployment.showToolbar === false;
  let immersivePlayback = false;
  const updateBarVisibility = (nearBottom) => {
    viewerBar.dataset.visible = (!pinnedHidden && !immersivePlayback) || nearBottom ? "true" : "false";
    toggleBarBtn.textContent = pinnedHidden ? "固定" : "隐藏";
  };
  updateBarVisibility(!pinnedHidden);

  const onBoardSelectChange = () => {
    player.selectBoard(selection.value);
    const active = player.boards.find((b) => b.id === player.activeBoardId);
    if (active) syncBoardUi(active);
  };
  const onPrevClick = () => player.prevBoard();
  const onNextClick = () => player.nextBoard();
  const onCarouselClick = () => {
    player.setCarouselPlaying(!player.isCarouselPlaying());
    syncCarouselBtn(player.isCarouselPlaying());
  };
  const onDisplayModeChange = () => {
    player.setDisplayMode(displayModeSelection.value);
  };
  const onSyncRefreshClick = async () => {
    const deploymentId = sourceInfo?.deploymentId || "";
    const manifestUrl = sourceInfo?.manifestUrl || "";
    if (slug || deploymentId || manifestUrl) {
      if (syncRefreshBtn) {
        syncRefreshBtn.disabled = true;
        syncRefreshBtn.textContent = "同步中…";
      }
      try {
        const prevBoardId = player.activeBoardId;
        const prevParams = typeof player.getParams === "function" ? player.getParams() : [];
        const freshProject = slug
          ? await loadProjectBySlug(slug)
          : deploymentId
            ? await loadDeploymentById(deploymentId)
            : await loadManifestByUrl(manifestUrl);
        if (freshProject) {
          await launchProject(freshProject, sourceKey, slug, sourceInfo, {
            boardId: prevBoardId,
            params: prevParams,
          });
          return;
        }
      } catch (err) {
        console.warn("Manual DTPJ sync refresh failed, falling back to data refresh", err);
      } finally {
        if (syncRefreshBtn) {
          syncRefreshBtn.disabled = false;
          syncRefreshBtn.textContent = "手动刷新";
        }
      }
    }
    player.refreshData?.();
  };
  const onGuestLogoutClick = () => {
    window.dispatchEvent(new CustomEvent("dt:guest-logout", { detail: { internalDispatched: true } }));
    handleGuestLogout();
  };
  const onCloudQualityChange = () => applyCloudRuntimeSettings();
  const onCloudResolutionChange = () => applyCloudRuntimeSettings();
  const onCloudAspectChange = () => applyCloudRuntimeSettings();
  const onCloudImeToggle = () => {
    if (!cloudImeOverlay) return;
    cloudImeOverlay.hidden = !cloudImeOverlay.hidden;
    if (!cloudImeOverlay.hidden && cloudImeInput) {
      cloudImeInput.focus();
    }
  };
  const sendCloudImeText = () => {
    if (!cloudImeInput) return;
    const text = cloudImeInput.value;
    if (!text) return;
    window.dispatchEvent(new CustomEvent("dt:ime-input", { detail: { text } }));
    cloudImeInput.value = "";
    if (cloudImeOverlay) cloudImeOverlay.hidden = true;
  };
  const onCloudImeKeyDown = (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      sendCloudImeText();
    }
  };
  const onToggleBarClick = () => {
    pinnedHidden = !pinnedHidden;
    updateBarVisibility(false);
  };
  const onMouseMove = (event) => {
    updateBarVisibility(window.innerHeight - event.clientY <= 84);
  };
  const onPointerUp = (event) => {
    if (immersivePlayback && event.pointerType !== "mouse") onMouseMove(event);
  };
  const onKeyDown = (event) => {
    const tag = event.target instanceof HTMLElement ? event.target.tagName : "";
    const editable =
      tag === "INPUT" ||
      tag === "TEXTAREA" ||
      tag === "SELECT" ||
      Boolean(event.target instanceof HTMLElement && event.target.isContentEditable);
    if (editable) return;
    if (event.key === "Escape" && immersivePlayback) {
      event.preventDefault();
      leaveImmersivePlayback();
    } else if ((event.ctrlKey || event.metaKey) && event.altKey && (event.key.toLowerCase() === "h" || event.code === "KeyH")) {
      event.preventDefault();
      pinnedHidden = !pinnedHidden;
      updateBarVisibility(false);
    } else if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && (event.key === "." || event.code === "Period")) {
      event.preventDefault();
      if (debugHud) {
        debugHud.hidden = !debugHud.hidden;
        if (!debugHud.hidden) {
          renderDebugHud(latestTelemetry, capabilities, effectiveLight3dActive);
        }
      }
    } else if (event.key === "ArrowLeft" && player.boards.length > 1) {
      event.preventDefault();
      player.prevBoard();
    } else if (event.key === "ArrowRight" && player.boards.length > 1) {
      event.preventDefault();
      player.nextBoard();
    }
  };
  const fullscreenNotice = document.querySelector(".fullscreen-notice");
  let fullscreenTimer;
  let fullscreenAttempt = 0;
  const syncFullscreenButton = () => {
    const active = Boolean(document.fullscreenElement);
    fullscreenBtn.setAttribute("aria-pressed", String(active || immersivePlayback));
    fullscreenBtn.textContent = active ? "退出全屏" : immersivePlayback ? "退出沉浸" : "全屏";
  };
  const resetFullscreenUi = () => {
    fullscreenAttempt += 1;
    window.clearTimeout(fullscreenTimer);
    fullscreenNotice.hidden = true;
    if (document.fullscreenElement && immersivePlayback) {
      immersivePlayback = false;
      updateBarVisibility(false);
    }
    syncFullscreenButton();
  };
  const leaveImmersivePlayback = () => {
    immersivePlayback = false;
    resetFullscreenUi();
    updateBarVisibility(false);
  };
  const onFullscreenClick = async () => {
    if (immersivePlayback) {
      leaveImmersivePlayback();
      return;
    }
    resetFullscreenUi();
    const attempt = fullscreenAttempt;
    const entering = !document.fullscreenElement;
    const showFallback = () => {
      if (attempt !== fullscreenAttempt || entering === Boolean(document.fullscreenElement)) return;
      window.clearTimeout(fullscreenTimer);
      if (entering) {
        immersivePlayback = true;
        syncFullscreenButton();
        updateBarVisibility(false);
      }
      fullscreenNotice.textContent = !entering
        ? "请按 Esc 退出全屏。"
        : window.top === window
          ? "浏览器未允许网页全屏，已隐藏播放工具栏。可从浏览器菜单进入全屏。按 Esc 或触碰页面底部恢复工具栏。"
          : sourceKey.startsWith("offline:")
            ? "已隐藏播放工具栏。要进入浏览器全屏，请在独立浏览器中打开播放页，重新选择工程包或部署文件。"
            : "已隐藏播放工具栏。要进入浏览器全屏，请在独立浏览器中打开发布链接，再点击全屏。";
      fullscreenNotice.hidden = false;
      fullscreenTimer = window.setTimeout(resetFullscreenUi, 6500);
    };
    if (entering && (document.fullscreenEnabled === false || !viewport.requestFullscreen)) {
      showFallback();
      return;
    }
    // Some embedded webviews silently ignore the call without settling the promise.
    fullscreenTimer = window.setTimeout(showFallback, 1800);
    try {
      if (entering) await viewport.requestFullscreen();
      else await document.exitFullscreen();
      if (attempt === fullscreenAttempt && entering === Boolean(document.fullscreenElement)) {
        resetFullscreenUi();
      }
    } catch {
      showFallback();
    }
  };
  resetFullscreenUi();
  document.addEventListener("fullscreenchange", resetFullscreenUi);

  selection.addEventListener("change", onBoardSelectChange);
  prevBoardBtn.addEventListener("click", onPrevClick);
  nextBoardBtn.addEventListener("click", onNextClick);
  carouselBtn.addEventListener("click", onCarouselClick);
  displayModeSelection.addEventListener("change", onDisplayModeChange);
  if (syncRefreshBtn) syncRefreshBtn.addEventListener("click", onSyncRefreshClick);
  if (guestLogoutBtn) guestLogoutBtn.addEventListener("click", onGuestLogoutClick);
  if (cloudRenderEnabled) {
    if (cloudQualitySelect) cloudQualitySelect.addEventListener("change", onCloudQualityChange);
    if (cloudResolutionSelect) cloudResolutionSelect.addEventListener("change", onCloudResolutionChange);
    if (cloudAspectSelect) cloudAspectSelect.addEventListener("change", onCloudAspectChange);
  }
  if (cloudImeBtn) cloudImeBtn.addEventListener("click", onCloudImeToggle);
  if (cloudImeSend) cloudImeSend.addEventListener("click", sendCloudImeText);
  if (cloudImeInput) cloudImeInput.addEventListener("keydown", onCloudImeKeyDown);
  toggleBarBtn.addEventListener("click", onToggleBarClick);
  viewport.addEventListener("mousemove", onMouseMove);
  viewport.addEventListener("pointerup", onPointerUp);
  window.addEventListener("keydown", onKeyDown);
  fullscreenBtn.addEventListener("click", onFullscreenClick);

  viewerCleanup = () => {
    if (assetsReadyTimeout) {
      window.clearTimeout(assetsReadyTimeout);
      assetsReadyTimeout = null;
    }
    setLoaderProgress(null);
    selection.removeEventListener("change", onBoardSelectChange);
    prevBoardBtn.removeEventListener("click", onPrevClick);
    nextBoardBtn.removeEventListener("click", onNextClick);
    carouselBtn.removeEventListener("click", onCarouselClick);
    displayModeSelection.removeEventListener("change", onDisplayModeChange);
    if (syncRefreshBtn) syncRefreshBtn.removeEventListener("click", onSyncRefreshClick);
    if (guestLogoutBtn) guestLogoutBtn.removeEventListener("click", onGuestLogoutClick);
    if (cloudQualitySelect) cloudQualitySelect.removeEventListener("change", onCloudQualityChange);
    if (cloudResolutionSelect) cloudResolutionSelect.removeEventListener("change", onCloudResolutionChange);
    if (cloudAspectSelect) cloudAspectSelect.removeEventListener("change", onCloudAspectChange);
    if (cloudImeBtn) cloudImeBtn.removeEventListener("click", onCloudImeToggle);
    if (cloudImeSend) cloudImeSend.removeEventListener("click", sendCloudImeText);
    if (cloudImeInput) cloudImeInput.removeEventListener("keydown", onCloudImeKeyDown);
    toggleBarBtn.removeEventListener("click", onToggleBarClick);
    viewport.removeEventListener("mousemove", onMouseMove);
    viewport.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("dt:realtime-control-action", onRealtimeControlActionEvent);
    if (window.__dtPublishPlayer) {
      delete window.__dtPublishPlayer;
    }
    fullscreenBtn.removeEventListener("click", onFullscreenClick);
    document.removeEventListener("fullscreenchange", resetFullscreenUi);
    leaveImmersivePlayback();
  };
}

let offlineCleanup;
let loadingOffline = false;

async function openManifestFile(file) {
  if (loadingOffline) return;
  loadingOffline = true;
  let opened;
  try {
    opened = await openOfflineProject(file);
    const { project } = opened;
    await launchProject(
      project,
      `offline:${project.projectId || project.id || file.name}`,
      nonEmpty(project.publishedSlug),
    );
    offlineCleanup?.();
    offlineCleanup = opened.dispose;
  } catch (error) {
    opened?.dispose();
    offlineLoader.hidden = false;
    console.warn("[publish] Invalid offline project:", error);
    showStatusNotice(
      error instanceof Error ? `部署文件解析失败：${error.message}` : "部署文件解析失败。",
      "error",
    );
  } finally {
    offlineFileInput.value = "";
    loadingOffline = false;
  }
}

function setupOfflineLoader() {
  showStatusNotice("请使用项目发布链接打开，或导入离线部署文件。", "notice");
  offlineLoader.hidden = false;

  offlineFileInput.addEventListener("change", () => {
    const file = offlineFileInput.files?.[0];
    if (file) void openManifestFile(file);
  });

  viewport.addEventListener("dragover", (event) => {
    event.preventDefault();
    viewport.classList.add("drag-over");
  });
  viewport.addEventListener("dragleave", () => {
    viewport.classList.remove("drag-over");
  });
  viewport.addEventListener("drop", (event) => {
    event.preventDefault();
    viewport.classList.remove("drag-over");
    const file = event.dataTransfer?.files?.[0];
    if (file) void openManifestFile(file);
  });
}

function extractPathSlug(pathname) {
  const match = /^\/publish\/([^/]+)\/?$/.exec(pathname);
  if (!match) return "";
  const candidate = decodeURIComponent(match[1]).trim();
  if (!candidate || candidate === "index.html") return "";
  return candidate;
}

async function start() {
  const url = new URL(location.href);
  const querySlug = url.searchParams.get("project")?.trim() ?? "";
  const pathSlug = extractPathSlug(url.pathname);
  const slug = querySlug || pathSlug;
  const deploymentId = url.searchParams.get("deployment")?.trim() ?? "";
  const manifestUrl = url.searchParams.get("manifest")?.trim() ?? "";

  if (!slug && !deploymentId && !manifestUrl) {
    setupOfflineLoader();
    return;
  }

  try {
    let project = null;
    let sourceKey = "";
    if (slug) {
      project = await loadProjectBySlug(slug);
      sourceKey = `project:${slug}`;
    } else if (deploymentId) {
      project = await loadDeploymentById(deploymentId);
      sourceKey = `deployment:${deploymentId}`;
    } else if (manifestUrl) {
      project = await loadManifestByUrl(manifestUrl);
      sourceKey = `manifest:${manifestUrl}`;
    }

    if (!project) {
      showStatusNotice("此项目未发布或发布链接已失效。", "error");
      return;
    }

    await launchProject(project, sourceKey, slug, { deploymentId, manifestUrl });
  } catch (error) {
    const isExpectedInvalidInput =
      error instanceof Error &&
      (error.message.includes("仅支持同源部署") ||
        error.message.includes("发布快照") ||
        error.name === "TypeError");
    if (isExpectedInvalidInput) {
      console.warn("[publish] Rejected invalid scene URL or manifest:", error);
    } else {
      console.error(error);
    }
    showStatusNotice("场景加载失败，请刷新页面重试。", "error");
  }
}

window.addEventListener("pagehide", () => {
  disposeCurrentPlayer();
  offlineCleanup?.();
  offlineCleanup = undefined;
});
void start();
