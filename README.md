# OpenMusic Sync

Two-way favourite sync for [qqovo.top](https://qqovo.top/) using your private WebDAV JSON file.

Installable userscript: [`openmusic-webdav-sync.user.js`](./openmusic-webdav-sync.user.js)

## What changed vs the original script

- **No `GM.registerMenuCommand`** — everything is on the floating **♡ Sync** panel (including Forget this device).
- **Safer merge** so favourites are not lost when the site returns an incomplete list:
  - Double (or triple) `list_favorites` reads, then union the results
  - Mass shrink → treat listing as untrusted; do not write inferred tombstones
  - Auto-sync only removes songs you explicitly unfavourite (heart click)
  - Manual Sync may infer small trusted deletes after the listing checks pass
  - Import retries in chunks; unresolved adds stay on WebDAV for the next sync
  - Song metadata merges prefer non-empty fields so sparse payloads cannot blank titles

## Install

1. Install Tampermonkey / Violentmonkey.
2. Open `openmusic-webdav-sync.user.js` (or use the local site below) and confirm install.
3. Open https://qqovo.top/ → **♡ Sync** → HTTPS WebDAV file URL + dedicated app password.
4. After setup, tighten `@connect *` to your WebDAV host and save the script again.

## Develop

```bash
npm test          # sync-engine unit tests
npm run build     # rebuild openmusic-webdav-sync.user.js + copy into web/public
npm run site      # install docs at http://127.0.0.1:43145
```

## Security

Use a dedicated WebDAV account and an app password. The remote file is only your favourite list — not a place for secrets.
