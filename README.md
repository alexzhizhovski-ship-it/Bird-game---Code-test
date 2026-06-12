# AQUILA — An Alpine Migration

A first-person soaring game. You are a golden eagle crossing the Alps in
autumn: ride thermals up sun-warmed slopes, glide ridgelines for kilometers,
manage your strength, and push south toward the pass.

No music. Just wind, wingbeats, and — when your strength fails — your own
heartbeat.

![golden hour over the valley](shots/15-fp-golden.png)

| | |
|---|---|
| ![the eagle up close](shots/14-eagle-close.png) | ![night, moon and the distant pass](shots/13-night.png) |

## Play it

**In the browser (GitHub Pages):** enable Pages once in *Settings → Pages →
Source: Deploy from a branch → this branch, `/ (root)`* — or let the included
GitHub Actions workflow deploy it automatically. Then open the published URL.

**Locally:**

```bash
npm run dev        # serves on http://localhost:8080
# or: python3 -m http.server 8080
```

(Any static file server works — ES modules just can't load from `file://`.)
Best experienced in Chrome/Edge on a machine with a discrete GPU, fullscreen,
with sound on.

## How to fly

| Input | Action |
|---|---|
| **Mouse** | lead the eagle — bank into turns, pitch up/down |
| **SPACE** (hold) | beat your wings — climbs, but burns strength |
| **SHIFT / W** | tuck into a stoop — drag falls away, speed builds fast |
| **S** | flare — brake hard (also how you land gently) |
| **C** | first-person ↔ cinematic chase camera |
| **H** | faint instruments (altitude · speed · vario · strength) |
| **ESC** | rest / menu |

### Reading the air

- **Thermals** are columns of rising air marked by faint drifting motes,
  strongest over sun-facing slopes at midday, dead at night. Circle inside
  one and the mountain lifts you. They lean downwind — drift with them.
- **Ridge lift**: wind striking a slope is forced upward. Skim the windward
  side of a ridge to soar without a single wingbeat.
- **Energy is everything.** Altitude is money in the bank. A stoop converts
  it to speed (70+ m/s); pulling up converts speed back to height.
- **Strength** drains when you flap and recovers when you glide — or much
  faster when you perch. When it runs out you cannot flap at all, your
  controls go heavy, and the heartbeat starts. Land on anything flat-ish,
  slowly (flare!), to rest. Hitting terrain fast is a whiteout — the mountain
  puts you back on your last perch.
- **Fly south.** The pass glows faintly on the horizon, ~22 km out, beyond
  three ridgelines. Reaching it completes this leg of the migration.

## What's under the hood

Pure Three.js (vendored, no build step, no external assets — every texture,
sound and the eagle itself are procedural):

- `src/world/heightfield.js` — deterministic Alpine terrain: domain-warped
  ridged FBM, glacial valley carving, an authored start massif and lake basin
- `src/world/terrain.js` — chunked LOD terrain (~13 km radius) with skirt
  crack-hiding; snow/rock/scree/meadow/forest splatting computed per-pixel
- `src/world/sky.js` — Preetham-style atmospheric scattering, raymarched
  volumetric cloud slab with sun shadowing, stars, moon, day/night cycle
- `src/world/thermals.js` — the moving-air model: leaning thermal columns,
  ridge lift, gradient wind; visualised as drifting motes
- `src/eagle/physics.js` — glide-polar energy model: speed/altitude trading,
  stalls, coordinated turns, stamina
- `src/eagle/model.js` — procedural golden eagle; every flight feather is its
  own mesh on an angular spring, so the wing lags and flutters in the wind
- `src/render/post.js` — HDR pipeline: sun godrays, peripheral speed blur,
  dive chromatic aberration, ACES, vignette + heartbeat pulse
- `src/audio.js` — fully synthesised: speed-reactive wind, wingbeat whooshes,
  thermal shimmer, heartbeat, an eagle cry

### Dev tools

```bash
node tools/simtest.mjs                      # numerical flight-model checks
node tools/shot.mjs out.png "t=17.4&fly=1"  # headless screenshot at game-hour t
```

URL params: `?t=22.5` start hour · `ts=45` time scale · `cam=tp` chase cam.

## Roadmap (V2)

Hunting (hares on the meadows, marmot whistles), weather fronts — fog banks,
rain, snow squalls that change the air, migration legs with a journal, golden
hour photo mode.
