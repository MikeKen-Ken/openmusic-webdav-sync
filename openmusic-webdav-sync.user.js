// ==UserScript==
// @name         OpenMusic - WebDAV favourite sync
// @namespace    https://qqovo.top/
// @version      1.3.0
// @description  qqovo.top（OpenMusic）收藏双向同步：通过私有 WebDAV 文件在多设备间安全合并收藏。
// @icon         https://raw.githubusercontent.com/MikeKen-Ken/openmusic-webdav-sync/main/icon.png
// @match        https://qqovo.top/*
// @run-at       document-idle
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.deleteValue
// @grant        GM.notification
// @grant        GM.xmlHttpRequest
// @connect      *
// @noframes
// @require      https://cdn.socket.io/4.8.1/socket.io.min.js
// ==/UserScript==

/*
 * Security model
 * - Prefer an app-specific WebDAV password, not your main cloud password.
 * - The server stores the JSON favourite list. Do not put secrets in it.
 * - After configuration, replace "@connect *" above with your WebDAV hostname,
 *   for example: "@connect cloud.example.com", then save the script again.
 */

(async () => {
  'use strict';

const STATE_VERSION = 1;
const MASS_DELETE_RATIO = 0.2;
const MASS_DELETE_ABS = 8;

function keyOf(song) {
  return `${String(song.source || 'netease')}:${String(song.id || '')}`;
}

function pickText(...values) {
  for (const value of values) {
    const text = String(value || '').trim();
    if (text) return text;
  }
  return '';
}

/** Prefer non-empty metadata so a sparse listing cannot wipe song fields. */
function mergeSong(preferred, fallback) {
  const a = normalizeSong(preferred);
  const b = normalizeSong(fallback);
  if (!a) return b;
  if (!b) return a;
  return {
    ...b,
    ...a,
    id: a.id,
    source: a.source || b.source,
    name: pickText(a.name, b.name),
    artist: pickText(a.artist, b.artist),
    album: pickText(a.album, b.album),
    pic: pickText(a.pic, a.picUrl, b.pic, b.picUrl),
    duration: Number(a.duration || b.duration || 0),
    lrc: pickText(a.lrc, b.lrc),
  };
}

function normalizeSong(song) {
  if (!song || song.id == null || !String(song.id).trim()) return null;
  return {
    ...song,
    id: String(song.id),
    source: String(song.source || 'netease'),
    name: String(song.name || ''),
    artist: String(song.artist || ''),
    album: String(song.album || ''),
    pic: String(song.pic || song.picUrl || ''),
    duration: Number(song.duration || 0),
    lrc: String(song.lrc || ''),
  };
}

function toMap(songs) {
  const result = {};
  for (const raw of songs || []) {
    const song = normalizeSong(raw);
    if (song) result[keyOf(song)] = song;
  }
  return result;
}

function cloneState(state) {
  const entries = {};
  for (const [key, entry] of Object.entries(state?.entries || {})) {
    entries[key] = { song: { ...entry.song }, updatedAt: Number(entry.updatedAt) };
  }
  return {
    version: STATE_VERSION,
    entries,
    tombstones: { ...(state?.tombstones || {}) },
  };
}

function normalizeState(value) {
  const state = { version: STATE_VERSION, entries: {}, tombstones: {} };
  if (!value || typeof value !== 'object') return state;
  for (const [key, entry] of Object.entries(value.entries || {})) {
    const song = normalizeSong(entry?.song);
    const updatedAt = Number(entry?.updatedAt || 0);
    if (song && key === keyOf(song) && updatedAt > 0) {
      state.entries[key] = { song, updatedAt };
    }
  }
  for (const [key, updatedAt] of Object.entries(value.tombstones || {})) {
    if (/^[^:]+:.+$/.test(key) && Number(updatedAt) > 0) {
      state.tombstones[key] = Number(updatedAt);
    }
  }
  return state;
}

function activeSongs(state) {
  const result = {};
  for (const [key, entry] of Object.entries(state.entries)) {
    if (entry.updatedAt > Number(state.tombstones[key] || 0)) result[key] = entry.song;
  }
  return result;
}

function sameKeys(left, right) {
  const a = Object.keys(left).sort();
  const b = Object.keys(right).sort();
  return a.length === b.length && a.every((key, index) => key === b[index]);
}

function unionMaps(...maps) {
  const result = {};
  for (const map of maps) {
    if (!map) continue;
    for (const [key, value] of Object.entries(map)) result[key] = value;
  }
  return result;
}

function mapFromKnown(known) {
  const result = {};
  for (const key of Object.keys(known || {})) result[key] = true;
  return result;
}

/**
 * Decide whether a site listing is complete enough to infer deletions.
 * Incomplete / truncated list_favorites responses are the main way songs vanish.
 */
function listingIntegrity(current, known, explicitRemoves = {}) {
  const knownKeys = Object.keys(known || {});
  const missing = knownKeys.filter((key) => !current[key]);
  const unexplained = missing.filter((key) => !explicitRemoves[key]);
  const knownCount = knownKeys.length;
  const currentCount = Object.keys(current || {}).length;
  const massUnexplained =
    unexplained.length >= MASS_DELETE_ABS &&
    knownCount > 0 &&
    unexplained.length / knownCount >= MASS_DELETE_RATIO;
  const collapsed =
    knownCount >= MASS_DELETE_ABS &&
    currentCount < Math.ceil(knownCount * (1 - MASS_DELETE_RATIO)) &&
    unexplained.length >= MASS_DELETE_ABS;

  let reason = null;
  if (collapsed) {
    reason = `Favourite list shrank from ${knownCount} to ${currentCount}. The listing is treated as incomplete so songs are not deleted.`;
  } else if (massUnexplained) {
    reason = `${unexplained.length} known favourites are missing from the site listing. They will be kept until the list looks complete.`;
  }

  return {
    trusted: !massUnexplained && !collapsed,
    missing,
    unexplained,
    knownCount,
    currentCount,
    reason,
  };
}

function splitPending(pending = {}) {
  const explicitAdds = {};
  const explicitRemoves = {};
  for (const [key, change] of Object.entries(pending)) {
    if (!change || !key) continue;
    if (change.op === 'add' && change.song) explicitAdds[key] = change.song;
    if (change.op === 'remove') explicitRemoves[key] = change.at || true;
  }
  return { explicitAdds, explicitRemoves };
}

/**
 * Merge this device's observations into the shared WebDAV state.
 * Input state is never mutated.
 *
 * Deletion rules (this is what prevents “lost music”):
 * - New local favourites always upload.
 * - Explicit unfavourite clicks (pending removes) always tombstone.
 * - Inferred deletes (in known, missing from listing) only when
 *   listingTrusted && inferDeletes. Auto-sync should pass inferDeletes:false.
 */
function applyLocalChanges(state, {
  current = {},
  known = {},
  pending = {},
  listingTrusted = true,
  inferDeletes = listingTrusted,
  now = Date.now(),
} = {}) {
  const next = cloneState(normalizeState(state));
  const { explicitAdds, explicitRemoves } = splitPending(pending);

  for (const [key, song] of Object.entries(explicitAdds)) {
    const normalized = mergeSong(song, current[key] || next.entries[key]?.song);
    if (normalized) next.entries[key] = { song: normalized, updatedAt: now };
  }

  for (const [key, song] of Object.entries(current)) {
    const existing = next.entries[key];
    if (!known[key]) {
      next.entries[key] = { song: mergeSong(song, existing?.song), updatedAt: now };
    } else if (existing) {
      // Refresh metadata without bumping updatedAt (avoids fighting remote tombstones).
      next.entries[key] = { song: mergeSong(song, existing.song), updatedAt: existing.updatedAt };
    }
  }

  for (const key of Object.keys(explicitRemoves)) {
    if (explicitAdds[key]) continue;
    next.tombstones[key] = Math.max(Number(next.tombstones[key] || 0), now);
  }

  if (listingTrusted && inferDeletes) {
    for (const key of Object.keys(known)) {
      if (!current[key] && !explicitAdds[key]) {
        next.tombstones[key] = Math.max(Number(next.tombstones[key] || 0), now);
      }
    }
  }

  return next;
}

function nextKnownKeys({
  previousKnown = {},
  verifiedCurrent = {},
  addedKeys = [],
  removedKeys = [],
  listingTrusted = true,
} = {}) {
  const known = mapFromKnown(previousKnown);
  for (const key of Object.keys(verifiedCurrent || {})) known[key] = true;
  for (const key of addedKeys) known[key] = true;
  for (const key of removedKeys) delete known[key];
  if (!listingTrusted) {
    for (const key of Object.keys(previousKnown || {})) {
      if (!removedKeys.includes(key)) known[key] = true;
    }
  }
  return known;
}

function diffDesired(desired = {}, current = {}) {
  const add = [];
  const remove = [];
  for (const [key, song] of Object.entries(desired)) {
    if (!current[key]) add.push(song);
  }
  for (const key of Object.keys(current)) {
    if (!desired[key]) remove.push(key);
  }
  return { add, remove };
}

function prunePending(pending = {}, { present, removedKeys = [] } = {}) {
  const next = { ...pending };
  for (const [key, change] of Object.entries(next)) {
    if (change?.op === 'add' && present?.[key]) delete next[key];
    if (change?.op === 'remove' && (removedKeys.includes(key) || (present && !present[key]))) {
      delete next[key];
    }
  }
  return next;
}

const SITE = 'qqovo.top';
  const CONFIG_KEY = 'config-v1';
  const PASSWORD_KEY = 'webdav-password-v1';
  const REMEMBER_PASSWORD_KEY = 'remember-webdav-password-v1';
  const AUTO_SYNC_KEY = 'auto-sync-favourites-v1';
  const KNOWN_KEY = 'known-favourites-v1';
  const PENDING_KEY = 'pending-changes-v1';
  const SOCKET_TIMEOUT_MS = 15_000;
  const MAX_REMOVALS_PER_SYNC = 60;
  const IMPORT_CHUNK = 80;
  const FAVOURITE_BUTTON = 'button[aria-label="收藏"],button[aria-label="取消收藏"],button[title="收藏"],button[title="取消收藏"]';

  let unlocked = null;
  let syncing = false;
  let autoSyncDebounce = null;
  let favoriteListenerInstalled = false;
  let successNoticeTimer = null;
  let ui = null;
  let recentAddClicks = 0;
  let recentRemoveClicks = 0;
  let recentClickWindow = 0;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const nextPaint = () => new Promise((resolve) => requestAnimationFrame(resolve));

  const notify = (text, title = 'QQOVO favourite sync') => {
    console.info(`[QQOVO Sync] ${text}`);
    try {
      GM.notification({ title, text, timeout: 5_000, silent: true });
    } catch {
      // Some managers block notifications unless the user enabled them.
    }
    setUiStatus(text, title.includes('attention') ? 'error' : 'info');
  };

  function showNotice(text, tone = 'success') {
    if (!ui) return;
    clearTimeout(successNoticeTimer);
    ui.successNotice.textContent = text;
    ui.successNotice.dataset.tone = tone;
    ui.successNotice.dataset.visible = 'true';
    successNoticeTimer = setTimeout(() => {
      if (ui) ui.successNotice.dataset.visible = 'false';
    }, 5_000);
  }

  function notifySuccess(text) {
    notify(text);
    showNotice(text);
  }

  function notifyProgress(text) {
    showNotice(text, 'progress');
    setUiStatus(text);
  }

  function setUiStatus(text, tone = 'info') {
    if (!ui) return;
    ui.status.textContent = text;
    ui.status.dataset.tone = tone;
    const busy = syncing || !unlocked;
    ui.sync.disabled = busy;
    ui.upload.disabled = busy;
    ui.download.disabled = busy;
  }

  function createUi() {
    if (ui || !document.body) return;
    const host = document.createElement('div');
    host.id = 'qqovo-webdav-sync';
    host.innerHTML = `
      <style>
        #qqovo-webdav-sync{position:fixed;left:18px;bottom:18px;z-index:2147483647;font:13px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;color:#f8fafc}
        #qqovo-webdav-sync button,#qqovo-webdav-sync input{font:inherit}
        #qqovo-webdav-sync .qws-trigger{border:1px solid #fb7185;background:linear-gradient(135deg,#e11d48,#be123c);color:#fff;border-radius:999px;padding:10px 14px;box-shadow:0 10px 30px #0008;cursor:pointer;font-weight:700}
        #qqovo-webdav-sync .qws-panel{display:none;position:absolute;left:0;bottom:50px;width:min(360px,calc(100vw - 28px));padding:16px;border:1px solid #ffffff24;border-radius:16px;background:#10131ddd;backdrop-filter:blur(18px);box-shadow:0 20px 60px #0009}
        #qqovo-webdav-sync[data-open="true"] .qws-panel{display:block}
        #qqovo-webdav-sync h2{margin:0 0 4px;font-size:15px} #qqovo-webdav-sync p{margin:0 0 12px;color:#cbd5e1;font-size:12px}
        #qqovo-webdav-sync .qws-close{border:0;background:transparent;color:#cbd5e1;font-size:24px;line-height:1;cursor:pointer;padding:0 3px}
        #qqovo-webdav-sync label{display:block;margin:9px 0 4px;color:#e2e8f0;font-size:12px;font-weight:600}
        #qqovo-webdav-sync input{box-sizing:border-box;width:100%;border:1px solid #ffffff28;border-radius:8px;background:#020617b8;color:#fff;padding:8px 9px;outline:none}
        #qqovo-webdav-sync label.qws-remember{display:flex;align-items:center;gap:7px;color:#cbd5e1;font-weight:400} #qqovo-webdav-sync label.qws-remember input{width:auto;margin:0;padding:0}
        #qqovo-webdav-sync input:focus{border-color:#fb7185} #qqovo-webdav-sync .qws-actions{display:flex;gap:8px;margin-top:14px;flex-wrap:wrap}
        #qqovo-webdav-sync .qws-actions button{border:0;border-radius:8px;padding:8px 10px;color:#fff;cursor:pointer;background:#334155} #qqovo-webdav-sync .qws-actions button.qws-primary{background:#e11d48;font-weight:700}
        #qqovo-webdav-sync .qws-actions button.qws-danger{background:#7f1d1d}
        #qqovo-webdav-sync .qws-actions button:disabled{opacity:.5;cursor:not-allowed} #qqovo-webdav-sync .qws-status{margin-top:12px;padding:8px;border-radius:8px;background:#0f172a;color:#cbd5e1;font-size:12px}
        #qqovo-webdav-sync .qws-status[data-tone="error"]{background:#450a0a;color:#fecaca} #qqovo-webdav-sync .qws-note{margin-top:10px;color:#94a3b8;font-size:11px}
        #qqovo-webdav-sync .qws-confirm{display:none;position:absolute;inset:0;padding:18px;border-radius:16px;background:#0f172af5;z-index:2} #qqovo-webdav-sync[data-confirm-open="true"] .qws-confirm{display:block}
        #qqovo-webdav-sync .qws-success-notice{position:absolute;left:0;bottom:52px;width:max-content;max-width:min(360px,calc(100vw - 36px));box-sizing:border-box;padding:10px 12px;border:1px solid #86efac;background:#14532ddd;color:#dcfce7;border-radius:10px;box-shadow:0 12px 30px #0008;opacity:0;transform:translateY(8px);pointer-events:none;transition:opacity .2s ease,transform .2s ease;z-index:3;font-size:12px;font-weight:600}
        #qqovo-webdav-sync .qws-success-notice[data-visible="true"]{opacity:1;transform:translateY(0)}
        #qqovo-webdav-sync .qws-success-notice[data-tone="progress"]{border-color:#7dd3fc;background:#0c4a6edd;color:#e0f2fe}
        #qqovo-webdav-sync .qws-success-notice[data-tone="error"]{border-color:#fca5a5;background:#7f1d1ddd;color:#fee2e2}
      </style>
      <section class="qws-panel" aria-label="WebDAV favourite sync">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px">
          <h2>Favourite sync</h2>
          <button class="qws-close" type="button" aria-label="Close sync panel" title="Close">×</button>
        </div>
        <p>Uses your private WebDAV file. Passwords stay in this tab. Auto-sync never deletes from a partial list.</p>
        <label>WebDAV file URL (HTTPS)</label>
        <input class="qws-url" type="url" placeholder="https://cloud.example.com/dav/openmusic/favourites.json" autocomplete="url">
        <label>Dedicated WebDAV username</label>
        <input class="qws-user" type="text" autocomplete="username">
        <label>WebDAV app password</label>
        <input class="qws-password" type="password" name="qqovo-webdav-app-password" autocomplete="new-password" readonly data-lpignore="true" data-1p-ignore="true" data-bwignore="true">
        <label class="qws-remember"><input class="qws-remember-password" type="checkbox" checked> Remember this password on this device</label>
        <label class="qws-remember"><input class="qws-auto-sync" type="checkbox"> Auto-sync when favourites change</label>
        <div class="qws-actions"><button class="qws-primary qws-connect" type="button">Save settings</button></div>
        <div class="qws-actions">
          <button class="qws-upload" type="button" disabled>Upload</button>
          <button class="qws-download" type="button" disabled>Download</button>
          <button class="qws-sync" type="button" disabled>Sync</button>
        </div>
        <div class="qws-actions"><button class="qws-danger qws-forget" type="button">Forget this device</button></div>
        <div class="qws-status" data-tone="info">Set up this device to start syncing.</div>
        <div class="qws-note">Upload replaces remote data. Download replaces local data. Sync merges both. Auto-sync only removes songs you explicitly unfavourite. Truncated favourite lists never wipe the WebDAV file. Never use your main cloud password.</div>
        <section class="qws-confirm" aria-live="polite">
          <h2 class="qws-confirm-title"></h2>
          <p class="qws-confirm-text"></p>
          <div class="qws-actions">
            <button class="qws-primary qws-confirm-accept" type="button">Continue</button>
            <button class="qws-confirm-cancel" type="button">Cancel</button>
          </div>
        </section>
      </section>
      <div class="qws-success-notice" role="status" aria-live="polite" data-visible="false"></div>
      <button class="qws-trigger" type="button" aria-expanded="false">♡ Sync</button>`;
    document.body.append(host);
    ui = {
      host,
      trigger: host.querySelector('.qws-trigger'),
      url: host.querySelector('.qws-url'),
      user: host.querySelector('.qws-user'),
      password: host.querySelector('.qws-password'),
      rememberPassword: host.querySelector('.qws-remember-password'),
      autoSync: host.querySelector('.qws-auto-sync'),
      connect: host.querySelector('.qws-connect'),
      upload: host.querySelector('.qws-upload'),
      download: host.querySelector('.qws-download'),
      sync: host.querySelector('.qws-sync'),
      forget: host.querySelector('.qws-forget'),
      close: host.querySelector('.qws-close'),
      status: host.querySelector('.qws-status'),
      successNotice: host.querySelector('.qws-success-notice'),
      confirmTitle: host.querySelector('.qws-confirm-title'),
      confirmText: host.querySelector('.qws-confirm-text'),
      confirmAccept: host.querySelector('.qws-confirm-accept'),
      confirmCancel: host.querySelector('.qws-confirm-cancel'),
      pendingAction: null,
    };
    ui.trigger.addEventListener('click', () => openPanel());
    ui.close.addEventListener('click', closePanel);
    ui.password.addEventListener('focus', () => ui.password.removeAttribute('readonly'), { once: true });
    ui.connect.addEventListener('click', () => void unlockFromUi());
    ui.autoSync.addEventListener('change', async () => {
      await GM.setValue(AUTO_SYNC_KEY, ui.autoSync.checked);
      configureAutoSync();
      setUiStatus(ui.autoSync.checked
        ? 'Auto-sync enabled. It runs after you favourite or unfavourite a song.'
        : 'Auto-sync disabled.');
    });
    ui.upload.addEventListener('click', () => openConfirmation('upload'));
    ui.download.addEventListener('click', () => openConfirmation('download'));
    ui.forget.addEventListener('click', () => openConfirmation('forget'));
    ui.sync.addEventListener('click', () => void syncNow());
    ui.confirmAccept.addEventListener('click', () => void runConfirmedAction());
    ui.confirmCancel.addEventListener('click', closeConfirmation);
    void loadUiConfig();
    installFavoriteAutoSyncListener();
  }

  function openPanel() {
    createUi();
    if (!ui) return;
    ui.host.dataset.open = 'true';
    ui.trigger.setAttribute('aria-expanded', 'true');
    ui.url.focus();
  }

  function closePanel() {
    if (!ui) return;
    closeConfirmation();
    ui.host.dataset.open = 'false';
    ui.trigger.setAttribute('aria-expanded', 'false');
  }

  async function loadUiConfig() {
    const [config, savedPassword, rememberPassword, autoSync] = await Promise.all([
      GM.getValue(CONFIG_KEY, {}),
      GM.getValue(PASSWORD_KEY, ''),
      GM.getValue(REMEMBER_PASSWORD_KEY, true),
      GM.getValue(AUTO_SYNC_KEY, false),
    ]);
    if (!ui) return;
    ui.url.value = config.url || '';
    ui.user.value = config.username || '';
    ui.password.value = savedPassword || '';
    ui.rememberPassword.checked = Boolean(rememberPassword);
    ui.autoSync.checked = Boolean(autoSync);
    if (config?.url && config?.username && savedPassword) {
      unlocked = { config, webdavPassword: savedPassword };
      ui.trigger.textContent = '♡ Sync · on';
      configureAutoSync();
      setUiStatus('Ready. Choose Upload, Download, or Sync.');
    } else {
      setUiStatus('Enter WebDAV settings once to start syncing.');
    }
  }

  function gmRequest(details) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn) => (value) => {
        if (settled) return;
        settled = true;
        fn(value);
      };
      const request = GM.xmlHttpRequest({
        ...details,
        onload: finish(resolve),
        onerror: finish(() => reject(new Error('WebDAV request failed. Check the URL and CORS/connect permission.'))),
        ontimeout: finish(() => reject(new Error('WebDAV request timed out.'))),
      });
      if (request && typeof request.then === 'function') {
        request.then(finish(resolve), finish(reject));
      }
    });
  }

  async function davRequest(method, headers = {}, data) {
    if (!unlocked) throw new Error('Save WebDAV settings first.');
    return gmRequest({
      method,
      url: unlocked.config.url,
      data,
      user: unlocked.config.username,
      password: unlocked.webdavPassword,
      headers,
      timeout: 20_000,
    });
  }

  function header(response, name) {
    const matched = String(response.responseHeaders || '').match(new RegExp(`^${name}:\\s*(.+)$`, 'im'));
    return matched ? matched[1].trim() : '';
  }

  function responseBody(response) {
    return response.responseText ?? response.response ?? '';
  }

  async function readRemote() {
    const response = await davRequest('GET', { Accept: 'application/json', 'Cache-Control': 'no-store' });
    if (response.status === 404) return { state: normalizeState(null), etag: null };
    if (response.status === 401) {
      throw new Error('WebDAV authentication failed (401). Use your account email and an app-specific WebDAV password.');
    }
    if (response.status === 403) {
      throw new Error('WebDAV access was forbidden (403). Check that this account can read the file.');
    }
    if (response.status === 207) {
      throw new Error('The WebDAV URL is a folder. Enter a full file URL ending in .json instead.');
    }
    if (response.status !== 200) throw new Error(`WebDAV read failed (HTTP ${response.status}).`);
    try {
      const text = String(responseBody(response) || '').trim();
      if (!text) return { state: normalizeState(null), etag: header(response, 'etag') || null };
      return { state: normalizeState(JSON.parse(text)), etag: header(response, 'etag') || null };
    } catch {
      throw new Error('The WebDAV file is not a compatible QQOVO sync JSON file.');
    }
  }

  async function writeRemote(state, etag) {
    const condition = etag ? { 'If-Match': etag } : { 'If-None-Match': '*' };
    const response = await davRequest('PUT', {
      ...condition,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    }, JSON.stringify(state));
    if (response.status === 412) return false;
    if (response.status === 401) {
      throw new Error('WebDAV authentication failed (401). Use your account email and an app-specific WebDAV password.');
    }
    if (response.status === 403) {
      throw new Error('WebDAV write was forbidden (403). Check that this account can overwrite the file.');
    }
    if (response.status === 409) {
      throw new Error('WebDAV conflict (409). The parent folder may be missing, or the URL points at a collection.');
    }
    if (![200, 201, 204].includes(response.status)) {
      throw new Error(`WebDAV write failed (HTTP ${response.status}).`);
    }
    return true;
  }

  async function socketConnection() {
    if (typeof io !== 'function') throw new Error('Socket.IO client failed to load; reload the page.');
    return new Promise((resolve, reject) => {
      const socket = io(`https://${SITE}`, {
        transports: ['websocket', 'polling'],
        withCredentials: true,
        reconnection: false,
        timeout: SOCKET_TIMEOUT_MS,
      });
      const timer = setTimeout(() => {
        socket.disconnect();
        reject(new Error('Timed out connecting to qqovo.top.'));
      }, SOCKET_TIMEOUT_MS + 1_000);
      socket.once('connect', () => {
        clearTimeout(timer);
        resolve(socket);
      });
      socket.once('connect_error', (error) => {
        clearTimeout(timer);
        reject(new Error(`qqovo.top connection failed: ${error.message}`));
      });
    });
  }

  function emitAck(socket, event, payload) {
    return new Promise((resolve, reject) => {
      socket.timeout(SOCKET_TIMEOUT_MS).emit(event, payload, (error, result) => {
        if (error) reject(new Error(`${event} timed out.`));
        else if (!result?.success) reject(new Error(result?.error || `${event} failed.`));
        else resolve(result);
      });
    });
  }

  async function listFavouritesConservative(socket) {
    const first = toMap((await emitAck(socket, 'list_favorites', {})).favorites);
    await sleep(400);
    const second = toMap((await emitAck(socket, 'list_favorites', {})).favorites);
    let current = unionMaps(first, second);
    if (!sameKeys(first, second)) {
      await sleep(400);
      const third = toMap((await emitAck(socket, 'list_favorites', {})).favorites);
      current = unionMaps(current, third);
    }
    return current;
  }

  async function absorbRecentClicks(current, known) {
    const pending = { ...(await GM.getValue(PENDING_KEY, {})) };
    const now = Date.now();
    if (now - recentClickWindow > 12_000) {
      recentAddClicks = 0;
      recentRemoveClicks = 0;
    }
    const missing = Object.keys(known).filter((key) => !current[key]);
    const added = Object.keys(current).filter((key) => !known[key]);
    if (recentRemoveClicks && missing.length && missing.length <= recentRemoveClicks + 2) {
      for (const key of missing) pending[key] = { op: 'remove', at: now };
    }
    if (recentAddClicks && added.length && added.length <= recentAddClicks + 2) {
      for (const key of added) pending[key] = { op: 'add', song: current[key], at: now };
    }
    recentAddClicks = 0;
    recentRemoveClicks = 0;
    await GM.setValue(PENDING_KEY, pending);
    return pending;
  }

  async function applyToSite(socket, current, desired) {
    let working = { ...current };
    const firstDiff = diffDesired(desired, working);
    if (firstDiff.add.length) notifyProgress(`Importing ${firstDiff.add.length} favourite${firstDiff.add.length === 1 ? '' : 's'}…`);
    for (let round = 0; round < 3; round += 1) {
      const { add } = diffDesired(desired, working);
      if (!add.length) break;
      for (let index = 0; index < add.length; index += IMPORT_CHUNK) {
        const chunk = add.slice(index, index + IMPORT_CHUNK);
        await emitAck(socket, 'import_favorites', { songs: chunk });
        await sleep(250);
      }
      working = unionMaps(working, await listFavouritesConservative(socket));
    }

    const stillMissing = diffDesired(desired, working).add;
    const remove = diffDesired(desired, working).remove.slice(0, MAX_REMOVALS_PER_SYNC);
    const removedKeys = [];
    if (remove.length) notifyProgress(`Removing ${remove.length} favourite${remove.length === 1 ? '' : 's'}…`);
    for (const key of remove) {
      await emitAck(socket, 'set_favorite', { song: working[key], favorite: false });
      removedKeys.push(key);
      delete working[key];
      await sleep(700);
    }

    const finalCurrent = unionMaps(working, await listFavouritesConservative(socket));
    const leftoverAdds = diffDesired(desired, finalCurrent).add;
    const leftoverRemoves = diffDesired(desired, finalCurrent).remove;
    return {
      added: Math.max(0, firstDiff.add.length - leftoverAdds.length),
      removed: removedKeys.filter((key) => !finalCurrent[key]).length,
      deferred: leftoverRemoves.length,
      unresolvedAdds: leftoverAdds.length,
      addedKeys: firstDiff.add.map((song) => keyOf(song)).filter((key) => finalCurrent[key]),
      removedKeys: removedKeys.filter((key) => !finalCurrent[key]),
      finalCurrent,
      stillMissing,
    };
  }

  function configureAutoSync() {
    if (ui?.autoSync.checked) return;
    if (autoSyncDebounce) clearTimeout(autoSyncDebounce);
    autoSyncDebounce = null;
  }

  function noteFavoriteClick(op) {
    const now = Date.now();
    if (now - recentClickWindow > 12_000) {
      recentAddClicks = 0;
      recentRemoveClicks = 0;
    }
    recentClickWindow = now;
    if (op === 'add') recentAddClicks += 1;
    if (op === 'remove') recentRemoveClicks += 1;
  }

  function queueAutoSyncAfterFavouriteAction(op) {
    noteFavoriteClick(op);
    if (!unlocked || !ui?.autoSync.checked) return;
    if (autoSyncDebounce) clearTimeout(autoSyncDebounce);
    autoSyncDebounce = setTimeout(() => {
      autoSyncDebounce = null;
      void detectFavouriteChange();
    }, 1_500);
  }

  function installFavoriteAutoSyncListener() {
    if (favoriteListenerInstalled) return;
    favoriteListenerInstalled = true;
    document.addEventListener('click', (event) => {
      const element = event.target instanceof Element ? event.target.closest(FAVOURITE_BUTTON) : null;
      if (!element) return;
      const label = `${element.getAttribute('aria-label') || ''} ${element.getAttribute('title') || ''}`;
      const op = label.includes('取消') ? 'remove' : 'add';
      queueAutoSyncAfterFavouriteAction(op);
    }, true);
  }

  async function detectFavouriteChange() {
    if (!unlocked || syncing) return;
    let socket;
    try {
      socket = await socketConnection();
      const current = await listFavouritesConservative(socket);
      const known = await GM.getValue(KNOWN_KEY, {});
      const pending = await absorbRecentClicks(current, known);
      const integrity = listingIntegrity(current, known, Object.fromEntries(
        Object.entries(pending).filter(([, change]) => change?.op === 'remove'),
      ));
      const pendingOps = Object.keys(pending).length;
      const keysChanged = !sameKeys(current, known);
      // Auto-sync on pending clicks, or on trusted listing drift (adds / small deletes).
      if (pendingOps || (keysChanged && integrity.trusted)) {
        socket.disconnect();
        socket = null;
        await syncNow({ automatic: true });
      }
    } catch {
      // A short network interruption should not display repeated alerts.
    } finally {
      socket?.disconnect();
    }
  }

  async function syncNow({ automatic = false } = {}) {
    if (syncing || !unlocked) return;
    syncing = true;
    setUiStatus('Syncing…');
    notifyProgress(automatic ? 'Auto-sync started…' : 'Sync started…');
    await nextPaint();
    let socket;
    try {
      socket = await socketConnection();
      const current = await listFavouritesConservative(socket);
      const known = await GM.getValue(KNOWN_KEY, {});
      const pending = await absorbRecentClicks(current, known);
      const explicitRemoves = Object.fromEntries(
        Object.entries(pending).filter(([, change]) => change?.op === 'remove'),
      );
      const integrity = listingIntegrity(current, known, explicitRemoves);
      if (!integrity.trusted) {
        showNotice(integrity.reason, 'progress');
        setUiStatus(integrity.reason, 'error');
      }

      // Auto-sync never infers deletions from a listing — only explicit heart clicks.
      // Manual Sync may infer small trusted deletes after a double-checked listing.
      const inferDeletes = !automatic && integrity.trusted;
      const uploadedAdded = Object.keys(current).filter((key) => !known[key]).length;
      const uploadedRemoved = inferDeletes
        ? Object.keys(known).filter((key) => !current[key]).length
        : Object.keys(explicitRemoves).length;

      let saved = false;
      let merged = normalizeState(null);
      for (let attempt = 0; attempt < 3 && !saved; attempt += 1) {
        const remote = await readRemote();
        merged = applyLocalChanges(remote.state, {
          current,
          known,
          pending,
          listingTrusted: integrity.trusted,
          inferDeletes,
        });
        saved = await writeRemote(merged, remote.etag);
      }
      if (!saved) throw new Error('Another device changed the file repeatedly. Please sync again.');

      const desired = activeSongs(merged);
      const result = await applyToSite(socket, current, desired);
      const knownNext = nextKnownKeys({
        previousKnown: known,
        verifiedCurrent: result.finalCurrent,
        addedKeys: result.addedKeys,
        removedKeys: result.removedKeys,
        // Keep known keys when the listing was untrusted or auto-sync skipped inferred deletes.
        listingTrusted: integrity.trusted && (!automatic || Object.keys(explicitRemoves).length > 0),
      });
      await GM.setValue(KNOWN_KEY, knownNext);
      await GM.setValue(PENDING_KEY, prunePending(pending, {
        present: result.finalCurrent,
        removedKeys: result.removedKeys,
      }));

      const extra = [
        result.deferred ? `${result.deferred} removals queued` : null,
        result.unresolvedAdds ? `${result.unresolvedAdds} imports still missing; they stay on WebDAV for the next sync` : null,
        inferDeletes ? null : 'no inferred deletions',
      ].filter(Boolean).join('; ');
      const detail = `Synced: uploaded +${uploadedAdded}, -${uploadedRemoved}; downloaded +${result.added}, -${result.removed}${extra ? `; ${extra}` : ''}.`;
      notifySuccess(automatic ? `Auto-sync completed. ${detail}` : detail);
    } catch (error) {
      notify(error.message || String(error), 'QQOVO sync needs attention');
      showNotice(error.message || String(error), 'error');
    } finally {
      socket?.disconnect();
      syncing = false;
      if (ui) {
        ui.upload.disabled = !unlocked;
        ui.download.disabled = !unlocked;
        ui.sync.disabled = !unlocked;
      }
    }
  }

  async function uploadLocal() {
    if (syncing || !unlocked) return;
    syncing = true;
    setUiStatus('Uploading local favourites…');
    notifyProgress('Upload started…');
    await nextPaint();
    let socket;
    try {
      socket = await socketConnection();
      const current = await listFavouritesConservative(socket);
      const known = await GM.getValue(KNOWN_KEY, {});
      const pending = await absorbRecentClicks(current, known);
      const integrity = listingIntegrity(current, known, Object.fromEntries(
        Object.entries(pending).filter(([, change]) => change?.op === 'remove'),
      ));
      if (!integrity.trusted) {
        throw new Error(integrity.reason || 'The favourite list looks incomplete, so upload was cancelled to protect remote songs.');
      }
      const now = Date.now();
      const replacement = {
        version: STATE_VERSION,
        entries: Object.fromEntries(
          Object.entries(current).map(([key, song]) => [key, { song, updatedAt: now }]),
        ),
        tombstones: {},
      };
      let saved = false;
      for (let attempt = 0; attempt < 3 && !saved; attempt += 1) {
        const remote = await readRemote();
        saved = await writeRemote(replacement, remote.etag);
      }
      if (!saved) throw new Error('The remote file changed repeatedly. Please upload again.');
      await GM.setValue(KNOWN_KEY, Object.fromEntries(Object.keys(current).map((key) => [key, true])));
      await GM.setValue(PENDING_KEY, {});
      notifySuccess(`Uploaded ${Object.keys(current).length} local favourites; the remote list was replaced.`);
    } catch (error) {
      notify(error.message || String(error), 'QQOVO upload needs attention');
      showNotice(error.message || String(error), 'error');
    } finally {
      socket?.disconnect();
      syncing = false;
      if (ui) {
        ui.upload.disabled = !unlocked;
        ui.download.disabled = !unlocked;
        ui.sync.disabled = !unlocked;
      }
    }
  }

  async function downloadRemote() {
    if (syncing || !unlocked) return;
    syncing = true;
    setUiStatus('Downloading remote favourites…');
    notifyProgress('Download started…');
    await nextPaint();
    let socket;
    try {
      socket = await socketConnection();
      const current = await listFavouritesConservative(socket);
      const remote = await readRemote();
      const desired = activeSongs(remote.state);
      const result = await applyToSite(socket, current, desired);
      const known = await GM.getValue(KNOWN_KEY, {});
      await GM.setValue(KNOWN_KEY, nextKnownKeys({
        previousKnown: known,
        verifiedCurrent: result.finalCurrent,
        addedKeys: result.addedKeys,
        removedKeys: result.removedKeys,
        listingTrusted: true,
      }));
      await GM.setValue(PENDING_KEY, {});
      notifySuccess(`Downloaded remote favourites: +${result.added}, -${result.removed}${result.deferred ? `; ${result.deferred} removals are queued` : ''}${result.unresolvedAdds ? `; ${result.unresolvedAdds} imports still missing` : ''}.`);
    } catch (error) {
      notify(error.message || String(error), 'QQOVO download needs attention');
      showNotice(error.message || String(error), 'error');
    } finally {
      socket?.disconnect();
      syncing = false;
      if (ui) {
        ui.upload.disabled = !unlocked;
        ui.download.disabled = !unlocked;
        ui.sync.disabled = !unlocked;
      }
    }
  }

  function openConfirmation(action) {
    if (!ui) return;
    if (action !== 'forget' && !unlocked) return;
    const copy = {
      upload: [
        'Replace remote favourites?',
        'This uploads your current QQOVO favourites and replaces the remote list. Remote-only favourites and deletions will be lost. Upload is refused if the local listing looks truncated.',
      ],
      download: [
        'Replace local favourites?',
        'This downloads the remote list and replaces your current QQOVO favourites. Local-only favourites will be removed.',
      ],
      forget: [
        'Forget this device configuration?',
        'This removes the WebDAV endpoint, saved password, and local sync history on this browser. The WebDAV file is not deleted.',
      ],
    }[action];
    ui.pendingAction = action;
    ui.confirmTitle.textContent = copy[0];
    ui.confirmText.textContent = copy[1];
    ui.host.dataset.confirmOpen = 'true';
  }

  function closeConfirmation() {
    if (!ui) return;
    ui.pendingAction = null;
    ui.host.dataset.confirmOpen = 'false';
  }

  async function runConfirmedAction() {
    const action = ui?.pendingAction;
    closeConfirmation();
    if (action === 'upload') await uploadLocal();
    if (action === 'download') await downloadRemote();
    if (action === 'forget') await forgetDevice();
  }

  async function forgetDevice() {
    unlocked = null;
    configureAutoSync();
    await GM.deleteValue(CONFIG_KEY);
    await GM.deleteValue(PASSWORD_KEY);
    await GM.deleteValue(REMEMBER_PASSWORD_KEY);
    await GM.deleteValue(AUTO_SYNC_KEY);
    await GM.deleteValue(KNOWN_KEY);
    await GM.deleteValue(PENDING_KEY);
    if (ui) {
      ui.password.value = '';
      ui.autoSync.checked = false;
      ui.trigger.textContent = '♡ Sync';
      ui.upload.disabled = true;
      ui.download.disabled = true;
      ui.sync.disabled = true;
    }
    notify('This device configuration was removed.');
  }

  async function unlockFromUi() {
    if (!ui) return;
    const url = ui.url.value.trim();
    const username = ui.user.value.trim();
    const webdavPassword = ui.password.value;
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      notify('That is not a valid URL.');
      return;
    }
    if (parsed.protocol !== 'https:') {
      notify('Only HTTPS WebDAV is allowed.');
      return;
    }
    if (!username || !webdavPassword) {
      notify('Enter the WebDAV username and app password.');
      return;
    }
    const config = { url: parsed.toString(), username };
    await GM.setValue(CONFIG_KEY, config);
    await GM.setValue(REMEMBER_PASSWORD_KEY, ui.rememberPassword.checked);
    if (ui.rememberPassword.checked) await GM.setValue(PASSWORD_KEY, webdavPassword);
    else await GM.deleteValue(PASSWORD_KEY);
    unlocked = { config, webdavPassword };
    ui.trigger.textContent = '♡ Sync · on';
    configureAutoSync();
    setUiStatus('Connected. Choose Upload, Download, or Sync.');
  }

  await sleep(2_000);
  createUi();
  console.info('[QQOVO Sync] Ready. Use the ♡ Sync button to configure this device.');
})();
