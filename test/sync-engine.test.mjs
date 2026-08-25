import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activeSongs,
  applyLocalChanges,
  cloneState,
  diffDesired,
  keyOf,
  listingIntegrity,
  mergeSong,
  nextKnownKeys,
  normalizeSong,
  normalizeState,
  prunePending,
  toMap,
  unionMaps,
} from '../lib/sync-engine.mjs';

const song = (id, extra = {}) => ({
  id,
  source: 'netease',
  name: `Song ${id}`,
  artist: 'Artist',
  album: 'Album',
  ...extra,
});

const entry = (id, updatedAt) => ({ song: song(id), updatedAt });

test('normalizeSong keeps extra site fields and a stable key', () => {
  const normalized = normalizeSong({ id: 42, name: 'Hello', mv: 'm1', picUrl: 'http://pic' });
  assert.equal(keyOf(normalized), 'netease:42');
  assert.equal(normalized.mv, 'm1');
  assert.equal(normalized.pic, 'http://pic');
});

test('remote-only favourites survive a local sync', () => {
  const remote = normalizeState({
    version: 1,
    entries: {
      'netease:1': entry('1', 100),
      'netease:2': entry('2', 100),
    },
    tombstones: {},
  });
  const current = toMap([song('1'), song('3')]);
  const known = { 'netease:1': true };
  const next = applyLocalChanges(remote, { current, known, listingTrusted: true, now: 500 });
  const active = activeSongs(next);
  assert.ok(active['netease:1']);
  assert.ok(active['netease:2'], 'remote-only song must not be dropped');
  assert.ok(active['netease:3'], 'new local song is uploaded');
});

test('incomplete listings do not tombstone missing songs', () => {
  const known = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`netease:${i + 1}`, true]));
  const current = toMap(Array.from({ length: 10 }, (_, i) => song(String(i + 1))));
  const integrity = listingIntegrity(current, known);
  assert.equal(integrity.trusted, false);

  const remote = normalizeState({
    version: 1,
    entries: Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [`netease:${i + 1}`, entry(String(i + 1), 10)]),
    ),
    tombstones: {},
  });
  const next = applyLocalChanges(remote, { current, known, listingTrusted: integrity.trusted, now: 900 });
  const active = activeSongs(next);
  assert.equal(Object.keys(active).length, 40, 'no song should be tombstoned from a truncated list');
});

test('applyLocalChanges does not mutate the input state', () => {
  const remote = normalizeState({
    version: 1,
    entries: { 'netease:1': entry('1', 10) },
    tombstones: {},
  });
  const snapshot = cloneState(remote);
  applyLocalChanges(remote, {
    current: toMap([song('1'), song('2')]),
    known: { 'netease:1': true },
    now: 50,
  });
  assert.deepEqual(remote, snapshot);
});

test('explicit unfavourite tombstones even if the listing is still stale', () => {
  const remote = normalizeState({
    version: 1,
    entries: { 'netease:1': entry('1', 10) },
    tombstones: {},
  });
  const next = applyLocalChanges(remote, {
    current: toMap([song('1')]),
    known: { 'netease:1': true },
    pending: { 'netease:1': { op: 'remove', at: 80 } },
    listingTrusted: true,
    now: 80,
  });
  assert.equal(activeSongs(next)['netease:1'], undefined);
});

test('explicit re-favourite revives an older tombstone', () => {
  const remote = normalizeState({
    version: 1,
    entries: { 'netease:1': entry('1', 10) },
    tombstones: { 'netease:1': 50 },
  });
  const next = applyLocalChanges(remote, {
    current: toMap([song('1')]),
    known: {},
    pending: { 'netease:1': { op: 'add', song: song('1'), at: 90 } },
    listingTrusted: true,
    now: 90,
  });
  assert.ok(activeSongs(next)['netease:1']);
});

test('trusted small delete is recorded as a tombstone', () => {
  const remote = normalizeState({
    version: 1,
    entries: {
      'netease:1': entry('1', 10),
      'netease:2': entry('2', 10),
    },
    tombstones: {},
  });
  const next = applyLocalChanges(remote, {
    current: toMap([song('1')]),
    known: { 'netease:1': true, 'netease:2': true },
    listingTrusted: true,
    now: 70,
  });
  assert.ok(activeSongs(next)['netease:1']);
  assert.equal(activeSongs(next)['netease:2'], undefined);
});

test('auto-sync style merge never infers deletes without pending', () => {
  const remote = normalizeState({
    version: 1,
    entries: {
      'netease:1': entry('1', 10),
      'netease:2': entry('2', 10),
    },
    tombstones: {},
  });
  const next = applyLocalChanges(remote, {
    current: toMap([song('1')]),
    known: { 'netease:1': true, 'netease:2': true },
    listingTrusted: true,
    inferDeletes: false,
    now: 70,
  });
  assert.ok(activeSongs(next)['netease:1']);
  assert.ok(activeSongs(next)['netease:2'], 'inferred delete must not tombstone during auto-sync');
});

test('explicit pending remove still wins when inferDeletes is false', () => {
  const remote = normalizeState({
    version: 1,
    entries: {
      'netease:1': entry('1', 10),
      'netease:2': entry('2', 10),
    },
    tombstones: {},
  });
  const next = applyLocalChanges(remote, {
    current: toMap([song('1')]),
    known: { 'netease:1': true, 'netease:2': true },
    pending: { 'netease:2': { op: 'remove', at: 70 } },
    listingTrusted: true,
    inferDeletes: false,
    now: 70,
  });
  assert.ok(activeSongs(next)['netease:1']);
  assert.equal(activeSongs(next)['netease:2'], undefined);
});

test('mergeSong keeps richer metadata from either side', () => {
  const merged = mergeSong(
    { id: '9', name: '', artist: 'A', source: 'netease' },
    { id: '9', name: 'Full Name', artist: '', album: 'LP', picUrl: 'http://x', source: 'netease' },
  );
  assert.equal(merged.name, 'Full Name');
  assert.equal(merged.artist, 'A');
  assert.equal(merged.album, 'LP');
  assert.equal(merged.pic, 'http://x');
});

test('untrusted known-set update never forgets previous keys', () => {
  const previousKnown = { 'netease:1': true, 'netease:2': true, 'netease:3': true };
  const known = nextKnownKeys({
    previousKnown,
    verifiedCurrent: { 'netease:1': song('1') },
    addedKeys: ['netease:4'],
    removedKeys: [],
    listingTrusted: false,
  });
  assert.deepEqual(Object.keys(known).sort(), ['netease:1', 'netease:2', 'netease:3', 'netease:4']);
});

test('confirmed removals are dropped from known even when listing is untrusted', () => {
  const known = nextKnownKeys({
    previousKnown: { 'netease:1': true, 'netease:2': true },
    verifiedCurrent: { 'netease:1': song('1') },
    removedKeys: ['netease:2'],
    listingTrusted: false,
  });
  assert.equal(known['netease:2'], undefined);
  assert.equal(known['netease:1'], true);
});

test('union of two listings keeps songs that flickered out of one response', () => {
  const first = toMap([song('1'), song('2')]);
  const second = toMap([song('2'), song('3')]);
  const combined = unionMaps(first, second);
  assert.deepEqual(Object.keys(combined).sort(), ['netease:1', 'netease:2', 'netease:3']);
});

test('diffDesired only adds and removes the missing keys', () => {
  const desired = toMap([song('1'), song('2')]);
  const current = toMap([song('2'), song('3')]);
  const { add, remove } = diffDesired(desired, current);
  assert.deepEqual(add.map((item) => item.id), ['1']);
  assert.deepEqual(remove, ['netease:3']);
});

test('prunePending clears applied add/remove operations', () => {
  const pending = {
    'netease:1': { op: 'add', song: song('1') },
    'netease:2': { op: 'remove', at: 1 },
    'netease:3': { op: 'add', song: song('3') },
  };
  const next = prunePending(pending, {
    present: { 'netease:1': song('1') },
    removedKeys: ['netease:2'],
  });
  assert.equal(next['netease:1'], undefined);
  assert.equal(next['netease:2'], undefined);
  assert.ok(next['netease:3']);
});
