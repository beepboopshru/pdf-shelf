# PDF Shelf — Offline PDF Library PWA

Date: 2026-07-07. Status: approved by user.

## Goal
A fully offline PDF library app for Android phone/tablet (also installable on PC via Chrome/Edge). User creates libraries (textbooks, fiction, papers...), imports PDFs into them, and manages/reads them. No server, no sync — storage is per-device; the user transfers files manually.

## Approach
Installable PWA, plain HTML/CSS/JS, no framework. Only vendored dependency: pdf.js (offline PDF rendering + thumbnails). Hosted on GitHub Pages solely for the one-time install; a service worker caches everything so the app runs with zero network afterward. PDFs never leave the device.

## Storage (IndexedDB, db `pdfshelf`)
- `libraries`: { id, name, createdAt }
- `books`: { id, libraryId, title, tags[], favorite, lastPage, pages, size, addedAt, thumb } — metadata only, lists load without touching blobs
- `files`: { id, blob } — the PDF itself, loaded only on open/export

App requests `navigator.storage.persist()` so Android won't evict data.

## Screens (single page, hash routing)
1. **Home** (`#/`) — library cards (create/rename/delete), global search box filtering all books by title/tag, favorites row.
2. **Library** (`#/lib/<id>`) — book list with first-page thumbnails; add-PDFs button (file picker, multi-select); per-book menu: rename, tags, favorite, move to library, export (Web Share / download fallback), delete.
3. **Reader** (`#/read/<id>`) — pdf.js single-page view, prev/next + page slider + zoom buttons; resumes at last read page.

## v1 features
Libraries CRUD, PDF import/rename/move/delete, export back out, built-in reader, remembered reading position, title/tag search, tags + favorites.

## Out of scope (v1)
Full-text search inside PDFs, annotations, device sync, non-PDF formats.

## Files
`index.html`, `style.css`, `app.js`, `util.js` (pure helpers + node test), `sw.js`, `manifest.json`, `vendor/pdf*.mjs`, `icons/*.png`.

## Testing
`node test.mjs` asserts the pure helpers (search filter, title from filename). End-to-end verified manually in a browser before deploy.

## Deploy
GitHub repo under the user's account, GitHub Pages from `main`.
