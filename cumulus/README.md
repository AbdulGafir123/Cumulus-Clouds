# Cumulus

An interactive, genuinely three-dimensional cumulus cloudscape built with **Three.js, WebGL 2 and native WebGPU**. Clouds are ray-marched through volumetric density fields, not rendered as photographs or camera-facing cards.

## Run locally

Use a current Node.js LTS release (Node.js 22 or later recommended).

```sh
npm ci
npm run dev
```

Open the local address printed by Vite. Use the development server rather than opening `index.html` directly: its modules and asset paths need to be served.

To build and inspect the production application:

```sh
npm run build
npm run preview
```

A WebGL 2-capable browser is required. WebGPU is optional and depends on browser/device support and a secure context. The application has WebGL and main-thread compatibility fallbacks.

## Controls

- **Drag:** orbit the cloud; **Shift-drag:** pan.
- **Scroll or pinch:** zoom. Extreme close-ups use optical magnification to preserve exterior detail.
- **Click/tap:** trigger a gust.
- **Enter the cloud / Reset view:** switch between interior and exterior views.
- **Atmosphere:** density, billowing, wind, cloud amount, sunlight, renderer and quality controls.
- **Space:** pause/resume animation; **R:** reset; **H:** hide/show the interface; **F:** fullscreen.
- **Save a moment:** export the current view as a PNG.

## Project structure

```text
src/          Application, shaders, renderers, worker and interaction logic
public/       Required 3D texture data and local fonts
scripts/      Offline HTML builders, worker bundler and texture generator
tests/        Unit tests and browser regression checks
licenses/     Third-party licence notices
index.html    Application entry point
vite.config.js
package.json
package-lock.json
```

All six volume files in `public/volumes/` are intentional. The 64³, 96³ and 128³ fields support the existing device and explicit-quality paths. They are application assets, not caches or test dumps. The font files and their licence notices are also required.

## Optional offline HTML builds

The repository contains source, not duplicate compiled applications. Generate self-contained HTML files with:

```sh
npm run standalone
```

This creates:

- `standalone/Cumulus.html` — offline application with embedded assets and worker.
- `standalone/Cumulus-preview.html` — the same application with Close/Reopen controls for an embedded preview. Closing pauses new rendering; reopening retains the view within that page.

No server or network connection is needed to open these generated files. The default offline build embeds 96³ fields. To build the existing 128³ variant explicitly:

```sh
node scripts/build-standalone.mjs --full
node scripts/build-preview.mjs
```

Generated `standalone/` and `dist/` directories are ignored by Git. Distribute compiled files separately when needed rather than committing repeated builds.

## Tests

Run the nine CPU/unit suites:

```sh
npm test
```

They check fixed live-rendering plans, camera/FOV safety, density-field interpolation, conservative visibility/order, texture payloads, backend selection, shadow-probe invariants and worker message lifecycle.

Browser checks require Playwright Chromium and generated builds:

```sh
npx playwright install chromium
npm run build
npm run standalone
npm run test:browser
```

On Linux, Playwright may also require system libraries; use `npx playwright install --with-deps chromium` where appropriate. The full browser suite performs real volume rendering on a software GPU and can take several minutes.

Run a smaller group by name:

```sh
npm run test:browser -- worker bootstrap
npm run test:browser -- live zoom
npm run test:browser -- phone embedded
```

Available checks: `fidelity`, `worker`, `bootstrap`, `calibration`, `live`, `zoom`, `phone`, `preview`, `embedded`, `standalone`. Output and screenshots go to ignored `artifacts/`.

The worker test compares worker output with a direct renderer; by default it checks transport/dataflow parity, not an independent historical release. The renderer-fidelity fixture compares the current conservative and optimized paths unless an external reference checkout is explicitly supplied with `BASELINE_SRC`. Software-GPU timings and emulated phone viewports are correctness tools, **not physical-device FPS measurements**.

## Rendering and performance

Each presented live frame retains two complete current-view samples. There is no hidden motion-quality downshift, cross-view image/depth reprojection, or post-stop refinement cycle. Rendering uses a worker when supported; desktop Automatic mode measures full-quality execution alternatives rather than automatically preferring the newest API.

Performance work is ongoing. Full-detail volumetric rendering can remain GPU-limited, especially on integrated graphics; smooth frame rates on every device are not guaranteed. **Help (?) → Rendering diagnostics → Save performance report** saves actual local backend and fresh-frame timing information. Nothing is uploaded automatically; do not commit local diagnostic reports.

## Editing the volume assets

The checked-in binary fields are ready to use. Normal installation, building and testing do **not** require Python or texture regeneration.

`scripts/generate_volumes.py` documents the procedural noise and cloud morphology. It requires Python, NumPy and SciPy and **overwrites the checked-in texture data**. Run it only when intentionally changing the cloud model, not as a setup step.

## Licences

Three.js is MIT-licensed. Manrope and Instrument Serif use the SIL Open Font Licence. Notices are in `licenses/` and `public/fonts/` and are embedded in generated offline HTMLs.

No project-wide licence for the original application code has been selected. The third-party notices do not grant a separate licence to that code.
