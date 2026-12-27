# Clips for nowspace.org

Records the short clips on the site from the real app, with fictional data.

```bash
swiftc -O enc.swift -o enc          # macOS encoder; draws the cursor
./inst.sh 1 2                       # demo apps on ports 8141, 8142
node rec.mjs 1 both add,focus       # instance, dark|light|both, clip names
```

Needs `frontend/dist` built, Node 22 or later, and the Playwright headless
Chromium in its usual cache. Clips land in `out/` as an mp4, a poster and a
contact sheet for review. Each instance has its own copy of `seed/`, so several
can record at once; never point one at a real vault. Clip scripts are in
`demos.mjs`.

Add `phone` at the end to film the phone version of a clip, `out/<clip>-phone-*`,
from `demos-phone.mjs`. It is the app's own phone layout at 390 wide. The site
shows it up to 600 px, with only the lines that change under it
(`live.block(name, True)`). Record both versions when a feature changes.

The demo clock stands at Thursday 24 December 2026, 10:00 (`run.py` for the
server, `rec.mjs` for the page), so the seed week always matches. The poster is
the first frame, because clips on the site play by themselves.

The recorder also keeps the vault as it was at every change, in
`out/<clip>-<theme>.files.json`. `live.py` turns that into the file box beside a
clip (`live.block(name)` is the HTML), so the lines on the site change when the
real file did. Record a clip again and its box has to be replaced with it.
