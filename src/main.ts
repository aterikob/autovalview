import './style.css';
import { listCameras, startCamera, stopCamera, getCaps, setTorch, setZoom, captureFrame, captureFull, fileToDataUrl, shrink } from './camera';
import { Detector, diff } from './detector';
import { readText, guessFields, chipsFrom } from './ocr';
import { identifyCard, researchComps, explainError, type CardId } from './ai';
import { SOURCES, buildQuery, scpSearch, scpColumnFor, value, money, type Card, type Comp } from './comps';
import { buildListing, EBAY_SELL_URL } from './listing';
import { putCard, deleteCard, allCards, settings, type SavedCard } from './store';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const show = (id: string, on: boolean) => $(id).classList.toggle('hidden', !on);

let toastTimer = 0;
function toast(msg: string) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.classList.remove('show'), 3000);
}

// ======================= scan record =======================
interface Scan {
  id: string;
  front?: string; back?: string; frontFull?: string; backFull?: string;
  frontSig?: Float32Array; backSig?: Float32Array;
  card: Card; sport: string; cert: string;
  comps: Comp[];
  aiEstimate?: number; aiConfidence?: string; aiSummary?: string;
  listings?: { price: number; title: string; source: string; url: string }[]; askAvg?: number; error?: string;
  scpPrice?: number; scpLabel?: string;
  edited: boolean; saved: boolean; at?: number; valToken?: number; pending?: boolean;
}
const blankCard = (): Card => ({ year: '', set: '', player: '', number: '', parallel: '', grader: '', grade: '' });
let scan: Scan | null = null;
const recent: Scan[] = [];
let gen = 0;
let doneMsg = { text: 'Ready for the next card', kind: 'done' }; // increments per analysis so stale async results are dropped

// ======================= tabs =======================
function goTab(name: string) {
  document.querySelectorAll<HTMLButtonElement>('.tabs button').forEach((x) => x.classList.toggle('active', x.dataset.tab === name));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === `tab-${name}`));
  if (name === 'collection') renderCollection();
}
document.querySelectorAll<HTMLButtonElement>('.tabs button').forEach((b) => b.addEventListener('click', () => goTab(b.dataset.tab!)));
document.addEventListener('click', (e) => {
  const a = (e.target as HTMLElement).closest<HTMLElement>('[data-goto]');
  if (a) { e.preventDefault(); goTab(a.dataset.goto!); }
});

// ======================= camera =======================
const video = $<HTMLVideoElement>('video');
const frameEl = $('frame');
const cameraSelect = $<HTMLSelectElement>('cameraSelect');
const resSelect = $<HTMLSelectElement>('resSelect');
let track: MediaStreamTrack | null = null;

async function refreshCameraList() {
  const cams = await listCameras();
  const prev = cameraSelect.value || localStorage.getItem('cameraId') || '';
  cameraSelect.innerHTML = cams.length
    ? cams.map((c) => `<option value="${esc(c.deviceId)}">${esc(c.label)}</option>`).join('')
    : '<option value="">Default camera</option>';
  if (cams.some((c) => c.deviceId === prev)) cameraSelect.value = prev;
}

async function start() {
  if (!navigator.mediaDevices?.getUserMedia) return camOff('This browser cannot open a camera here. You can still upload a photo.');
  try {
    const [w, h] = resSelect.value.split('x').map(Number);
    const hadLabels = [...cameraSelect.options].some((o) => o.value);
    track = await startCamera(video, cameraSelect.value || undefined, w, h);
    if (!hadLabels) {
      await refreshCameraList(); // labels appear only after permission
      const id = track.getSettings().deviceId;
      if (id) cameraSelect.value = id;
    }
    localStorage.setItem('cameraId', cameraSelect.value);
    show('camPlaceholder', false);
    setupCaps();
    resetDetector();
  } catch (e) {
    const err = e as DOMException;
    camOff(err.name === 'NotAllowedError' ? 'Camera permission was blocked. Allow it in your browser, then tap Start.' : `Camera error: ${err.message}`);
  }
}
function camOff(msg: string) {
  stopCamera();
  track = null;
  $('camMsg').textContent = msg;
  show('camPlaceholder', true);
  setStatus('Camera off');
}
function setupCaps() {
  if (!track) return;
  const caps = getCaps(track);
  show('torchWrap', !!caps.torch);
  if (caps.zoom && caps.zoom.max > caps.zoom.min) {
    const r = $<HTMLInputElement>('zoomRange');
    r.min = String(caps.zoom.min); r.max = String(caps.zoom.max); r.step = String(caps.zoom.step || 0.1);
    r.value = String((track.getSettings() as { zoom?: number }).zoom ?? caps.zoom.min);
    show('zoomWrap', true);
  } else show('zoomWrap', false);
}
$('startBtn').addEventListener('click', start);
cameraSelect.addEventListener('change', start);
resSelect.addEventListener('change', start);
$<HTMLInputElement>('torchToggle').addEventListener('change', (e) => track && setTorch(track, (e.target as HTMLInputElement).checked).catch(() => toast('Light not supported')));
$<HTMLInputElement>('zoomRange').addEventListener('input', (e) => track && setZoom(track, Number((e.target as HTMLInputElement).value)).catch(() => {}));
$<HTMLInputElement>('orientToggle').addEventListener('change', (e) => frameEl.classList.toggle('landscape', (e.target as HTMLInputElement).checked));
navigator.mediaDevices?.addEventListener?.('devicechange', refreshCameraList);

// ======================= auto-scan loop =======================
// States: search -> hold (steady countdown) -> flip (waiting for back) -> busy (identify + value) -> done (result shown, watching for next card)
type ScanState = 'search' | 'hold' | 'flip' | 'busy' | 'done';
let state: ScanState = 'search';
const detector = new Detector(video, frameEl);
const STILL = 4.5;     // motion below this = steady
const MOVING = 9;      // motion above this = card is moving / being flipped
const DETAIL_MIN = 6;  // enough print/edges to be a card, not a blank surface
const NEW_SCENE = 13;  // difference from a previous capture to count as a new view
const HOLD_MS = 700;   // steady this long before capturing
let stillMs = 0, flipStart = 0, flipMoved = false, lastTick = performance.now();
let ignored: Float32Array[] = []; // views that turned out not to be cards

function resetDetector() { stillMs = 0; if (state !== 'busy' && state !== 'done') state = 'search'; }
function setStatus(text: string, kind = '') {
  const s = $('scanStatus');
  s.textContent = text;
  s.className = `status ${kind}`;
}
$('scanStatus').addEventListener('click', () => {
  if (!settings.apiKey && !settings.token) goTab('settings');
  else if (scan) $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
});
function holdBar(frac: number) { $('holdBar').style.transform = `scaleX(${Math.max(0, Math.min(1, frac))})`; }

function seenBefore(g: Float32Array) {
  const refs = [...ignored];
  if (scan?.frontSig) refs.push(scan.frontSig);
  if (scan?.backSig) refs.push(scan.backSig);
  for (const r of recent) { if (r.frontSig) refs.push(r.frontSig); if (r.backSig) refs.push(r.backSig); } // already scanned
  return refs.some((r) => diff(g, r) < NEW_SCENE);
}

function tick() {
  const now = performance.now();
  const dt = now - lastTick;
  lastTick = now;
  const auto = $<HTMLInputElement>('autoToggle').checked;
  const s = track && auto ? detector.sample() : null;
  if (!s) { holdBar(0); if (track && !auto && state !== 'busy') setStatus('Auto-scan paused'); return; }

  if (state === 'search' || state === 'hold' || state === 'done') {
    const candidate = s.motion < STILL && s.detail > DETAIL_MIN && !seenBefore(s.gray);
    const blocked = state === 'done' && scan?.edited && !scan.saved;
    if (candidate && !blocked) {
      stillMs += dt;
      if (state !== 'done' || stillMs > 150) { state = 'hold'; setStatus('Hold steady…', 'active'); }
      holdBar(stillMs / HOLD_MS);
      if (stillMs >= HOLD_MS) captureFront(s.gray);
    } else {
      stillMs = 0; holdBar(0);
      if (state === 'hold') state = scan && scan.front ? 'done' : 'search';
      if (state === 'search') setStatus(s.detail > DETAIL_MIN && s.motion >= STILL ? 'Hold it still…' : 'Show me a card');
      if (state === 'done') setStatus(blocked ? 'Tap Scan next card when you’re ready' : doneMsg.text, doneMsg.kind);
    }
  } else if (state === 'flip') {
    const elapsed = now - flipStart;
    if (s.motion > MOVING) flipMoved = true;
    const isNew = scan?.frontSig ? diff(s.gray, scan.frontSig) > NEW_SCENE : true;
    if (flipMoved && s.motion < STILL && s.detail > DETAIL_MIN && isNew) stillMs += dt; else stillMs = 0;
    holdBar(stillMs / HOLD_MS);
    const left = Math.ceil(((flipMoved ? 7000 : 2500) - elapsed) / 1000);
    setStatus(flipMoved ? 'Hold the back steady…' : `Got the front. Flip it for the back (${left})`, 'active');
    if (stillMs >= HOLD_MS) {
      scan!.back = captureFrame(video, frameEl);
      scan!.backFull = captureFull(video);
      scan!.backSig = s.gray;
      showShots();
      flash();
      analyze();
    } else if ((!flipMoved && elapsed > 2500) || elapsed > 7000) analyze();
  }
}
setInterval(tick, 120);

function flash() {
  const v = $('viewport');
  v.classList.add('flash');
  setTimeout(() => v.classList.remove('flash'), 160);
}

const lastName = (p: string) => p.toLowerCase().replace(/[^a-z\s]/g, '').trim().split(/\s+/).pop() ?? '';
/** True if a single-photo identification looks like the same card as the current scan (e.g. its back). */
function sameCard(a: Card, b: Card, secondsApart: number) {
  if (a.player && b.player) return lastName(a.player) === lastName(b.player);
  if (a.number && b.number) return a.number.replace(/^#/, '').toLowerCase() === b.number.replace(/^#/, '').toLowerCase();
  return secondsApart < 10; // unreadable side shown right after: assume the flip
}

function captureFront(sig: Float32Array) {
  const crop = captureFrame(video, frameEl);
  const full = captureFull(video);
  stillMs = 0; holdBar(0); flash();
  const prev = scan;
  const canPair = !!(prev && prev.front && !prev.back && !prev.saved && !prev.edited && prev.at && performance.now() - prev.at < 60000
    && settings.apiKey && settings.captureBack && prev.card.player);
  if (canPair) { checkOtherSide(prev!, crop, full, sig); return; }
  newScan(crop, full, sig);
  analyze();
}

function newScan(crop: string, full: string, sig: Float32Array) {
  archiveCurrent();
  scan = {
    id: crypto.randomUUID(), front: crop, frontFull: full, frontSig: sig,
    card: blankCard(), sport: '', cert: '', comps: [], edited: false, saved: false, at: performance.now(),
  };
  showShots();
  renderRecent();
}

/** A second view shortly after the first: identify it alone, and only join it to the last card if it's the same card. */
async function checkOtherSide(prev: Scan, crop: string, full: string, sig: Float32Array) {
  state = 'busy';
  const my = ++gen;
  setStatus('Checking this card…', 'busy');
  show('liveValue', false);
  try {
    const id = await identifyCard(settings.apiKey, settings.model, [await shrink(full, 1400, 0.85)]);
    if (my !== gen) return;
    const one: Card = { year: id.year, set: id.set, player: id.player, number: id.number, parallel: id.parallel, grader: id.grader, grade: id.grade };
    if (id.is_card && sameCard(prev.card, one, (performance.now() - (prev.at ?? 0)) / 1000)) {
      scan = prev;
      prev.back = crop; prev.backFull = full; prev.backSig = sig;
      showShots();
      toast('Added the other side of this card.');
      analyze(true);
    } else if (!id.is_card && !id.player) {
      ignored.push(sig); ignored = ignored.slice(-6);
      state = 'done'; finishStatus();
    } else {
      newScan(crop, full, sig);
      analyze(false, id);
    }
  } catch (e) {
    if (my !== gen) return;
    newScan(crop, full, sig);
    analyze();
  }
}

/** Keep the previous unsaved result in "Recent scans" so an auto-scan never loses work. */
function archiveCurrent() {
  if (!scan || !scan.front) return;
  const i = recent.findIndex((r) => r.id === scan!.id);
  if (i >= 0) recent.splice(i, 1);
  recent.unshift(scan);
  recent.length = Math.min(recent.length, 8);
  renderRecent();
}

// ======================= analysis =======================
async function analyze(refine = false, preId?: CardId) {
  if (!scan) return;
  const prevQuery = refine ? buildQuery(scan.card) : '';
  state = 'busy';
  holdBar(0);
  const my = ++gen;
  const s = scan;
  showResult();
  renderPlate(s.card);
  setStatus('Identifying card…', 'busy');
  work('Identifying card…');
  $('estValue').textContent = '…';
  $('estDetail').textContent = '';
  $('confBadge').textContent = '';
  const images = [s.front, s.back].filter(Boolean) as string[];
  try {
    if (settings.apiKey) {
      const full = [s.frontFull ?? s.front, s.backFull ?? s.back].filter(Boolean) as string[];
      const id: CardId = preId ?? await identifyCard(settings.apiKey, settings.model, await Promise.all(full.map((i) => shrink(i, 1400, 0.85))));
      if (my !== gen) return;
      // Auto-captured views that aren't cards are skipped; an uploaded photo is always shown.
      if (!id.is_card && s.frontSig && !id.player) {
        ignored.push(s.frontSig); if (ignored.length > 6) ignored.shift();
        scan = recent.shift() ?? null; renderRecent();
        toast("That didn't look like a card. Try again with the card filling the frame.");
        if (scan) { showResult(); renderAll(); state = 'done'; } else { showEmpty(); state = 'search'; }
        return;
      }
      s.card = { year: id.year, set: id.set, player: id.player, number: id.number, parallel: id.parallel, grader: id.grader, grade: id.grade };
      s.sport = id.sport; s.cert = id.cert_number;
      if (id.notes) work(id.notes);
    } else {
      const text = await readText(images, (p, st) => work(st === 'recognizing text' ? `Reading text… ${Math.round(p * 100)}%` : `${st}…`));
      if (my !== gen) return;
      s.card = { ...blankCard(), ...guessFields(text) };
      $('ocrChips').innerHTML = chipsFrom(text).map((w) => `<button type="button" class="chip">${esc(w)}</button>`).join('');
    }
  } catch (e) {
    if (my !== gen) return;
    s.error = explainError(e);
    work(`Couldn't identify the card: ${s.error}`, true);
    setStatus(`Couldn't identify: ${s.error}`, 'error');
  }
  fillForm(s.card);
  renderPlate(s.card);
  ($('editBox') as HTMLDetailsElement).open = !s.card.player;
  state = 'done';
  if (refine && buildQuery(s.card) === prevQuery && (s.pending || s.comps.length || s.askAvg || s.scpPrice)) {
    renderComps(); renderValue(); finishStatus();
    return;
  }
  doneMsg = { text: `${s.card.player || 'Card'}: checking prices…`, kind: 'busy' };
  setStatus(doneMsg.text, doneMsg.kind);
  const mineScan = scan;
  await runValuation(my);
  if (scan === mineScan) finishStatus();
}

async function runValuation(my: number) {
  const s = scan!;
  s.valToken = my; s.pending = true;
  const mine = () => s.valToken === my; // a newer lookup for this card replaces this one
  const paint = () => { if (s === scan) { renderValue(); renderComps(); } else renderRecent(); };
  const q = buildQuery(s.card);
  $('queryOut').textContent = q ? `Search: ${q}` : '';
  renderSources(q);
  show('updateBtn', false);
  s.comps = s.comps.filter((c) => c.source === 'You'); // keep manual comps, refresh found ones
  s.aiEstimate = s.scpPrice = s.askAvg = undefined;
  s.listings = []; s.error = undefined;
  renderComps(); renderValue();
  if (!q) { work('Add the player and set to look up a value.', true); return; }
  const jobs: Promise<void>[] = [];
  const msgs: string[] = [];
  if (settings.token) {
    msgs.push('SportsCardsPro');
    jobs.push(scpSearch(settings.token, buildQuery({ ...s.card, grader: '', grade: '' })).then((ps) => {
      if (!mine() || !ps.length) return;
      const col = scpColumnFor(s.card.grader, s.card.grade);
      const p = ps[0].prices.find((x) => x.label === col);
      if (p?.cents) { s.scpPrice = p.cents / 100; s.scpLabel = `${ps[0].name} (${col})`; }
      paint();
    }).catch((e) => { if (mine()) { s.error = s.error ?? `SportsCardsPro: ${(e as Error).message}`; if (s === scan) work(`SportsCardsPro: ${(e as Error).message}`, true); } }));
  }
  if (settings.apiKey) {
    msgs.push('sold comps on the web');
    jobs.push(researchComps(settings.apiKey, settings.model, q, s.card).then((r) => {
      if (!mine()) return;
      s.comps = [...s.comps, ...r.comps.filter((c) => c.price > 0).map((c) => ({
        price: c.price, date: c.date, source: c.source, note: c.title, url: c.url, match: c.grade_match,
      }))];
      s.aiEstimate = r.estimate > 0 ? r.estimate : undefined;
      s.listings = (r.listings ?? []).filter((l) => l.price > 0);
      const asks = s.listings.map((l) => l.price);
      s.askAvg = r.asking_average > 0 ? r.asking_average : asks.length ? asks.reduce((a, b) => a + b, 0) / asks.length : undefined;
      s.aiConfidence = r.confidence; s.aiSummary = r.summary;
      paint();
    }).catch((e) => { if (mine()) { s.error = explainError(e); if (s === scan) work(`Price search failed: ${s.error}`, true); } }));
  }
  if (!jobs.length) {
    work('Add an Anthropic API key or SportsCardsPro token in Settings for automatic values. Meanwhile, use the links below.', true);
    renderValue();
    return;
  }
  work(`Checking ${msgs.join(' and ')}…`);
  await Promise.all(jobs);
  if (!mine()) return;
  s.pending = false;
  if (s === scan) { if (!$('workStatus').classList.contains('warn')) work(s.aiSummary ?? ''); renderValue(); } else renderRecent();
}

function finishStatus() {
  if (!scan) return;
  const v = computeValue(scan);
  if (!settings.apiKey && !settings.token) doneMsg = { text: 'Tap here to add your API key', kind: 'error' };
  else if (v) doneMsg = { text: `${scan.card.player || 'Card'}: ${money(v.est)}`, kind: 'done' };
  else if (scan.error) doneMsg = { text: `Error: ${scan.error}`, kind: 'error' };
  else if (!scan.card.player) doneMsg = { text: "Couldn't read the card. Try closer, with less glare", kind: 'error' };
  else doneMsg = { text: `${scan.card.player}: no prices found`, kind: 'error' };
  setStatus(doneMsg.text, doneMsg.kind);
}

function work(text: string, warn = false) {
  const w = $('workStatus');
  w.textContent = text;
  w.classList.toggle('warn', warn);
  w.classList.toggle('spin', !warn && /…$/.test(text));
}

/** Final number: matching sold comps, then the AI estimate, then the price guide, then asking prices, then near-match sales. */
function daysAgo(d: string) { const t = Date.parse(d); return isNaN(t) ? Infinity : (Date.now() - t) / 864e5; }
function fmtDate(d: string) { const t = Date.parse(d); return isNaN(t) ? d : new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); }

/** Which matching sales to value from: the last 90 days if there are 2+, else the 5 most recent dated ones, else all. */
function pickRecent(matching: Comp[]) {
  const dated = matching.filter((c) => c.date && isFinite(daysAgo(c.date))).sort((a, b) => b.date.localeCompare(a.date));
  const recent = dated.filter((c) => daysAgo(c.date) <= 90);
  if (recent.length >= 2) return { use: recent, note: `${recent.length} sales in the last 90 days` };
  if (dated.length) return { use: dated.slice(0, 5), note: `the ${Math.min(5, dated.length)} most recent sales (none in the last 90 days)` };
  return { use: matching, note: `${matching.length} sales without dates` };
}

function computeValue(s: Scan) {
  const all = s.comps.filter((c) => c.match !== false);
  const pick = pickRecent(all);
  const matching = pick.use;
  const v0 = value(matching, settings.method);
  const last = [...all].filter((c) => c.date).sort((a, b) => b.date.localeCompare(a.date))[0];
  const lastTxt = last ? ` Last sold ${money(last.price)} on ${fmtDate(last.date)}.` : '';
  const v = v0 ? { ...v0, n: v0.n } : null;
  if (v && v.n >= 2) return { est: v.estimate, label: 'Estimated value', detail: `Median of ${pick.note}, ${money(v.low)} to ${money(v.high)}.${lastTxt}${s.askAvg ? ` Listed now for about ${money(s.askAvg)}.` : ''}`, conf: pick.note.startsWith('the') || pick.note.includes('without') ? 'low' : v.n >= 5 ? 'high' : 'medium' };
  const ask = s.askAvg ? ` Listed now for about ${money(s.askAvg)}.` : '';
  if (s.aiEstimate) return { est: s.aiEstimate, label: 'Estimated value', detail: `Based on limited sales data.${s.scpPrice ? ` SportsCardsPro guide: ${money(s.scpPrice)}.` : ''}${ask}`, conf: s.aiConfidence ?? 'low' };
  if (s.scpPrice) return { est: s.scpPrice, label: 'Price guide value', detail: `SportsCardsPro guide: ${s.scpLabel}.${ask}`, conf: 'medium' };
  if (v) return { est: v.estimate, label: 'Estimated value', detail: `From 1 matching sale.${ask}`, conf: 'low' };
  if (s.askAvg) return { est: s.askAvg, label: 'Average asking price', detail: `No recent sales found, so this is the average of ${s.listings?.length || 'current'} active listings. Cards usually sell below asking.`, conf: 'low' };
  const near = value(s.comps, settings.method);
  if (near) return { est: near.estimate, label: 'Rough estimate', detail: `No exact sales found. Based on ${near.n} sales of similar versions.`, conf: 'low' };
  return null;
}

function renderPlate(c: Card) {
  $('plateSet').textContent = [c.year, c.set, c.number && `#${c.number}`].filter(Boolean).join(' ');
  $('platePlayer').textContent = c.player || (state === 'busy' ? 'Identifying…' : 'Unknown player');
  $('platePar').textContent = c.parallel;
  $('plateGrader').textContent = c.grader || 'Raw';
  $('plateGrade').textContent = c.grader ? c.grade : '';
  $('plateGrade').classList.toggle('hidden', !c.grader);
}

function renderValue() {
  if (!scan) return;
  renderPlate(scan.card);
  const v = computeValue(scan);
  const pending = !!scan.pending || state === 'busy' || $('workStatus').classList.contains('spin');
  const noKeys = !settings.apiKey && !settings.token;
  $('valueLabel').textContent = v ? v.label : 'Estimated value';
  $('estValue').textContent = v ? money(v.est) : pending ? '…' : noKeys ? 'Needs setup' : 'Not found';
  $('estDetail').innerHTML = v ? esc(v.detail)
    : pending ? 'Searching sales and listings…'
    : noKeys ? 'Paste your Anthropic API key in <a href="#" data-goto="settings">Settings</a> on this device to get values.'
    : scan.error ? `The price search didn't finish: ${esc(scan.error)}`
    : 'No sales or listings turned up. Check the details, or add a sale you found below.';
  const b = $('confBadge');
  b.textContent = v ? `${v.conf} confidence` : '';
  b.className = `badge ${v ? v.conf : ''}`;
  // glanceable value on the camera view (handy on phones where the details are below)
  $('liveName').textContent = [scan.card.player, scan.card.grader && `${scan.card.grader} ${scan.card.grade}`].filter(Boolean).join(', ') || 'Card';
  $('livePrice').textContent = $('estValue').textContent ?? '';
  show('liveValue', true);
}

function renderComps() {
  if (!scan) return;
  const rows = scan.comps.map((c, i) => `<li class="${c.match === false ? 'nomatch' : ''}">
    <b class="price">${money(c.price)}</b>
    <span class="sale"><span>${c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener noreferrer">${esc(c.source)}</a>` : esc(c.source)}${c.date ? ` <span class="when">${esc(c.date)}</span>` : ''}</span>
      <span class="muted small clip">${esc(c.note)}${c.match === false ? ' (different version, not counted)' : ''}</span></span>
    <button type="button" class="link" data-del="${i}" aria-label="Remove this sale">✕</button></li>`);
  if (scan.listings?.length) {
    rows.push(`<li class="subhead">Listed for sale now${scan.askAvg ? `, average ${money(scan.askAvg)}` : ''}</li>`);
    for (const l of scan.listings) rows.push(`<li class="listed"><b class="price">${money(l.price)}</b>
      <span class="sale"><span>${l.url ? `<a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.source)}</a>` : esc(l.source)} <span class="when">asking</span></span>
      <span class="muted small clip">${esc(l.title)}</span></span><span></span></li>`);
  }
  if (scan.scpPrice) rows.push(`<li><b class="price">${money(scan.scpPrice)}</b><span class="sale">SportsCardsPro price guide<span class="muted small clip">${esc(scan.scpLabel)}</span></span><span></span></li>`);
  $('compRows').innerHTML = rows.join('') || '<li class="muted small none">No sales found yet.</li>';
  ($('compsBox') as HTMLDetailsElement).querySelector('summary')!.firstChild!.textContent = scan.comps.length ? 'Recent sales ' : scan.listings?.length ? 'Listings ' : 'Recent sales ';
  const m = scan.comps.filter((c) => c.match !== false).length;
  $('compCount').textContent = scan.comps.length ? `${m} matching` : '';
}
$('compRows').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-del]');
  if (!b || !scan) return;
  scan.comps.splice(Number(b.dataset.del), 1);
  renderComps(); renderValue();
});
$<HTMLFormElement>('compForm').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!scan) return;
  const f = e.target as HTMLFormElement;
  const fd = new FormData(f);
  const price = parseFloat(String(fd.get('price')).replace(/[$,\s]/g, ''));
  if (!(price > 0)) return toast('Enter a price.');
  scan.comps.push({ price, date: today(), source: 'You', note: String(fd.get('note') || ''), match: true });
  f.reset();
  renderComps(); renderValue();
});

function renderSources(q: string) {
  $('sourceLinks').innerHTML = q ? `<span class="muted small">Look it up on</span> ` + SOURCES.map((s) =>
    `<a class="src" data-id="${s.id}" href="${esc(s.url(q))}" target="_blank" rel="noopener noreferrer" title="${esc(s.what)}">${s.name}</a>`).join('') : '';
}
$('sourceLinks').addEventListener('click', async (e) => {
  const a = (e.target as HTMLElement).closest<HTMLAnchorElement>('a.src');
  if (!a || !scan) return;
  const s = SOURCES.find((x) => x.id === a.dataset.id)!;
  if (s.access !== 'link') {
    try { await navigator.clipboard.writeText(buildQuery(scan.card)); toast('Search copied. Paste it into the search box there.'); } catch { /* blocked */ }
  }
});

// ======================= details form =======================
const form = $<HTMLFormElement>('cardForm');
function readForm(): Card {
  const fd = new FormData(form);
  const g = (k: string) => String(fd.get(k) ?? '').trim();
  return { year: g('year'), set: g('set'), player: g('player'), number: g('number'), parallel: g('parallel'), grader: g('grader'), grade: g('grade') };
}
function fillForm(c: Card) {
  for (const [k, v] of Object.entries(c)) (form.elements.namedItem(k) as HTMLInputElement).value = v;
}
function onEdit() {
  if (!scan) return;
  scan.card = readForm();
  scan.edited = true;
  show('updateBtn', true);
  renderPlate(scan.card);
  $('queryOut').textContent = `Search: ${buildQuery(scan.card)}`;
  if ($('listingBox').classList.contains('hidden') === false) renderListing();
}
form.addEventListener('input', onEdit);
form.addEventListener('change', onEdit);
$('ocrChips').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('.chip');
  if (!b) return;
  const input = form.elements.namedItem('player') as HTMLInputElement;
  input.value = `${input.value} ${b.textContent}`.trim();
  b.classList.add('used');
  onEdit();
});
$('updateBtn').addEventListener('click', async () => {
  if (!scan) return;
  scan.card = readForm();
  const my = ++gen;
  doneMsg = { text: `${scan.card.player || 'Card'}: checking prices…`, kind: 'busy' };
  const mineScan = scan;
  await runValuation(my);
  if (scan === mineScan) finishStatus();
});

// ======================= result panel =======================
function showShots() {
  const f = $<HTMLImageElement>('shotFront'), b = $<HTMLImageElement>('shotBack');
  if (scan?.front) { f.src = scan.front; f.classList.remove('hidden'); } else f.classList.add('hidden');
  if (scan?.back) { b.src = scan.back; b.classList.remove('hidden'); } else b.classList.add('hidden');
}
function showResult() {
  show('emptyState', false); show('result', true); show('listingBox', false);
  $('ocrChips').innerHTML = '';
  if (scan) fillForm(scan.card);
}
function showEmpty() { show('emptyState', true); show('result', false); show('liveValue', false); showShots(); }
function renderAll() {
  if (!scan) return showEmpty();
  showShots(); fillForm(scan.card); renderComps(); renderValue();
  const q = buildQuery(scan.card);
  renderSources(q);
  $('queryOut').textContent = q ? `Search: ${q}` : '';
  show('updateBtn', scan.edited);
  work(scan.aiSummary ?? '');
}

function renderRecent() {
  const items = recent.filter((r) => r !== scan);
  show('recentBox', items.length > 0);
  $('recent').innerHTML = items.map((r) => {
    const v = computeValue(r);
    return `<button class="recent-item" data-recent="${r.id}">
      ${r.front ? `<img src="${r.front}" alt="" />` : ''}
      <span><b>${esc(r.card.player || 'Unidentified')}</b><br><span class="muted small">${esc([r.card.year, r.card.set].filter(Boolean).join(' '))}</span><br>
      <span class="est-sm">${v ? money(v.est) : r.pending ? '<span class="muted small">checking…</span>' : ''}</span>${r.saved ? ' <span class="muted small">saved</span>' : ''}</span></button>`;
  }).join('');
}
$('recent').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-recent]');
  if (!b) return;
  const r = recent.find((x) => x.id === b.dataset.recent);
  if (!r) return;
  gen++;
  archiveCurrent();
  scan = r;
  state = 'done';
  showResult(); renderAll(); renderRecent();
});

$('nextBtn').addEventListener('click', () => {
  gen++;
  archiveCurrent();
  // don't immediately re-capture the card that's still in view
  for (const g of [scan?.frontSig, scan?.backSig]) if (g) ignored.push(g);
  ignored = ignored.slice(-6);
  scan = null;
  state = 'search';
  doneMsg = { text: 'Ready for the next card', kind: 'done' };
  showEmpty();
  renderRecent();
  setStatus('Show me a card');
});

// ======================= collection =======================
$('saveBtn').addEventListener('click', async () => {
  if (!scan) return;
  scan.card = readForm();
  const v = computeValue(scan);
  const rec: SavedCard = {
    id: scan.id, created: new Date().toISOString(), card: scan.card, query: buildQuery(scan.card),
    comps: scan.comps, estimate: v?.est,
    front: scan.front ? await shrink(scan.front) : undefined,
    back: scan.back ? await shrink(scan.back) : undefined,
  };
  await putCard(rec);
  scan.saved = true;
  toast('Added to your collection.');
  updateCount();
});

async function updateCount() {
  const cards = await allCards();
  $('collCount').textContent = String(cards.length);
  return cards;
}
async function renderCollection() {
  const cards = await updateCount();
  const total = cards.reduce((a, c) => a + (c.estimate ?? 0), 0);
  $('collTotal').textContent = cards.length ? `Total estimated value: ${money(total)}` : '';
  $('collection').innerHTML = cards.length
    ? cards.map((c) => `<div class="card-item">
        ${c.front ? `<img src="${c.front}" alt="" />` : '<div class="noimg">No photo</div>'}
        <div class="info"><b>${esc(c.card.player || 'Unnamed card')}</b>
          <div class="muted small">${esc([c.card.year, c.card.set, c.card.number && '#' + c.card.number].filter(Boolean).join(' '))}</div><div class="muted small">${esc([c.card.parallel, c.card.grader ? `${c.card.grader} ${c.card.grade}` : 'Raw'].filter(Boolean).join(', '))}</div>
          <div class="est-sm">${c.estimate ? money(c.estimate) : '<span class="muted">No value yet</span>'}</div>
          <div class="row"><button class="small" data-open="${c.id}">Open</button><button class="small link" data-remove="${c.id}">Delete</button></div>
        </div></div>`).join('')
    : '<p class="muted">No cards saved yet.</p>';
}
$('collection').addEventListener('click', async (e) => {
  const t = e.target as HTMLElement;
  const openId = t.closest<HTMLElement>('[data-open]')?.dataset.open;
  const delId = t.closest<HTMLElement>('[data-remove]')?.dataset.remove;
  if (delId) {
    const b = t.closest<HTMLButtonElement>('button')!;
    if (b.dataset.confirm) { await deleteCard(delId); renderCollection(); }
    else { b.dataset.confirm = '1'; b.textContent = 'Tap again to delete'; }
  } else if (openId) {
    const c = (await allCards()).find((x) => x.id === openId);
    if (!c) return;
    gen++;
    archiveCurrent();
    scan = { id: c.id, front: c.front, back: c.back, card: c.card, sport: '', cert: '', comps: c.comps, edited: false, saved: true };
    state = 'done';
    goTab('scan');
    showResult(); renderAll(); renderRecent();
  }
});
$('exportBtn').addEventListener('click', async () => {
  const cards = await allCards();
  const head = ['Year', 'Set', 'Player', 'Number', 'Parallel', 'Grader', 'Grade', 'Estimated value', 'Comps', 'Comp prices', 'Search query', 'Saved'];
  const q = (s: unknown) => `"${String(s ?? '').replace(/"/g, '""')}"`;
  const rows = cards.map((c) => [c.card.year, c.card.set, c.card.player, c.card.number, c.card.parallel, c.card.grader, c.card.grade,
    c.estimate?.toFixed(2) ?? '', c.comps.length, c.comps.map((x) => x.price.toFixed(2)).join('; '), c.query, c.created.slice(0, 10)].map(q).join(','));
  download(new Blob([[head.map(q).join(','), ...rows].join('\n')], { type: 'text/csv' }), `autovalview-collection-${today()}.csv`);
});
function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ======================= eBay listing =======================
function renderListing() {
  if (!scan) return;
  const v = computeValue(scan);
  const l = buildListing(readForm(), scan.sport, scan.cert, v?.est ?? 0);
  $<HTMLInputElement>('lTitle').value = l.title;
  $('titleLen').textContent = `${l.title.length}/80`;
  if (!$<HTMLInputElement>('lPrice').dataset.touched) $<HTMLInputElement>('lPrice').value = l.price ? l.price.toFixed(2) : '';
  $<HTMLInputElement>('lCond').value = l.condition;
  $('lSpecs').innerHTML = l.specifics.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('');
  $<HTMLTextAreaElement>('lDesc').value = l.description;
}
$('listBtn').addEventListener('click', () => {
  const box = $('listingBox');
  const opening = box.classList.contains('hidden');
  delete $<HTMLInputElement>('lPrice').dataset.touched;
  if (opening) renderListing();
  box.classList.toggle('hidden', !opening);
  if (opening) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
});
$('lPrice').addEventListener('input', () => ($<HTMLInputElement>('lPrice').dataset.touched = '1'));
$('lTitle').addEventListener('input', () => ($('titleLen').textContent = `${$<HTMLInputElement>('lTitle').value.length}/80`));
async function copy(text: string, what: string) {
  try { await navigator.clipboard.writeText(text); toast(`${what} copied.`); } catch { toast('Copy was blocked by the browser.'); }
}
$('copyTitle').addEventListener('click', () => copy($<HTMLInputElement>('lTitle').value, 'Title'));
$('copyDesc').addEventListener('click', () => {
  const specs = [...$('lSpecs').querySelectorAll('tr')].map((r) => `${r.cells[0].textContent}: ${r.cells[1].textContent}`).join('\n');
  copy(`${$<HTMLTextAreaElement>('lDesc').value}\n\n${specs}`, 'Description');
});
$('dlPhotos').addEventListener('click', async () => {
  if (!scan) return;
  const base = buildQuery(scan.card).replace(/[^\w]+/g, '-').slice(0, 60) || 'card';
  for (const [img, side] of [[scan.front, 'front'], [scan.back, 'back']] as const) {
    if (img) download(await (await fetch(img)).blob(), `${base}-${side}.jpg`);
  }
});
$<HTMLAnchorElement>('openEbay').href = EBAY_SELL_URL;

// ======================= upload =======================
$<HTMLInputElement>('uploadInput').addEventListener('change', async (e) => {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  if (!f) return;
  archiveCurrent();
  scan = { id: crypto.randomUUID(), front: await fileToDataUrl(f), card: blankCard(), sport: '', cert: '', comps: [], edited: false, saved: false };
  input.value = '';
  showShots();
  analyze();
});

// ======================= settings =======================
function loadSettings() {
  $<HTMLInputElement>('apiKey').value = settings.apiKey;
  $<HTMLSelectElement>('model').value = settings.model;
  $<HTMLInputElement>('scpToken').value = settings.token;
  $<HTMLInputElement>('captureBack').checked = settings.captureBack;
  $<HTMLSelectElement>('valMethod').value = settings.method;
  const needsSetup = !settings.apiKey && !settings.token;
  show('setupHint', needsSetup);
  show('setupDot', needsSetup);
}
function saveSettings() {
  settings.apiKey = $<HTMLInputElement>('apiKey').value.trim();
  settings.model = $<HTMLSelectElement>('model').value;
  settings.token = $<HTMLInputElement>('scpToken').value.trim();
  settings.captureBack = $<HTMLInputElement>('captureBack').checked;
  settings.method = $<HTMLSelectElement>('valMethod').value as typeof settings.method;
  $('settingsMsg').textContent = 'Saved.';
  setTimeout(() => ($('settingsMsg').textContent = ''), 2000);
  loadSettings();
  renderValue();
}
$('saveSettings').addEventListener('click', saveSettings);
// Save as you type so a pasted key is never lost by forgetting to tap Save
for (const id of ['apiKey', 'model', 'scpToken', 'captureBack', 'valMethod']) $(id).addEventListener('change', saveSettings);

// ======================= init =======================
// One-tap setup: a link ending in #key=... saves the key on this device, then removes it from the address bar.
if (location.hash.startsWith('#key=')) {
  const k = decodeURIComponent(location.hash.slice(5)).trim();
  if (k) { settings.apiKey = k; setTimeout(() => toast('API key saved on this device.'), 300); }
  history.replaceState(null, '', location.pathname + location.search);
}
loadSettings();
updateCount();
refreshCameraList().catch(() => {}).then(start);
