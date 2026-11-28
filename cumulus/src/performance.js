// Device-aware budgets. All limits are in CSS / internal pixels, never the
// phone's often 3x-4x native display resolution. No UA/device data leaves here.
export const qualities = {
  auto: { label: 'Automatic', adaptive: true },
  performance: { label: 'Battery saver', scale: .58, dpr: 1, maxPixels: 125000, steps: 36, shadowSteps: 2, detail: 1, fps: 30, converge: 12, lowBandwidth: true, adaptive: true },
  balanced: { label: 'Balanced', scale: .70, dpr: 1.25, maxPixels: 1000000, steps: 72, shadowSteps: 4, detail: 2, fps: 60, converge: 22 },
  high: { label: 'High', scale: .90, dpr: 1.5, maxPixels: 1650000, steps: 112, shadowSteps: 6, detail: 2, fps: 60, converge: 28 },
  ultra: { label: 'Ultra', scale: 1.15, dpr: 1.5, maxPixels: 2200000, steps: 144, shadowSteps: 6, detail: 2, fps: 60, converge: 32 },
};

export function detectDevice() {
  const nav = globalThis.navigator || {};
  const coarse = globalThis.matchMedia?.('(pointer: coarse)').matches || false;
  const touch = nav.maxTouchPoints || 0;
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent || '') ||
    (touch > 0 && coarse) || (touch > 1 && /Macintosh/i.test(nav.userAgent || ''));
  const lowMemory = typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 4;
  return { mobile, coarse, lowMemory, dpr: globalThis.devicePixelRatio || 1 };
}

function photoSize(width,height,quality,device) {
  const dpr=Math.min(device.dpr,device.mobile?1.15:1.35);
  const cap=device.mobile?500000:quality==='ultra'?2200000:quality==='high'?1650000:1200000;
  const scale=Math.min(1,Math.sqrt(cap/(width*height*dpr*dpr)));
  return [Math.max(2,Math.floor(width*dpr*scale)),Math.max(2,Math.floor(height*dpr*scale))];
}

export function createRenderPlan(width, height, quality = 'auto', options = {}) {
  const device = options.device || detectDevice();
  const factor = Math.max(.4, Math.min(1, options.factor ?? 1));
  const automatic = quality === 'auto';
  const profile = automatic ? (device.mobile || device.lowMemory ? 'performance' : 'balanced') : quality;
  const q = qualities[profile] || qualities.performance;
  const economical = profile === 'performance';
  const interactive = !!options.interacting && (automatic || economical || quality === 'balanced');
  const dpr = Math.min(device.dpr, q.dpr, device.mobile ? 1 : q.dpr);
  const baseScale = Math.min(q.scale, Math.sqrt(q.maxPixels / (width * height * dpr * dpr)));
  // Apply adaptation AFTER the base cap so large phones/tablets also downscale.
  const scale = baseScale * factor * (interactive ? .8 : 1);
  const steps = Math.max(economical ? 20 : 40,
    Math.round(q.steps * (.72 + factor * .28) * (interactive ? .78 : 1) / 2) * 2);
  const [photoWidth,photoHeight]=photoSize(width,height,quality,device);
  const fast = {
    width: Math.max(2, Math.round(width * dpr * scale)),
    height: Math.max(2, Math.round(height * dpr * scale)),
    // Keep the canvas/backbuffer stable between movement and photography.
    displayWidth: quality==='performance'?Math.max(2,Math.round(width*dpr)):photoWidth,
    displayHeight: quality==='performance'?Math.max(2,Math.round(height*dpr)):photoHeight,
    profile, automatic, factor, interactive, moving:!!options.interacting, mobile: device.mobile, lowBandwidth: !!q.lowBandwidth,
    steps, shadowSteps: economical && factor < .68 ? 1 : q.shadowSteps,
    detail: q.detail, cutoff: economical ? .022 : .008,
    fps: economical && interactive ? 60 : q.fps,
    converge: q.converge, cachedLighting: economical,
    adaptive: automatic || !!q.adaptive, progressive: false, lightGrid: quality==='performance'?32:device.mobile?48:56,
  };
  // Automatic no longer trades away the final picture on a slow phone. A
  // complete high-detail image is assembled in bounded GPU tiles instead.
  if (!options.photographic || quality === 'performance') return fast;
  const pw=photoWidth,ph=photoHeight;
  // Fixed small tiles are batched dynamically from real GPU completions.
  // Neither adaptation nor a drag discards an unfinished high-quality image.
  const tileColumns=Math.min(pw,Math.max(2,Math.ceil(pw/64)));
  const tileRows=Math.min(ph,Math.max(2,Math.ceil(ph/64)));
  return {
    ...fast, width: pw, height: ph, displayWidth: pw, displayHeight: ph,
    progressive: true, interactive: false, lowBandwidth: false,
    steps: quality === 'ultra' ? 192 : quality === 'high' ? 160 : device.mobile ? 128 : 144,
    shadowSteps: 10, detail: 2, cutoff: .004, cachedLighting: true,
    tileColumns, tileRows, lightGrid: device.mobile ? 48 : 56, fps: 60,
    converge: tileColumns * tileRows * 2 + 1,
  };
}

export function sameRenderPlan(a, b) {
  return !!a && !!a.live === !!b.live && a.samplesPerFrame === b.samplesPerFrame && a.width === b.width && a.height === b.height &&
    a.displayWidth === b.displayWidth && a.displayHeight === b.displayHeight &&
    a.lowBandwidth === b.lowBandwidth && a.steps === b.steps && a.detail === b.detail && a.cutoff === b.cutoff && a.lightGrid === b.lightGrid &&
    a.shadowSteps === b.shadowSteps && a.interactive === b.interactive && a.profile === b.profile &&
    a.progressive === b.progressive && a.tileColumns === b.tileColumns && a.tileRows === b.tileRows;
}

// Hysteresis prevents resolution oscillation. Expensive frames lower quality
// promptly; raising it requires several seconds of genuine spare GPU capacity.
export class AdaptiveQuality {
  constructor(mobile = false) {
    this.factor = 1;
    this.minimum = mobile ? .5 : .45;
    this.ema = 0; this.samples = 0; this.lastChange = -10000; this.fastSince = 0;
  }
  reset() { this.factor = 1; this.ema = 0; this.samples = 0; this.fastSince = 0; this.lastChange = -10000; }
  observe(ms, now, targetFPS = 30, interacting = false) {
    if (!(ms > 0) || !Number.isFinite(ms)) return false;
    this.samples++;
    this.ema = this.ema ? this.ema * .7 + Math.min(ms, 2000) * .3 : Math.min(ms, 2000);
    const budget = 1000 / targetFPS;
    // Two completed draws avoid reacting to shader-compilation startup alone.
    if (this.samples > 1 && this.ema > budget * 1.08 && now - this.lastChange > 650) {
      const next = Math.max(this.minimum, this.factor * (this.ema > budget * 2 ? .72 : .85));
      this.fastSince = 0;
      if (next < this.factor - .005) { this.factor = next; this.lastChange = now; return true; }
    }
    if (!interacting && this.ema < budget * .55) {
      if (!this.fastSince) this.fastSince = now;
      if (now - this.fastSince > 8000 && now - this.lastChange > 8000 && this.factor < 1) {
        this.factor = Math.min(1, this.factor + .06); this.lastChange = now; this.fastSince = now; return true;
      }
    } else this.fastSince = 0;
    return false;
  }
}

// Interaction never changes the quality of this plan. The former complete
// photographic budget is used for EVERY camera/world update, including both
// of its original subpixel samples. Adaptation may not downscale this output.
export function createLiveRenderPlan(width,height,quality='auto',options={}) {
  const full=createRenderPlan(width,height,quality,{...options,factor:1,interacting:false,photographic:quality!=='performance'});
  return {...full,live:true,progressive:false,interactive:false,moving:!!options.interacting,
    adaptive:false,lowBandwidth:false,samplesPerFrame:2,converge:1,
    fps:quality==='performance'?30:60,tileColumns:undefined,tileRows:undefined};
}
