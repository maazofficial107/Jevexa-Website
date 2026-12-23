# JEVEXA AI Media Kit — maintenance

Public URLs:

- Page: https://jevexaai.com/media-kit (`media-kit.html`)
- Machine-readable JSON: https://jevexaai.com/media-kit.json (`media-kit.json`)
- Assets: https://jevexaai.com/media-kit/assets/…
- Downloads: https://jevexaai.com/media-kit/downloads/…
- Manifest: https://jevexaai.com/media-kit/assets-manifest.json (generated at build)

## Source of truth

`media-kit.json` in the repo root is the authoritative public data:
descriptions (with character counts), features, audiences, categories,
tags, pricing, colours, typography, links and asset URLs. Pricing and tool
access must stay in sync with `studio-truth.mjs` and the live pricing page;
`tests/media-kit.test.mjs` enforces that.

`media-kit.html` contains the same content in initial HTML for humans and
agents. When you change a description, price or link, update **both**
`media-kit.json` and `media-kit.html`, then run `npm test`.

## How assets are stored and built

Binary brand assets (PNG/WebP/PDF) are committed as base64 text under
`media-kit-src/` because the GitHub connector used for this repo accepts
UTF-8 text only. `scripts/build-media-kit.mjs` runs inside
`npm run build:assets`, decodes them into `dist/media-kit/…`, copies text
assets, validates description character limits, builds
`JEVEXA-AI-Official-Media-Kit.zip` and `assets-manifest.json` from the
actual staged files, and injects the real ZIP size into the page.

Regenerate raster assets (requires Python 3 + Pillow + Noto Sans):

```bash
python3 scripts/generate-media-kit-assets.py /tmp/media-kit-assets-out
```

Then base64-encode each output file to
`media-kit-src/assets/<same relative path>.b64` and commit. The generator
redraws the exact geometry of the official `assets/logo.svg`; never
stretch, recolour or redesign the mark.

Directory profile downloads live in `media-kit-src/downloads/`
(TXT/Markdown/JSON/CSV) and must match `media-kit.json`.

## Updating

1. Verify the change against the live site / `studio-truth.mjs`.
2. Update `media-kit.json`, `media-kit.html` and the directory profile.
3. Update `last_updated` only when content actually changes.
4. Run `npm test` (builds assets, checks descriptions, dimensions, ZIP).
5. Push to `main`; Cloudflare Workers Builds deploys automatically.
6. Verify https://jevexaai.com/media-kit, `/media-kit.json`, the ZIP and
   a sample asset URL return 200.

## Screenshots

`media-kit-src/assets/screenshots/` holds 12 genuine screenshots of the
live site captured 2026-12-24 in a clean guest browser state (desktop
1440x900, mobile 390x844; PNG originals + WebP previews, base64 like the
other binary assets). They are listed in `media-kit.json`
(`assets.screenshots`), shown as preview cards in the screenshots
section of `media-kit.html`, and included in the ZIP under
`07-Product-Screenshots/`. To refresh them, recapture the live pages in
a guest browser at the same viewports, replace the `.b64` files, update
sizes/descriptions if they changed, and never substitute fabricated or
mock interface images.

## Performance / CLS guard

The page loads Google Fonts async with `display=swap` so the Orbitron/
Inter identity always applies. The original CLS 0.315 (Lighthouse
mobile, 2026-12-24) was one shift: when Inter arrived, the mobile
header nav wrapped, the header grew 45px and `<main>` moved. The fix
is async font CSS plus a compact mobile header nav that fits one row
in fallback and Inter metrics (measured CLS 0.0007), and
`content-visibility:auto` on sections for TBT. Do not make the font
CSS render-blocking again or widen the mobile nav links. `tests/media-kit.test.mjs` enforces
the pattern, descriptive tool link text, accessible-name prefixes on
Copy URL buttons, and reserved image dimensions.
