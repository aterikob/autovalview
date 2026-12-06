import './style.css';
import { listCameras, primePermission, startCamera, stopCamera, getCaps, setTorch, setZoom, captureFrame, fileToDataUrl, shrink } from './camera';
import { readText, guessFields, chipsFrom } from './ocr';
import { SOURCES, buildQuery, scpSearch, scpColumnFor, value, money, type Card, type Comp } from './comps';
import { putCard, deleteCard, allCards, settings, type SavedCard } from './store';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function toast(msg: string) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout((t as unknown as { _h: number })._h);
  (t as unknown as { _h: number })._h = window.setTimeout(() => t.classList.remove('show'), 2600);
}

// ---------------- state ----------------
let editingId: string | null = null;
let front: string | undefined;
let back: string | undefined;
let comps: Comp[] = [];
let track: MediaStreamTrack | null = null;
let queryEdited = false;

// ---------------- tabs ----------------
document.querySelectorAll<HTMLButtonElement>('.tabs button').forEach((b) =>
  b.addEventListener('click', () => {
    document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('active', x === b));
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === `tab-${b.dataset.tab}`));
    if (b.dataset.tab === 'collection') renderCollection();
  }),
);

// ---------------- camera ----------------
const video = $<HTMLVideoElement>('video');
const cameraSelect = $<HTMLSelectElement>('cameraSelect');
const resSelect = $<HTMLSelectElement>('resSelect');

async function refreshCameraList() {
  const cams = await listCameras();
  const prev = cameraSelect.value || localStorage.getItem('cameraId') || '';
  cameraSelect.innerHTML = cams.length
    ? cams.map((c) => `<option value="${esc(c.deviceId)}">${esc(c.label)}</option>`).join('')
    : '<option value="">Default camera</option>';
  if (cams.some((c) => c.deviceId === prev)) cameraSelect.value = prev;
}

async function start() {
  if (!navigator.mediaDevices?.getUserMedia) {
    toast('This browser cannot open a camera here. Use HTTPS, or upload a photo.');
    return;
  }
  try {
    // Labels are empty until permission is granted, so prime once.
    if (!cameraSelect.value || cameraSelect.options[0]?.text.startsWith('Camera ')) {
      await primePermission();
      await refreshCameraList();
    }
    const [w, h] = resSelect.value.split('x').map(Number);
    track = await startCamera(video, cameraSelect.value || undefined, w, h);
    localStorage.setItem('cameraId', cameraSelect.value);
    $('camPlaceholder').classList.add('hidden');
    $('startBtn').textContent = 'Stop camera';
    $<HTMLButtonElement>('captureFront').disabled = false;
    $<HTMLButtonElement>('captureBack').disabled = false;
    setupCaps();
    const s = track.getSettings();
    if (s.width) toast(`Camera on: ${s.width}×${s.height}`);
  } catch (e) {
    const err = e as DOMException;
    toast(err.name === 'NotAllowedError' ? 'Camera permission was denied.' : `Camera error: ${err.message}`);
  }
}

function stop() {
  stopCamera();
  track = null;
  video.srcObject = null;
  $('camPlaceholder').classList.remove('hidden');
  $('startBtn').textContent = 'Start camera';
  $<HTMLButtonElement>('captureFront').disabled = true;
  $<HTMLButtonElement>('captureBack').disabled = true;
  $('torchWrap').classList.add('hidden');
  $('zoomWrap').classList.add('hidden');
}

function setupCaps() {
  if (!track) return;
  const caps = getCaps(track);
  $('torchWrap').classList.toggle('hidden', !caps.torch);
  $<HTMLInputElement>('torchToggle').checked = false;
  const zw = $('zoomWrap');
  if (caps.zoom && caps.zoom.max > caps.zoom.min) {
    const r = $<HTMLInputElement>('zoomRange');
    r.min = String(caps.zoom.min); r.max = String(caps.zoom.max); r.step = String(caps.zoom.step || 0.1);
    r.value = String((track.getSettings() as { zoom?: number }).zoom ?? caps.zoom.min);
    zw.classList.remove('hidden');
  } else zw.classList.add('hidden');
}

$('startBtn').addEventListener('click', () => (track ? stop() : start()));
cameraSelect.addEventListener('change', () => track && start());
resSelect.addEventListener('change', () => track && start());
$<HTMLInputElement>('torchToggle').addEventListener('change', (e) => track && setTorch(track, (e.target as HTMLInputElement).checked).catch(() => toast('Light not supported')));
$<HTMLInputElement>('zoomRange').addEventListener('input', (e) => track && setZoom(track, Number((e.target as HTMLInputElement).value)).catch(() => {}));
$<HTMLInputElement>('orientToggle').addEventListener('change', (e) => $('frame').classList.toggle('landscape', (e.target as HTMLInputElement).checked));
navigator.mediaDevices?.addEventListener?.('devicechange', refreshCameraList);

function setShot(which: 'front' | 'back', data: string | undefined) {
  if (which === 'front') front = data; else back = data;
  const img = $<HTMLImageElement>(which === 'front' ? 'shotFront' : 'shotBack');
  if (data) img.src = data; else img.removeAttribute('src');
  img.parentElement!.classList.toggle('empty', !data);
  $<HTMLButtonElement>('ocrBtn').disabled = !front && !back;
}

function flash() {
  const v = $('viewport');
  v.classList.add('flash');
  setTimeout(() => v.classList.remove('flash'), 150);
}

$('captureFront').addEventListener('click', () => { setShot('front', captureFrame(video, $('frame'))); flash(); runOcr(); });
$('captureBack').addEventListener('click', () => { setShot('back', captureFrame(video, $('frame'))); flash(); runOcr(); });
$<HTMLInputElement>('uploadInput').addEventListener('change', async (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (!f) return;
  const data = await fileToDataUrl(f);
  setShot(front ? 'back' : 'front', data);
  (e.target as HTMLInputElement).value = '';
  runOcr();
});

// ---------------- OCR ----------------
const form = $<HTMLFormElement>('cardForm');
function getCard(): Card {
  const fd = new FormData(form);
  const g = (k: string) => String(fd.get(k) ?? '').trim();
  return { year: g('year'), set: g('set'), player: g('player'), number: g('number'), parallel: g('parallel'), grader: g('grader'), grade: g('grade') };
}
function setCard(c: Partial<Card>, onlyEmpty = false) {
  for (const [k, v] of Object.entries(c)) {
    const el = form.elements.namedItem(k) as HTMLInputElement | HTMLSelectElement | null;
    if (el && v && (!onlyEmpty || !el.value)) el.value = v;
  }
  onCardChange();
}

let ocrBusy = false;
let ocrAgain = false;
async function runOcr() {
  if (ocrBusy) { ocrAgain = true; return; } // a new photo arrived mid-read; read again after
  const imgs = [front, back].filter(Boolean) as string[];
  if (!imgs.length) return;
  ocrBusy = true;
  const status = $('ocrStatus');
  status.textContent = 'Reading text…';
  try {
    const text = await readText(imgs, (p, s) => {
      status.textContent = s === 'recognizing text' ? `Reading text… ${Math.round(p * 100)}%` : `${s}…`;
    });
    const guess = guessFields(text);
    setCard(guess, true);
    const chips = chipsFrom(text);
    $('ocrChips').innerHTML = chips.map((w) => `<button type="button" class="chip">${esc(w)}</button>`).join('');
    const filled = Object.keys(guess).length;
    status.textContent = chips.length ? `Found ${filled} field${filled === 1 ? '' : 's'}. Tap words below to add them to Player.` : 'No readable text. Fill in the details by hand.';
  } catch (e) {
    status.textContent = `OCR failed: ${(e as Error).message}`;
  } finally {
    ocrBusy = false;
    if (ocrAgain) { ocrAgain = false; runOcr(); }
  }
}
$('ocrBtn').addEventListener('click', runOcr);
$('ocrChips').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('.chip');
  if (!b) return;
  const input = form.elements.namedItem('player') as HTMLInputElement;
  input.value = `${input.value} ${b.textContent}`.trim();
  b.classList.add('used');
  onCardChange();
});

// ---------------- query + comps ----------------
const queryOut = $<HTMLInputElement>('queryOut');
function currentQuery() { return queryOut.value.trim(); }

function onCardChange() {
  if (!queryEdited) queryOut.value = buildQuery(getCard());
  renderSources();
  scheduleScp();
}
form.addEventListener('input', () => { queryEdited = false; onCardChange(); });
form.addEventListener('change', () => { queryEdited = false; onCardChange(); });
queryOut.addEventListener('input', () => { queryEdited = true; renderSources(); scheduleScp(); });

function renderSources() {
  const q = currentQuery();
  $('sourceLinks').innerHTML = SOURCES.map((s) => `
    <a class="source ${q ? '' : 'disabled'}" data-id="${s.id}" href="${q ? esc(s.url(q)) : '#'}" target="_blank" rel="noopener noreferrer">
      <div class="src-head"><b>${s.name}</b><span class="badge ${s.access}">${s.access === 'api' ? 'API' : s.access === 'link' ? 'Opens search' : 'Opens + copies query'}</span></div>
      <div class="muted small">${s.what}</div>
    </a>`).join('');
}
$('sourceLinks').addEventListener('click', async (e) => {
  const a = (e.target as HTMLElement).closest<HTMLAnchorElement>('a.source');
  if (!a) return;
  const q = currentQuery();
  if (!q) { e.preventDefault(); toast('Fill in the card details first.'); return; }
  const s = SOURCES.find((x) => x.id === a.dataset.id)!;
  if (s.access !== 'link') {
    try { await navigator.clipboard.writeText(q); toast('Search copied. Paste it into the search box on the site.'); } catch { /* clipboard blocked */ }
  }
});

// SportsCardsPro (debounced)
let scpTimer = 0;
function scheduleScp() {
  clearTimeout(scpTimer);
  scpTimer = window.setTimeout(runScp, 700);
}
async function runScp() {
  const box = $('scpResults');
  const token = settings.token;
  const q = currentQuery();
  if (!token) { box.innerHTML = 'Add a SportsCardsPro API token in Settings to see prices here.'; return; }
  if (!q) { box.textContent = 'Fill in the card details to search.'; return; }
  // The grade belongs in the column choice, not the product search.
  const c = getCard();
  const productQ = queryEdited ? q : buildQuery({ ...c, grader: '', grade: '' });
  box.textContent = 'Searching…';
  try {
    const products = await scpSearch(token, productQ);
    if (!products.length) { box.textContent = 'No matching products. Try fewer words.'; return; }
    const col = scpColumnFor(c.grader, c.grade);
    box.innerHTML = products.map((p) => {
      const main = p.prices.find((x) => x.label === col);
      const cells = p.prices.filter((x) => x.cents).map((x) => `<span class="${x.label === col ? 'hl' : ''}">${x.label}: ${money(x.cents! / 100)}</span>`).join('');
      return `<div class="scp-item">
        <div class="row spread"><div><b>${esc(p.name)}</b><div class="muted small">${esc(p.set)}</div></div>
        ${main?.cents ? `<button type="button" class="small" data-add="${main.cents}" data-name="${esc(p.name)}">Use ${money(main.cents / 100)} (${col})</button>` : ''}</div>
        <div class="scp-prices">${cells || '<span class="muted">No prices</span>'}</div></div>`;
    }).join('');
  } catch (e) {
    box.textContent = `SportsCardsPro: ${(e as Error).message}`;
  }
}
$('scpResults').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-add]');
  if (!b) return;
  comps.push({ price: Number(b.dataset.add) / 100, date: new Date().toISOString().slice(0, 10), source: 'SportsCardsPro', note: `guide: ${b.dataset.name}` });
  renderComps();
});

// Manual comps
const compForm = $<HTMLFormElement>('compForm');
(compForm.elements.namedItem('date') as HTMLInputElement).value = new Date().toISOString().slice(0, 10);
compForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const fd = new FormData(compForm);
  const price = parseFloat(String(fd.get('price')).replace(/[$,\s]/g, ''));
  if (!(price > 0)) { toast('Enter a price.'); return; }
  comps.push({ price, date: String(fd.get('date') || ''), source: String(fd.get('source')), note: String(fd.get('note') || '') });
  (compForm.elements.namedItem('price') as HTMLInputElement).value = '';
  (compForm.elements.namedItem('note') as HTMLInputElement).value = '';
  renderComps();
});

function renderComps() {
  $('compRows').innerHTML = comps.map((c, i) => `<tr><td>${money(c.price)}</td><td>${esc(c.date)}</td><td>${esc(c.source)}</td><td>${esc(c.note)}</td>
    <td><button type="button" class="link" data-del="${i}" aria-label="Remove">✕</button></td></tr>`).join('');
  const v = value(comps, settings.method);
  $('valuation').innerHTML = v
    ? `<div class="est">${money(v.estimate)}</div><div class="muted small">Estimated value from ${v.n} comp${v.n === 1 ? '' : 's'} (${v.method}). Range ${money(v.low)} to ${money(v.high)}.</div>`
    : '<div class="muted small">Add a few recent sold prices to get an estimated value.</div>';
}
$('compRows').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-del]');
  if (!b) return;
  comps.splice(Number(b.dataset.del), 1);
  renderComps();
});

// ---------------- save / reset ----------------
function reset() {
  editingId = null;
  form.reset();
  setShot('front', undefined);
  setShot('back', undefined);
  comps = [];
  queryEdited = false;
  $('ocrChips').innerHTML = '';
  $('ocrStatus').textContent = '';
  onCardChange();
  renderComps();
}
$('resetBtn').addEventListener('click', reset);

$('saveBtn').addEventListener('click', async () => {
  const card = getCard();
  if (!card.player && !card.set && !front) { toast('Nothing to save yet.'); return; }
  const v = value(comps, settings.method);
  const rec: SavedCard = {
    id: editingId ?? crypto.randomUUID(),
    created: new Date().toISOString(),
    card, query: currentQuery(), comps: [...comps], estimate: v?.estimate,
    front: front ? await shrink(front) : undefined,
    back: back ? await shrink(back) : undefined,
  };
  await putCard(rec);
  toast('Saved to collection.');
  reset();
  updateCount();
});

// ---------------- collection ----------------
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
          <div class="muted small">${esc([c.card.year, c.card.set, c.card.number && '#' + c.card.number, c.card.parallel, c.card.grader && `${c.card.grader} ${c.card.grade}`].filter(Boolean).join(' · '))}</div>
          <div class="est-sm">${c.estimate ? money(c.estimate) : '<span class="muted">No value yet</span>'} <span class="muted small">${c.comps.length} comps</span></div>
          <div class="row"><button class="small" data-open="${c.id}">Open</button><button class="small link" data-remove="${c.id}">Delete</button></div>
        </div></div>`).join('')
    : '<p class="muted">No cards saved yet. Scan one on the Scan tab.</p>';
}
$('collection').addEventListener('click', async (e) => {
  const t = e.target as HTMLElement;
  const openId = t.closest<HTMLElement>('[data-open]')?.dataset.open;
  const delId = t.closest<HTMLElement>('[data-remove]')?.dataset.remove;
  if (delId) {
    if (confirm('Delete this card from your collection?')) { await deleteCard(delId); renderCollection(); }
  } else if (openId) {
    const c = (await allCards()).find((x) => x.id === openId);
    if (!c) return;
    reset();
    editingId = c.id;
    form.reset();
    setCard(c.card);
    setShot('front', c.front);
    setShot('back', c.back);
    comps = [...c.comps];
    queryOut.value = c.query; queryEdited = c.query !== buildQuery(c.card);
    renderSources();
    renderComps();
    document.querySelector<HTMLButtonElement>('.tabs button[data-tab="scan"]')!.click();
  }
});

$('exportBtn').addEventListener('click', async () => {
  const cards = await allCards();
  const head = ['Year', 'Set', 'Player', 'Number', 'Parallel', 'Grader', 'Grade', 'Estimated value', 'Comps', 'Comp prices', 'Search query', 'Saved'];
  const q = (s: unknown) => `"${String(s ?? '').replace(/"/g, '""')}"`;
  const rows = cards.map((c) => [c.card.year, c.card.set, c.card.player, c.card.number, c.card.parallel, c.card.grader, c.card.grade,
    c.estimate?.toFixed(2) ?? '', c.comps.length, c.comps.map((x) => x.price.toFixed(2)).join('; '), c.query, c.created.slice(0, 10)].map(q).join(','));
  const blob = new Blob([[head.map(q).join(','), ...rows].join('\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `autovalview-collection-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
});

// ---------------- settings ----------------
$<HTMLInputElement>('scpToken').value = settings.token;
$<HTMLSelectElement>('valMethod').value = settings.method;
$('saveSettings').addEventListener('click', () => {
  settings.token = $<HTMLInputElement>('scpToken').value.trim();
  settings.method = $<HTMLSelectElement>('valMethod').value as typeof settings.method;
  $('settingsMsg').textContent = 'Saved.';
  setTimeout(() => ($('settingsMsg').textContent = ''), 2000);
  renderComps();
  scheduleScp();
});

// ---------------- init ----------------
refreshCameraList().catch(() => {});
setShot('front', undefined);
setShot('back', undefined);
onCardChange();
renderComps();
updateCount();
