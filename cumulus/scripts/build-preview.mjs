// Add a close/reopen shell to the self-contained simulation. Same document,
// no nested iframe or duplicate volume data, and no external browser window.
import {readFile,writeFile} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const input=resolve(process.argv[2]||resolve(root,'standalone/Cumulus.html'));
const output=resolve(process.argv[3]||resolve(root,'standalone/Cumulus-preview.html'));
if(input===output) throw new Error('Keep the original HTML separate from the preview shell.');
let html=await readFile(input,'utf8');
if(html.includes('id="cp-bar"')) throw new Error('This HTML already contains the preview controls.');
const styles=`
<style id="cp-styles">
#cp-bar{position:fixed;top:0;left:0;right:0;height:40px;z-index:2000;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:0 17px;background:#173a48;color:#f1f7f5;border-bottom:1px solid rgba(255,255,255,.12);font-family:Manrope,system-ui,sans-serif;box-sizing:border-box}
#cp-bar .cp-brand{display:flex;align-items:center;gap:10px;white-space:nowrap;font-size:10px;font-weight:700;letter-spacing:1.8px}
#cp-bar .cp-brand small{font-size:8px;font-weight:400;letter-spacing:.8px;opacity:.65;border-left:1px solid #54717c;padding-left:10px}
#cp-bar .cp-actions{display:flex;align-items:center;gap:14px}
#cp-status{display:flex;align-items:center;gap:6px;font-size:9px;color:#c8dfda;white-space:nowrap}
#cp-status::before{content:'';width:5px;height:5px;border-radius:50%;background:#91c8ad}
.cp-closed #cp-status{color:#e4d1ad}.cp-closed #cp-status::before{background:#d7b475}
#cp-toggle{display:flex;align-items:center;justify-content:center;gap:6px;min-width:110px;height:30px;border:1px solid #64828b;border-radius:7px;padding:0 10px;color:#f4f8f7;background:#244b59;font-family:inherit;font-size:10px;font-weight:600;letter-spacing:0;cursor:pointer}
#cp-toggle:hover{background:#315e6d}#cp-toggle:focus-visible,#cp-reopen:focus-visible{outline:2px solid #acd8e6;outline-offset:3px}
#cp-toggle svg{width:13px;height:13px;flex-shrink:0}#cp-toggle .cp-open-icon{display:none}.cp-closed #cp-toggle .cp-open-icon{display:block}.cp-closed #cp-toggle .cp-close-icon{display:none}
/* Leave the original camera/canvas dimensions alone; only move its header. */
.ui-layer .topbar{transform:translateY(36px)}
#cp-empty{position:fixed;inset:40px 0 0;z-index:1999;display:grid;place-items:center;padding:24px;background:radial-gradient(ellipse at 50% 30%,#d7e9ee 0%,#ecf3f3 65%,#e5eeee 100%);color:#254450;font-family:Manrope,system-ui,sans-serif;box-sizing:border-box}
#cp-empty[hidden]{display:none!important}
#cp-empty .cp-card{width:100%;max-width:390px;padding:37px 26px 30px;text-align:center;border:1px solid #fff;border-radius:21px;background:rgba(255,255,255,.64);box-shadow:0 14px 50px rgba(37,68,80,.06);box-sizing:border-box}
#cp-empty .cp-cloud{width:67px;height:52px;margin:0 auto 24px;color:#7c9eaa}
#cp-empty .cp-eyebrow{font-size:8px;font-weight:600;letter-spacing:2.2px;color:#78929c;margin:0 0 13px}
#cp-empty h2{font-family:'Instrument Serif',Georgia,serif;font-weight:400;font-size:49px;line-height:1.04;letter-spacing:-.8px;margin:0 0 16px}
#cp-empty .cp-copy{font-size:11px;line-height:1.85;color:#68818b;max-width:270px;margin:0 auto 25px}
#cp-reopen{display:inline-flex;align-items:center;justify-content:center;gap:10px;padding:14px 21px;min-height:46px;border:0;border-radius:9px;background:#254f60;color:#f5f9f7;font:600 11px Manrope,system-ui,sans-serif;cursor:pointer}
#cp-reopen:hover{background:#316579}#cp-reopen svg{height:15px;width:15px}
#cp-empty .cp-footnote{font-size:8px;line-height:1.7;color:#8a9fa7;margin:22px 0 0}
.cp-closed #viewport,.cp-closed .ui-layer,.cp-closed .sky-grain,.cp-closed #restore-ui,.cp-closed #toast,.cp-closed #gust-ring{visibility:hidden!important;pointer-events:none!important}
.cp-closed .ui-layer{opacity:0!important;transition:none!important}.cp-closed .loading-screen{display:none!important}
@media(max-width:600px){#cp-bar{padding:0 12px;gap:8px}#cp-bar .cp-brand{font-size:9px;letter-spacing:1.2px;gap:7px}#cp-bar .cp-brand small{font-size:6px;letter-spacing:.6px;padding-left:7px}#cp-bar .cp-actions{gap:10px}#cp-status{font-size:8px}#cp-toggle{min-width:101px;font-size:9px}}
@media(max-width:350px){#cp-bar .cp-brand small{display:none}#cp-bar .cp-actions{gap:8px}}
</style>`;
const shell=`
<header id="cp-bar" aria-label="In-chat preview controls" data-chat-preview>
  <span class="cp-brand">CUMULUS <small>IN-CHAT PREVIEW</small></span>
  <div class="cp-actions">
    <span id="cp-status" role="status" aria-live="polite">Open</span>
    <button id="cp-toggle" type="button" aria-controls="viewport" aria-expanded="true">
      <svg class="cp-close-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m5 5 10 10M5 15 15 5"/></svg>
      <svg class="cp-open-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m7 4 9 6-9 6V4Z"/></svg>
      <span id="cp-toggle-label">Close preview</span>
    </button>
  </div>
</header>
<section id="cp-empty" role="region" aria-labelledby="cp-closed-title" data-chat-preview hidden>
  <div class="cp-card">
    <svg class="cp-cloud" viewBox="0 0 80 60" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M20 42a12 12 0 0 1-1-24 18 18 0 0 1 34-2A13 13 0 1 1 57 42H20Z"/><path d="M16 49h48M27 55h27" stroke-linecap="round"/></svg>
    <p class="cp-eyebrow">YOUR SKY, ON STANDBY</p>
    <h2 id="cp-closed-title">Preview closed.</h2>
    <p class="cp-copy">The simulation is paused, not reset.<br>Your cloud and camera view are still here.</p>
    <button id="cp-reopen" type="button"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m7 4 9 6-9 6V4Z"/></svg>Reopen preview</button>
    <p class="cp-footnote">Close and reopen this preview whenever you like.<br>No new browser tab is needed.</p>
  </div>
</section>
<script>
(() => {
  let closed = false;
  const toggle = document.getElementById('cp-toggle');
  const label = document.getElementById('cp-toggle-label');
  const status = document.getElementById('cp-status');
  const empty = document.getElementById('cp-empty');
  const reopen = document.getElementById('cp-reopen');
  const ui = document.querySelector('.ui-layer');
  function setClosed(value) {
    if (closed === value) return;
    closed = value;
    if (closed) window.__cumulus?.suspend?.();
    document.body.classList.toggle('cp-closed', closed);
    empty.hidden = !closed;
    ui.inert = closed;
    if (closed) ui.setAttribute('aria-hidden', 'true');
    else ui.removeAttribute('aria-hidden');
    toggle.setAttribute('aria-expanded', String(!closed));
    label.textContent = closed ? 'Reopen preview' : 'Close preview';
    status.textContent = closed ? 'Paused' : 'Open';
    if (!closed) window.__cumulus?.resume?.();
    (closed ? reopen : toggle).focus({preventScroll:true});
  }
  toggle.addEventListener('click', () => setClosed(!closed));
  reopen.addEventListener('click', () => setClosed(false));
  // Keep the simulation's keyboard shortcuts from consuming button activation.
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !closed && !document.querySelector('dialog[open]')) {
      event.preventDefault();event.stopImmediatePropagation();setClosed(true);
    } else if (closed || event.target.closest?.('[data-chat-preview]')) {
      event.stopImmediatePropagation();
    }
  }, true);
  window.__cumulusPreview = {
    get isOpen() { return !closed; },
    open: () => setClosed(false), close: () => setClosed(true),
  };
})();
</script>
`;
html=html.replace(/<title>[^<]*<\/title>/,'<title>Cumulus — In-chat Preview</title>');
html=html.replace('</head>',()=>styles+'\n</head>');
const end=html.lastIndexOf('</body>');
if(end<0) throw new Error('The input is not a complete standalone HTML document.');
html=html.slice(0,end)+shell+html.slice(end);
await writeFile(output,html);
console.log(`Created ${output} (${(Buffer.byteLength(html)/1048576).toFixed(2)} MiB). Close / reopen preserves the view and pauses GPU work.`);
