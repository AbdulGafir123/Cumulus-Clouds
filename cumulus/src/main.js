import {CLOUDS,MAX_SURROUNDING,cloudAtlasLayout,worldToCloud} from './cloud-scene.js';
import {fillBounds} from './volume-bounds.js';
import {CloudZoomProbe, InspectionZoom} from './inspection-zoom.js';
import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { loadVolumes, qualities } from './renderers.js';
import {WorkerCloudRenderer} from './worker-client.js';
import {selectFullQualityBackend} from './backend-selection.js';
import {RendererInspection} from './renderer-inspection.js';
import { detectDevice, createLiveRenderPlan, sameRenderPlan } from './performance.js';

const icons = {
  sun: '<circle cx="12" cy="12" r="3.8"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  sunset: '<path d="M3 17h18M5 21h14M7 17a5 5 0 1 1 10 0M12 2v3M3.5 7.5l2 2m13-2-2 2M1 13h3m16 0h3"/>',
  'cloud-rain': '<path d="M6 15a4 4 0 0 1-.7-7.9 6 6 0 0 1 11.4-1A4.5 4.5 0 1 1 18 15H6Zm2 3-1 3m5-3-1 3m5-3-1 3"/>',
  wind: '<path d="M3 8h12a3 3 0 1 0-3-3M2 12h17a2 2 0 1 0-2-2M4 16h9a3 3 0 1 1-3 3"/>',
  sliders: '<path d="M4 7h7m4 0h5M4 17h3m4 0h9M11 4v6M7 14v6"/>',
  camera: '<path d="M8 5 6 8H3v12h18V8h-3l-2-3H8Z"/><circle cx="12" cy="13.5" r="3.5"/>',
  fullscreen: '<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 4 2c-1 .7-1.5 1-1.5 2.5M12 17h.01"/>',
  'arrow-up-right': '<path d="M6 18 18 6M6 6h12v12"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  shuffle: '<path d="M3 5h3c4 0 8 14 12 14h3m-4-4 4 4-4 4M3 19h3c1.5 0 3-2 4.5-4.5M14 9c1.5-2.5 2.6-4 4-4h3m-4-4 4 4-4 4"/>',
  reset: '<path d="M3 10a9 9 0 1 1 2 8M3 3v7h7"/>',
  mouse: '<rect x="6" y="2" width="12" height="20" rx="6"/><path d="M12 6v4"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
};
for (const element of document.querySelectorAll('[data-icon]')) {
  element.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[element.dataset.icon] || ''}</svg>`;
}

const $ = id => document.getElementById(id);
const viewport = $('viewport');
const params = new URLSearchParams(location.search);
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const device = detectDevice();
document.body.classList.toggle('mobile', device.mobile);
const state = {
  density: 68, billowing: 80, wind: 6, sun: 38, azimuth: 146, clouds: MAX_SURROUNDING,
  animate: !reducedMotion, scene: 'daylight', quality: params.get('quality') in qualities ? params.get('quality') : 'auto',
  engine: ['webgl', 'webgpu'].includes(params.get('renderer')) ? params.get('renderer') : 'auto',
  golden: 0, storm: 0, drift: 0, seed: -.10, offsets: [.075, .153, .272],
  observation: 1, inside: false,
};
const animatedKeys = ['density', 'billowing', 'sun', 'azimuth', 'golden', 'storm'];
const current = { density: state.density, billowing: state.billowing, sun: state.sun, azimuth: state.azimuth, golden: 0, storm: 0 };
const camera = new THREE.PerspectiveCamera(39.0, innerWidth / innerHeight, .015, 300);
const controls = new OrbitControls(camera, viewport);
controls.enableDamping = true;
controls.dampingFactor = .07;
controls.rotateSpeed = .52;
controls.zoomSpeed = .78;
controls.panSpeed = .7;
controls.minDistance = .38;
controls.maxDistance = 40;
controls.minPolarAngle = .05;
controls.maxPolarAngle = Math.PI - .05;
controls.target.set(0, 3.70, 0);
function defaultPosition() {
  const aspect = innerWidth / innerHeight;
  const factor = aspect < 1 ? Math.min(1.42, .95 / aspect) : 1;
  return new THREE.Vector3(4.8 * factor, -.14, 10.8 * factor);
}
camera.position.copy(defaultPosition());
controls.update();
$('altitude').textContent = Math.round(1800 + camera.position.y * 180).toLocaleString('en-US');

let backend, assets, ready = false, switching = false, recoveryAttempts = 0;
let renderPlan = null, renderPlanDirty = true;
let rafHandle = 0, wakeTimer = 0, lastSubmitted = -Infinity;
let interacting = false, capturing = false, externallySuspended = false, onScreen = true;
let invalidFrames = 1;
let frame = 0, lastTime = performance.now(), elapsed = 0;
let gustAge = 20;
const gustPoint = new THREE.Vector3();
const gustLocal = new Float32Array(3);
let cameraAnimation = null;
const data = new Float32Array(64);
const cameraRight = new THREE.Vector3(), cameraUp = new THREE.Vector3(), cameraForward = new THREE.Vector3();
const previousPosition = new THREE.Vector3(), previousQuaternion = new THREE.Quaternion();
let lastCameraChanged = 0, previousFov = camera.fov;
let toastTimer;
let fpsFrames = 0, fpsLast = performance.now(), measuredFPS = 0;
const presets = {
  daylight: { density: 68, billowing: 80, wind: 6, sun: 38, azimuth: 146, golden: 0, storm: 0 },
  golden: { density: 65, billowing: 84, wind: 5, sun: 11, azimuth: 236, golden: 1, storm: 0 },
  storm: { density: 91, billowing: 94, wind: 22, sun: 26, azimuth: 128, golden: .08, storm: 1 },
};


// Keep normal orbit/dolly exactly as before. Magnify from clear air only
// when a close-up would otherwise move the eye into the cloud's dense core.
let zoomProbe;
const inspectionZoom = new InspectionZoom(camera, controls, {
  enabled: () => ready && !state.inside && !cameraAnimation,
  surfaceDistance: (target, direction, limit, virtualDistance) => zoomProbe.distance(target, direction, limit, state, current, virtualDistance),
});

function toast(message, duration = 3000) {
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  $('toast').classList.add('visible');
  toastTimer = setTimeout(() => $('toast').classList.remove('visible'), duration);
}
function cancelWake() {
  if(rafHandle)cancelAnimationFrame(rafHandle);
  if(wakeTimer)clearTimeout(wakeTimer);
  rafHandle=0;wakeTimer=0;
}
function wake(delay=0) {
  if(!ready||document.hidden||!onScreen||capturing||externallySuspended||$('about-dialog').open)return;
  if(typeof delay!=='number')delay=0; // OrbitControls also passes events here.
  if(delay>1) {
    if(!rafHandle&&!wakeTimer)wakeTimer=setTimeout(()=>{wakeTimer=0;wake();},Math.ceil(delay));
    return;
  }
  if(wakeTimer){clearTimeout(wakeTimer);wakeTimer=0;}
  if(!rafHandle)rafHandle=requestAnimationFrame(tick);
}
function invalidate() {
  invalidFrames=1;
  if(backend)backend.needsPresent=true;
  wake();
}
function desiredPlan(moving = false) {
  return createLiveRenderPlan(innerWidth, innerHeight, state.quality, {device,interacting:moving});
}
function syncSlider(key) {
  const input = $(key);
  const value = state[key];
  input.value = value;
  input.style.setProperty('--fill', `${(value - Number(input.min)) / (Number(input.max) - Number(input.min)) * 100}%`);
  $('' + key + '-value').innerHTML = (key === 'sun' || key === 'azimuth') ? `${Math.round(value)}<span>°</span>` : key === 'wind' ? `${Math.round(value)}<span> km/h</span>` : key === 'clouds' ? `${Math.round(value)}<span> nearby</span>` : `${Math.round(value)}<span>%</span>`;
}
function updateCloudName() {
  $('cloud-name').textContent = state.billowing > 72 ? 'Cumulus congestus' : state.billowing > 50 ? 'Cumulus mediocris' : 'Cumulus humilis';
}
for (const key of ['density', 'billowing', 'wind', 'sun', 'azimuth', 'clouds']) {
  syncSlider(key);
  $(key).addEventListener('input', e => {
    state[key] = Number(e.target.value); syncSlider(key); updateCloudName(); invalidate();
  });
}
updateCloudName();
function syncAnimation() {
  $('animate').setAttribute('aria-checked', String(state.animate));
  $('live-indicator').classList.toggle('paused', !state.animate);
  $('live-label').textContent = state.animate ? 'A LIVING ATMOSPHERE' : 'A MOMENT, HELD STILL';
}
function toggleAnimation() { state.animate = !state.animate; syncAnimation(); invalidate(); }
syncAnimation();
$('animate').addEventListener('click', toggleAnimation);

for (const button of document.querySelectorAll('button[data-scene]')) {
  button.addEventListener('click', () => {
    state.scene = button.dataset.scene;
    Object.assign(state, presets[state.scene]);
    for (const key of ['density', 'billowing', 'wind', 'sun', 'azimuth', 'clouds']) syncSlider(key);
    for (const b of document.querySelectorAll('button[data-scene]')) {
      b.classList.toggle('active', b === button); b.setAttribute('aria-pressed', String(b === button));
    }
    document.body.dataset.scene = state.scene;
    updateCloudName(); invalidate();
  });
}

function togglePanel(force) {
  const collapsed = force ?? !$('atmosphere-panel').classList.contains('collapsed');
  $('atmosphere-panel').classList.toggle('collapsed', collapsed);
  $('panel-toggle').setAttribute('aria-expanded', String(!collapsed));
}
$('panel-toggle').addEventListener('click', () => togglePanel());
if (device.mobile || innerWidth <= 600) togglePanel(true);

function syncRenderLabels() {
  const plan = renderPlan || desiredPlan();
  $('engine-label').textContent = backend?.name.toUpperCase() || 'INITIALIZING';
  $('fps-unit').textContent = 'fps';
  $('quality-label').textContent = 'LIVE · ' + (state.quality === 'auto' ? 'AUTO' : qualities[state.quality].label.toUpperCase());
  $('resolution-label').textContent = `${plan.width} × ${plan.height} · ${plan.steps} steps`;
  $('performance-note').textContent = backend?.isWorker?'Full detail · dedicated render worker':'Full detail live · no draft/refinement switch';
  $('engine').value = state.engine;
  $('quality').value = state.quality;
}
function completeFirstFrame(){
  if(firstFrame){firstFrame=false;$('loading-progress').style.width='100%';$('loading-screen').classList.add('done');}
}
async function inspectRenderer(options={}){
  if(!backend)return null;
  return backend.isWorker?backend.inspect(options):backend.inspection.inspect(options);
}
async function selectEngine(preference, initial = false) {
  if(switching)return;
  switching=true;$('engine').disabled=true;
  const previous=backend,previousReady=ready;ready=false;cancelWake();
  let next,canvas;
  const makeCanvas=()=>{const c=document.createElement('canvas');c.setAttribute('aria-label','Ray-marched 3D cumulus cloudscape');return c;};
  try{
    if(previous&&!previous.lost)await previous.waitForIdle();
    renderPlan=desiredPlan();fillUniforms();
    const onLost=message=>{
      if(switching)return;
      toast('The graphics device reset. Recovering the full-quality view.',5000);
      setTimeout(()=>selectEngine('webgl'),400);
    };
    const onProgress=text=>{if(initial)$('loading-caption').textContent=text;else $('performance-note').textContent=text.toLowerCase();};
    const options={preference,path:params.get('glpath')||'auto',plan:renderPlan,data:new Float32Array(data),mobile:device.mobile,onLost,onProgress,
      onComplete:()=>{if(backend!==next)return;if(next.hasPresented)completeFirstFrame();wake();}};
    canvas=makeCanvas();let executionPreference=preference;const fallbacks=[];
    if(params.get('thread')!=='main'&&WorkerCloudRenderer.supported()){
      try{next=await WorkerCloudRenderer.create(canvas,assets,options);}
      catch(error){
        console.info('Offscreen renderer fallback:',error.message);fallbacks.push({thread:'worker',engine:preference,error:error.message});canvas=makeCanvas();
        // A canvas that has acquired a WebGPU context cannot later acquire GL.
        // Retry on a NEW transferred canvas, retaining worker isolation first.
        executionPreference='webgl';
        if(preference!=='webgl')try{next=await WorkerCloudRenderer.create(canvas,assets,{...options,preference:'webgl'});}
        catch(retry){fallbacks.push({thread:'worker',engine:'webgl',error:retry.message});canvas=makeCanvas();}
      }
    }
    if(!next){
      next=await selectFullQualityBackend({...options,preference:executionPreference,canvas,assets,createProbeCanvas:(w,h)=>{
        if(typeof OffscreenCanvas!=='undefined')return new OffscreenCanvas(w,h);
        const c=makeCanvas();c.width=w;c.height=h;return c;
      }});
      next.thread='main';next.inspection=new RendererInspection(next);
    }
    if(fallbacks.length)next.selection.fallbacks=fallbacks;
    backend=next;state.engine=preference;
    if(preference==='webgpu'&&next.kind!=='webgpu')state.engine='webgl';
    renderPlanDirty=false;lastSubmitted=-Infinity;invalidFrames=1;
    canvas.id='sky-canvas';viewport.replaceChildren(canvas);previous?.destroy();
    syncRenderLabels();
    const identity=next.gpu||next.selection?.gpu;
    $('gpu-description').textContent=identity?.renderer||'GPU information unavailable';
    $('render-thread').textContent=next.isWorker?'Dedicated render worker · camera and controls stay on the UI thread':'Compatible main-thread fallback';
    if(!initial)toast(`${next.name} · full quality${next.isWorker?' · render worker':''}`);
    recoveryAttempts=0;ready=true;lastTime=performance.now();wake();
  }catch(error){
    console.error(error);next?.destroy();backend=previous;ready=previousReady;
    if(!backend||backend.lost){ready=false;showFatal(error);}
    else{toast('Could not switch engines. Your current sky is still running.',5000);wake();}
  }finally{switching=false;$('engine').disabled=false;syncRenderLabels();}
}
$('engine').addEventListener('change', e => selectEngine(e.target.value));
$('quality').addEventListener('change', e => {
  state.quality = e.target.value;
  renderPlanDirty = true;
  invalidate(); syncRenderLabels();
});

function syncInsideUI() {
  document.body.classList.toggle('immersed', state.inside);
  document.querySelector('.introduction h1').innerHTML = state.inside ? 'Within<br />the <em>wonder.</em>' : 'A sky of<br />your <em>own.</em>';
  $('enter-cloud').querySelector('span').textContent = state.inside ? 'Back to open sky' : 'Enter the cloud';
}
function animateCamera(position, target, duration = 1900) {
  cameraAnimation = { from: camera.position.clone(), targetFrom: controls.target.clone(), to: position,
    targetTo: target, start: performance.now(), duration: reducedMotion ? 1 : duration };
  controls.enabled = false;
  invalidate();
}
function resetView() {
  state.inside = false; syncInsideUI();
  animateCamera(defaultPosition(), new THREE.Vector3(0, 3.70, 0));
}
$('enter-cloud').addEventListener('click', () => {
  if (state.inside) { resetView(); return; }
  state.inside = true; syncInsideUI();
  animateCamera(new THREE.Vector3(.8, 2.05, 1.65), new THREE.Vector3(-.6, 2.35, -.9), 2700);
  toast('You’re inside the volume. Scroll back whenever you like.', 4200);
});
$('reset-view').addEventListener('click', resetView);
document.querySelector('.brand').addEventListener('click', e => { e.preventDefault(); resetView(); });
$('new-cloud').addEventListener('click', () => {
  state.observation++;
  state.offsets = [Math.random() * 7, Math.random() * 7, Math.random() * 7];
  state.seed = (Math.random() - .5) * 1.15;
  $('observation-number').textContent = String(state.observation).padStart(3, '0');
  invalidate(); toast('A new formation. Never quite the same.');
});

function toggleUI() { document.body.classList.toggle('clean'); }
$('hide-ui').addEventListener('click', toggleUI);
$('restore-ui').addEventListener('click', toggleUI);
async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch { toast('Fullscreen is restricted by this embedded preview.', 4500); }
}
$('fullscreen').addEventListener('click', toggleFullscreen);
const dialog = $('about-dialog');
$('about').addEventListener('click',()=>{cancelWake();dialog.showModal();});
$('close-about').addEventListener('click', () => dialog.close());
$('start-exploring').addEventListener('click', () => dialog.close());
dialog.addEventListener('close', () => { lastTime = performance.now(); invalidate(); });
dialog.addEventListener('click', e => {
  const r = dialog.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
});
window.addEventListener('keydown', e => {
  if (dialog.open || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.code === 'Space' && e.target.tagName !== 'BUTTON') { e.preventDefault(); toggleAnimation(); }
  if (e.key.toLowerCase() === 'h') toggleUI();
  if (e.key.toLowerCase() === 'r') resetView();
  if (e.key.toLowerCase() === 'f') toggleFullscreen();
  if(e.key==='?'){cancelWake();dialog.showModal();}
});

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const touchSphere = new THREE.Sphere(new THREE.Vector3(0, 3.70, 0), 3.5);
let pointerStart, viewChangeSerial = 0;
viewport.addEventListener('pointerdown', e => {
  if (e.button !== 0) return;
  if(pointerStart&&pointerStart.id!==e.pointerId){pointerStart.multiple=true;return;}
  pointerStart = { id:e.pointerId,x:e.clientX,y:e.clientY,time:performance.now(),viewSerial:viewChangeSerial,multiple:false };
  viewport.classList.add('dragging');
});
window.addEventListener('pointerup', () => viewport.classList.remove('dragging'));
viewport.addEventListener('pointerup', e => {
  if (!pointerStart || e.button !== 0) return;
  const start=pointerStart;
  if(start.multiple||start.id!==e.pointerId||start.viewSerial!==viewChangeSerial){pointerStart=null;return;}
  const moved = Math.hypot(e.clientX - pointerStart.x, e.clientY - pointerStart.y);
  const age = performance.now() - pointerStart.time;
  pointerStart = null;
  if (moved > 6 || age > 500 || !ready) return;
  pointer.set(e.clientX / innerWidth * 2 - 1, 1 - e.clientY / innerHeight * 2);
  raycaster.setFromCamera(pointer, camera);
  const point = raycaster.ray.intersectSphere(touchSphere, new THREE.Vector3());
  if (!point) return;
  const closestT = Math.max(0, touchSphere.center.clone().sub(camera.position).dot(raycaster.ray.direction));
  const insidePoint = raycaster.ray.at(closestT, new THREE.Vector3());
  gustPoint.copy(point.lerp(insidePoint, .43));
  gustAge = .01;
  invalidate();
  const ring = $('gust-ring');
  ring.style.left = `${e.clientX}px`; ring.style.top = `${e.clientY}px`;
  ring.classList.remove('active'); void ring.offsetWidth; ring.classList.add('active');
});
viewport.addEventListener('pointercancel', () => { pointerStart = null; viewport.classList.remove('dragging'); });

$('capture').addEventListener('click', async () => {
  if (!backend || !ready) return;
  $('capture').disabled = true; capturing = true;
  try {
    await backend.waitForIdle();
    fillUniforms();
    let blob;
    if(backend.isWorker)blob=await backend.capture(data);
    else {
      backend.render(data,.9,true);
      // Snapshot before the API clears its default framebuffer/swapchain.
      blob=await new Promise(resolve=>backend.canvas.toBlob(resolve,'image/png'));
    }
    if (!blob) throw new Error('The canvas did not return an image.');
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a'); link.href = url;
    link.download = `cumulus-${state.scene}-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
    link.click(); setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast('A little piece of sky, saved.');
  } catch (error) { console.error(error); toast('Couldn’t save this moment. Please try again.'); }
  finally { $('capture').disabled = false; capturing = false; wake(); }
});

let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
    renderPlanDirty = true; lastCameraChanged = performance.now();
    invalidate(); syncRenderLabels();
  }, 100);
});

function fillUniforms() {
  camera.updateMatrixWorld();
  cameraRight.setFromMatrixColumn(camera.matrixWorld, 0);
  cameraUp.setFromMatrixColumn(camera.matrixWorld, 1);
  cameraForward.setFromMatrixColumn(camera.matrixWorld, 2).negate();
  const elevation = current.sun * Math.PI / 180;
  const azimuth = current.azimuth * Math.PI / 180;
  const p = renderPlan;
  // Reuse one typed buffer: no per-frame vector/array allocations on the phone.
  data[0]=p.width; data[1]=p.height; data[2]=elapsed; data[3]=frame;
  data[4]=camera.position.x; data[5]=camera.position.y; data[6]=camera.position.z; data[7]=Math.max(100,1800+camera.position.y*180);
  data[8]=cameraRight.x; data[9]=cameraRight.y; data[10]=cameraRight.z;
  data[12]=cameraUp.x; data[13]=cameraUp.y; data[14]=cameraUp.z;
  data[16]=cameraForward.x; data[17]=cameraForward.y; data[18]=cameraForward.z;
  data[19]=Math.tan(camera.fov*Math.PI/360);
  data[20]=Math.cos(azimuth)*Math.cos(elevation); data[21]=Math.sin(elevation); data[22]=Math.sin(azimuth)*Math.cos(elevation);
  data[24]=current.density/100; data[25]=current.billowing/100; data[26]=state.drift; data[27]=state.seed;
  gustPoint.toArray(gustLocal);worldToCloud(gustLocal,0,gustLocal);
  data[28]=gustLocal[0]; data[29]=gustLocal[1]; data[30]=gustLocal[2]; data[31]=gustAge;
  data[32]=current.golden; data[33]=current.storm; data[34]=28.0+current.storm*6; data[35]=p.steps;
  data[36]=innerWidth/innerHeight; data[37]=p.shadowSteps; data[38]=p.detail; data[39]=p.cutoff;
  data[40]=state.offsets[0]; data[41]=state.offsets[1]; data[42]=state.offsets[2]; data[43]=.99;
  data[44]=Math.cos(state.seed); data[45]=Math.sin(state.seed);
  data[46]=1/(.76+.44*current.billowing/100); data[47]=p.cachedLighting ? 1 : 0;
  const atlas=cloudAtlasLayout(p.lightGrid);
  data[48]=p.lightGrid; data[49]=1/atlas.width; data[50]=1/atlas.height; data[51]=.8+current.storm*2.7;
  fillBounds(data,assets.bounds);
  data[63]=Math.max(0,Math.min(MAX_SURROUNDING,Math.round(state.clouds)));
}
let firstFrame = true;
function tick(now) {
  rafHandle = 0;
  const simulationDt=Math.min(Math.max(0,(now-lastTime)/1000),.5);
  const dt=Math.min(simulationDt,.1);lastTime=now;
  if (!ready || !backend || document.hidden || !onScreen || capturing || externallySuspended || dialog.open) return;
  elapsed+=simulationDt;
  if(state.animate)state.drift+=simulationDt*state.wind/8;
  gustAge+=simulationDt;
  const blend = 1 - Math.exp(-dt * 3.7);
  let parametersMoving = false;
  for (const key of animatedKeys) {
    if (Math.abs(current[key] - state[key]) > .002) {
      current[key] = THREE.MathUtils.lerp(current[key], state[key], blend);
      parametersMoving = true;
    } else if(current[key]!==state[key]) {current[key]=state[key];parametersMoving=true;}
  }
  if (cameraAnimation) {
    const t = Math.min((now - cameraAnimation.start) / cameraAnimation.duration, 1);
    const ease = t*t*(3-2*t);
    camera.position.lerpVectors(cameraAnimation.from, cameraAnimation.to, ease);
    controls.target.lerpVectors(cameraAnimation.targetFrom, cameraAnimation.targetTo, ease);
    if (t >= 1) { cameraAnimation = null; controls.enabled = true; }
  }
  controls.update();
  const moving = previousPosition.distanceToSquared(camera.position) > 1e-12 || 1-Math.abs(previousQuaternion.dot(camera.quaternion)) > 1e-14 || Math.abs(previousFov-camera.fov) > 1e-9;
  if (moving) lastCameraChanged = now;
  previousPosition.copy(camera.position);previousQuaternion.copy(camera.quaternion);previousFov=camera.fov;
  const cameraMoving=interacting||!!cameraAnimation||moving||now-lastCameraChanged<140;
  const available=backend.poll();
  // Camera input changes uniforms, never resolution/quality/FBOs/pipelines.
  // Only an actual viewport/quality/engine change may rebuild a render target.
  if(available&&renderPlanDirty) {
    const next=desiredPlan(cameraMoving);
    if(!sameRenderPlan(renderPlan,next)) {
      backend.resize(innerWidth,innerHeight,next);renderPlan=next;
      invalidFrames=1;lastSubmitted=-Infinity;
    }
    renderPlanDirty=false;syncRenderLabels();
  }
  renderPlan.moving=cameraMoving;
  const evolving=state.animate&&state.wind>0;
  const unsettled=cameraMoving||parametersMoving||gustAge<7;
  const needsFrame=evolving||unsettled||invalidFrames>0||backend.needsPresent;
  if(!needsFrame&&!backend.busy) {measuredFPS=0;$('fps').textContent='0';return;}
  if(!available){wake();return;}
  if(!needsFrame){wake();return;}
  const delay=Math.max(0,1000/renderPlan.fps-.8-(now-lastSubmitted));
  if(delay>1){wake(delay);return;}
  fillUniforms();
  try {
    const result=backend.render(data,0);
    if(result===false){wake();return;}
    if(result==='reused'){invalidFrames=0;wake();return;}
    if(firstFrame&&!backend.isWorker)completeFirstFrame();
  } catch(error) {
    console.error('Cloud render failed:',error);
    if(backend.kind==='webgpu'&&!switching)selectEngine('webgl');
    else {ready=false;showFatal(error);}
    return;
  }
  lastSubmitted=now;frame++;invalidFrames=0;
  fpsFrames++;
  if (now-fpsLast >= 1000) {
    measuredFPS = Math.round(fpsFrames*1000/(now-fpsLast));
    $('fps').textContent = measuredFPS;
    fpsLast = now; fpsFrames = 0;
    $('altitude').textContent = Math.max(0,Math.round(1800+camera.position.y*180)).toLocaleString('en-US');
  }
  wake();
}

controls.addEventListener('start', () => { interacting = true; invalidate(); });
controls.addEventListener('end', () => { interacting = false; wake(); });
controls.addEventListener('change', () => {viewChangeSerial++;invalidate();});
document.addEventListener('visibilitychange', () => {
  if(document.hidden)cancelWake();
  else { lastTime = performance.now(); fpsLast = lastTime; fpsFrames = 0; invalidate(); }
});
window.addEventListener('pagehide',cancelWake);
window.addEventListener('pageshow', () => { lastTime = performance.now(); wake(); });
if ('IntersectionObserver' in window) {
  new IntersectionObserver(entries => {
    onScreen = entries[0].isIntersecting;
    if(!onScreen)cancelWake();
    else { lastTime = performance.now(); invalidate(); }
  }, { threshold: .01 }).observe(viewport);
}

function showFatal(error) {
  $('loading-screen').classList.remove('done');
  $('loading-caption').textContent = 'THE SKY NEEDS A LITTLE HELP';
  $('loading-note').textContent = `Please use a current browser with hardware acceleration enabled. ${error?.message || 'A graphics engine could not be started.'}`;
  $('retry').hidden = false;
}
$('retry').addEventListener('click', () => location.reload());

$('save-diagnostics').addEventListener('click',async()=>{
  const button=$('save-diagnostics');button.disabled=true;
  try{
    const details=await inspectRenderer();
    const report={version:'1.9.1',created:new Date().toISOString(),browser:navigator.userAgent,
      viewport:{width:innerWidth,height:innerHeight,dpr:devicePixelRatio},thread:backend.thread,
      fullQualityPlan:renderPlan,gpu:details.gpu,selection:backend.selection,renderer:details,
      quality:{hiddenDownshift:false,crossViewReprojection:false,fullSamples:2},
      note:'Local diagnostic only. Initialization probes are invisible and use the full displayed raster, intervals, detail and both samples. lastFullFrame excludes later cached-copy/capture timings.'};
    const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));
    const link=document.createElement('a');link.href=url;link.download='Cumulus-performance-report.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),10000);
    toast('Performance report saved. No data was uploaded.');
  }catch(error){toast('Could not save diagnostics: '+error.message,5000);}finally{button.disabled=false;}
});

// A small, transparent inspection surface for performance / renderer testing.
window.__cumulus = {
  version: '1.9.1', model: 'photo-reference-congestus', state, current, camera, controls, clouds: CLOUDS, get backend() { return backend; },
  get ready() { return ready; }, get fps() { return measuredFPS; },
  get frame() { return frame; }, get uniforms() { return data; },
  get zoom() {return {active:inspectionZoom.active,virtualDistance:inspectionZoom.virtualDistance,distance:inspectionZoom.distance,fov:camera.fov};},
  invalidate, resetView, device, get plan() { return renderPlan; },
  get sleeping() { return rafHandle===0&&wakeTimer===0; },
  get gpuMs() { return backend?.lastGpuMs || 0; },
  get workStats() {if(!backend)return null;return backend.isWorker?{...backend.stats,snapshotReuses:backend.snapshotReuses}:backend.inspection.snapshot();},
  inspect:inspectRenderer,async checkGpuError(){return (await inspectRenderer())?.glError??0;},
  get selection(){return backend?.selection||null;},
  suspend() {externallySuspended=true;cancelWake();},
  resume() { externallySuspended = false; lastTime = performance.now(); invalidate(); },
};

async function initialize() {
  try {
    assets = await loadVolumes(progress => { $('loading-progress').style.width = `${progress * 85}%`; }, device.mobile || device.lowMemory ? state.quality === 'performance' ? 64 : 96 : 128);
    zoomProbe = new CloudZoomProbe(assets);
    $('loading-caption').textContent = 'LETTING THE LIGHT IN';
    await selectEngine(state.engine, true);
    $('loading-progress').style.width = '95%';
  } catch (error) { console.error(error); showFatal(error); }
}
initialize();
