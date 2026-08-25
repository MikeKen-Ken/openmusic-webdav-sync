/** Pure favourite-merge helpers. Inlined into the userscript by scripts/build.mjs. */

export const STATE_VERSION = 1;
export const MASS_DELETE_RATIO = 0.2;
export const MASS_DELETE_ABS = 8;

export function keyOf(song) {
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
export function mergeSong(preferred, fallback) {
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

export function normalizeSong(song) {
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

export function toMap(songs) {
  const result = {};
  for (const raw of songs || []) {
    const song = normalizeSong(raw);
    if (song) result[keyOf(song)] = song;
  }
  return result;
}

export function cloneState(state) {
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

export function normalizeState(value) {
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

export function activeSongs(state) {
  const result = {};
  for (const [key, entry] of Object.entries(state.entries)) {
    if (entry.updatedAt > Number(state.tombstones[key] || 0)) result[key] = entry.song;
  }
  return result;
}

export function sameKeys(left, right) {
  const a = Object.keys(left).sort();
  const b = Object.keys(right).sort();
  return a.length === b.length && a.every((key, index) => key === b[index]);
}

export function unionMaps(...maps) {
  const result = {};
  for (const map of maps) {
    if (!map) continue;
    for (const [key, value] of Object.entries(map)) result[key] = value;
  }
  return result;
}

export function mapFromKnown(known) {
  const result = {};
  for (const key of Object.keys(known || {})) result[key] = true;
  return result;
}

/**
 * Decide whether a site listing is complete enough to infer deletions.
 * Incomplete / truncated list_favorites responses are the main way songs vanish.
 */
export function listingIntegrity(current, known, explicitRemoves = {}) {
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
export function applyLocalChanges(state, {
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

export function nextKnownKeys({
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

export function diffDesired(desired = {}, current = {}) {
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

export function prunePending(pending = {}, { present, removedKeys = [] } = {}) {
  const next = { ...pending };
  for (const [key, change] of Object.entries(next)) {
    if (change?.op === 'add' && present?.[key]) delete next[key];
    if (change?.op === 'remove' && (removedKeys.includes(key) || (present && !present[key]))) {
      delete next[key];
    }
  }
  return next;
}
