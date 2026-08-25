<div align="center">

# OpenMusic Sync

**Two-way favourite sync for [qqovo.top](https://qqovo.top/) — private WebDAV, on-page controls, no lost songs.**

[![version](https://img.shields.io/badge/userscript-v1.3.0-0f766e?style=flat-square)](./openmusic-webdav-sync.user.js)
[![license](https://img.shields.io/badge/license-MIT-4d5f73?style=flat-square)](#license)
[![tests](https://img.shields.io/badge/tests-15%20passing-0f766e?style=flat-square)](./test/sync-engine.test.mjs)

[Install userscript](./openmusic-webdav-sync.user.js) · [How it works](#how-it-works) · [Safety model](#why-songs-used-to-disappear)

</div>

---

## Why this exists

OpenMusic keeps favourites in your browser session. This userscript mirrors them through **your own HTTPS WebDAV file**, so another phone, laptop, or browser can merge the same library — without a third-party sync service.

```text
  Device A  ──list / import──►  qqovo.top
      │                              ▲
      │ read / write                 │
      ▼                              │
  WebDAV favourites.json  ──merge──┘
      ▲
      │
  Device B  ──list / import──►  qqovo.top
```

## Features

| | |
|---|---|
| **♡ Sync panel** | All controls live on the page — no Tampermonkey menu clutter |
| **Safe merge** | Sync unions both sides; Upload / Download only when you mean to replace |
| **Loss protection** | Truncated `list_favorites` responses never become mass deletes |
| **Auto-sync** | Optional; only removes songs you explicitly unfavourite |
| **Private by design** | Password stays in the tab / script storage; use an app password |

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/) or [Violentmonkey](https://violentmonkey.github.io/).
2. Open [`openmusic-webdav-sync.user.js`](./openmusic-webdav-sync.user.js) and confirm the install.
3. Visit [qqovo.top](https://qqovo.top/) → click the floating **♡ Sync** button.
4. Enter:
   - HTTPS **file** URL ending in `.json` (not a folder)
   - Dedicated WebDAV username
   - App-specific password
5. After it works, edit the script header: replace `@connect *` with your WebDAV host, e.g. `@connect cloud.example.com`, then save again.

> Prefer **Sync** for day-to-day use. **Upload** replaces the remote file. **Download** replaces local favourites.

## How it works

1. Read favourites from qqovo via Socket.IO (`list_favorites`).
2. Merge with the WebDAV JSON (entries + tombstones, last-write-wins).
3. Write the merged state back with `If-Match` / `If-None-Match` to avoid clobbering another device.
4. Apply the desired set on the site (`import_favorites` / `set_favorite`), in small chunks with retries.

State shape (simplified):

```json
{
  "version": 1,
  "entries": {
    "netease:123": { "song": { "id": "123", "name": "…" }, "updatedAt": 1710000000000 }
  },
  "tombstones": {
    "netease:456": 1710000001000
  }
}
```

## Why songs used to disappear

The original script treated **any** favourite missing from one `list_favorites` call as an intentional delete. When the site returned a partial list, sync wrote tombstones and pushed those deletions to every device.

This build avoids that:

- Double (sometimes triple) listing reads, then **union** the results  
- Mass shrink → listing marked **untrusted** → no inferred tombstones  
- **Auto-sync** only removes songs you explicitly unfavourite (heart click)  
- Manual **Sync** may infer small trusted deletes after integrity checks pass  
- Imports retry in chunks; unfinished adds stay on WebDAV for the next pass  
- Metadata merge prefers non-empty fields so sparse payloads cannot blank titles  

## Develop

```bash
npm test          # sync-engine unit tests
npm run build     # rebuild openmusic-webdav-sync.user.js (+ copy to web/public)
npm run site      # local install docs → http://127.0.0.1:43145
```

| Path | Role |
|------|------|
| `lib/sync-engine.mjs` | Pure merge / integrity helpers (tested) |
| `src/userscript-body.js` | UI + WebDAV + Socket.IO orchestration |
| `src/metadata.js` | Userscript header |
| `scripts/build.mjs` | Assembles `openmusic-webdav-sync.user.js` |
| `web/` | Vite install page |

## Security

- Use a **dedicated** WebDAV account and an **app password** — never your main cloud password.
- The remote file is only a favourite list. Do not store secrets in it.
- Prefer HTTPS only (the script rejects non-HTTPS URLs).
- Tighten `@connect` after setup so the script can only talk to your WebDAV host.

## License

MIT — use it, fork it, improve it. Keep your WebDAV credentials yours.
