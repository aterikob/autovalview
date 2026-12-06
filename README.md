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

Hands-free: point a camera at a card and it does the rest.

1. **Auto-capture**: watches the on-screen frame and captures when a card is held steady. Flip it right after and it grabs the back too (optional, in Settings).
2. **Identify**: with an Anthropic API key (Settings), Claude reads the photo(s) and fills in year, set, player, number, parallel, grader and grade. Without a key, on-device OCR fills in what it can.
3. **Value**: Claude searches the web for recent *sold* comps (eBay, 130point, PSA APR, Card Ladder, Goldin, Fanatics Collect...) and the app shows the median of matching sales with a range and confidence. A SportsCardsPro token adds its price guide value by grade.
4. **Correct**: edit any field and tap **Update value** to re-run the lookup.
5. **Act**: **Add to collection** (on-device, CSV export) or **Create eBay listing** (title, item specifics, description, price, photo download, then open eBay to paste).

Show the next card any time: the previous result moves to "Recent scans" so nothing is lost.

Any camera works: phone front/back, laptop webcam, USB or document cameras, with torch and zoom where supported.

**Keys** (Settings, stored only in this browser): Anthropic API key from console.anthropic.com (a few cents per scan; model selectable), optional SportsCardsPro token.

| Comp source | Access |
|---|---|
| eBay sold listings | AI web search + deep link (eBay's sold-data API is partner-only) |
| 130point | AI web search + opens site, copies query |
| SportsCardsPro | **API** with paid token |
| Card Ladder | AI web search + opens site, copies query |
| PSA Auction Prices Realized | AI web search + opens site, copies query |

## Layout

- `src/camera.ts`: device list, start/stop, torch/zoom, frame-crop capture
- `src/ocr.ts`: Tesseract worker (self-hosted assets in `public/tesseract`, copied by `scripts/copy-tesseract.mjs`) + field heuristics
- `src/comps.ts`: sources, query builder, SportsCardsPro API, valuation
- `src/store.ts`: IndexedDB collection + settings
- `src/detector.ts`: steady-card detection for auto-capture
- `src/ai.ts`: Claude identification (vision, structured output) and comp research (web search)
- `src/listing.ts`: eBay listing draft
- `src/main.ts`: scan state machine and UI

## Next ideas

- Post listings straight to eBay (needs an eBay developer app, OAuth and a small backend).
- Auto card edge detection and perspective correction.
- PWA install + offline.
