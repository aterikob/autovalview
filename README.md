# AutoValView

Point any camera at a sports card, capture it, read it, and research its value from sold comps.

## Run it

```bash
npm install
npm run dev        # opens on http://localhost:5173 (and your LAN IP)
npm run build      # static site in dist/, host anywhere (Netlify, GitHub Pages, Vercel, S3...)
```

Camera access needs **HTTPS** or **localhost**. To try it on your phone, deploy `dist/` to any HTTPS static host
(or use a tunnel such as `npx localtunnel --port 5173`). Opening the LAN IP over plain http will not get camera access on phones.

## What it does

- **Any camera**: picks from every camera the browser sees (phone front/back, laptop webcam, USB/document/accessory cameras), 720p/1080p/4K, light (torch) and zoom where the device supports them, continuous autofocus. Or upload a photo.
- **Capture**: grabs just the card inside the on-screen frame (portrait or landscape) at full sensor resolution, front and back.
- **Identify**: on-device OCR (Tesseract.js, no cloud) pre-fills year, brand/set, card #, RC/auto/serial and grading company + grade from slab labels. Tap OCR words to build the player name. Everything is editable.
- **Comps (top 5 sources)**:

  | Source | Access | Notes |
  |---|---|---|
  | eBay sold listings | Deep link | Sold + completed filter, Sports Trading Card Singles category. eBay's sold-data API (Marketplace Insights) is restricted to approved partners. |
  | 130point | Opens site + copies query | Free eBay sales incl. accepted Best Offer prices. No public API. |
  | SportsCardsPro | **API in-app** (paid token) or deep link | Prices by grade: raw, 7, 8, 9, 9.5, PSA 10, BGS 10, SGC 10, CGC 10. |
  | Card Ladder | Opens site + copies query | Multi-marketplace sales history. No public API. |
  | PSA Auction Prices Realized | Opens site + copies query | PSA-graded sales by grade. No public search API. |

- **Value**: log sold prices you find (or one-tap add the SportsCardsPro guide price) to get an estimate by median, trimmed mean, or the 3 most recent, with the low–high range.
- **Collection**: saved on-device (IndexedDB) with thumbnails, total value, CSV export.

## Layout

- `src/camera.ts`: device list, start/stop, torch/zoom, frame-crop capture
- `src/ocr.ts`: Tesseract worker (self-hosted assets in `public/tesseract`, copied by `scripts/copy-tesseract.mjs`) + field heuristics
- `src/comps.ts`: sources, query builder, SportsCardsPro API, valuation
- `src/store.ts`: IndexedDB collection + settings
- `src/main.ts`: UI wiring

## Next ideas

- AI photo recognition (e.g. a vision model) to identify player/set/parallel from the image, which needs an API key and a small backend.
- Auto card edge detection and perspective correction.
- PWA install + offline.
