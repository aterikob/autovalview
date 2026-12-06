// On-device OCR with Tesseract.js plus simple heuristics to pre-fill card fields.
import { createWorker, type Worker } from 'tesseract.js';

let worker: Promise<Worker> | null = null;
function getWorker(onProgress: (p: number, status: string) => void) {
  if (!worker) {
    // Engine + model are served from our own /tesseract folder (see scripts/copy-tesseract.mjs).
    const base = new URL('tesseract/', document.baseURI).href;
    worker = createWorker('eng', 1, {
      workerPath: `${base}worker.min.js`,
      corePath: base,
      langPath: base,
      logger: (m: { progress: number; status: string }) => onProgress(m.progress, m.status),
    });
  }
  return worker;
}

/** Light preprocessing: grayscale + contrast stretch, upscaled so small print reads better. */
async function preprocess(dataUrl: string): Promise<HTMLCanvasElement> {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const target = 1800;
  const s = Math.max(1, target / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
  const ctx = c.getContext('2d')!;
  ctx.drawImage(img, 0, 0, c.width, c.height);
  const d = ctx.getImageData(0, 0, c.width, c.height);
  let min = 255, max = 0;
  const g = new Uint8ClampedArray(d.width * d.height);
  for (let i = 0, j = 0; i < d.data.length; i += 4, j++) {
    const v = 0.299 * d.data[i] + 0.587 * d.data[i + 1] + 0.114 * d.data[i + 2];
    g[j] = v; if (v < min) min = v; if (v > max) max = v;
  }
  const range = Math.max(1, max - min);
  for (let i = 0, j = 0; i < d.data.length; i += 4, j++) {
    const v = ((g[j] - min) * 255) / range;
    d.data[i] = d.data[i + 1] = d.data[i + 2] = v;
  }
  ctx.putImageData(d, 0, 0);
  return c;
}

export async function readText(images: string[], onProgress: (p: number, status: string) => void): Promise<string> {
  const w = await getWorker(onProgress);
  const out: string[] = [];
  for (const src of images) {
    const canvas = await preprocess(src);
    const { data } = await w.recognize(canvas);
    out.push(data.text);
  }
  return out.join('\n');
}

const BRANDS = [
  'Topps Chrome', 'Bowman Chrome', 'Bowman Draft', 'Topps Finest', 'Topps Heritage', 'Stadium Club', 'Upper Deck', 'Young Guns',
  'National Treasures', 'Contenders', 'Donruss Optic', 'Prizm', 'Select', 'Mosaic', 'Optic', 'Donruss', 'Hoops', 'Chronicles',
  'Phoenix', 'Spectra', 'Immaculate', 'Flawless', 'Obsidian', 'Revolution', 'Absolute', 'Certified', 'Score', 'Leaf', 'Fleer',
  'Skybox', 'Bowman', 'Topps', 'Panini', 'Upper Deck', 'O-Pee-Chee', 'Goudey', 'Pacific', 'Playoff',
];

export interface Guess { year?: string; set?: string; number?: string; grader?: string; grade?: string; parallel?: string }

export function guessFields(text: string): Guess {
  const g: Guess = {};
  const t = text.replace(/[|]/g, ' ');
  // Grading slab label: "PSA ... GEM MT 10", "BGS 9.5", "SGC 96" etc.
  const grader = t.match(/\b(PSA|BGS|BECKETT|SGC|CGC)\b/i);
  if (grader) {
    g.grader = grader[1].toUpperCase() === 'BECKETT' ? 'BGS' : grader[1].toUpperCase();
    const labelled = t.match(/\b(?:GEM\s*MT|GEM\s*MINT|MINT|NM-MT|NM|EX-MT|PRISTINE|BLACK\s*LABEL)\s*(10|[1-9](?:\.5)?)\b(?!\d)/i);
    const afterGrader = t.slice(grader.index! + grader[0].length).match(/^\D{0,20}?\b(10|[1-9](?:\.5)?)\b(?!\d)/);
    const grade = labelled ?? afterGrader;
    if (grade) g.grade = grade[1];
  }
  // Year: prefer card-style "2018-19" seasons, then any 19xx/20xx (ignore copyright lines last).
  const season = t.match(/\b(19[5-9]\d|20[0-4]\d)\s*[-/]\s*(\d{2})\b/);
  const years = [...t.matchAll(/\b(19[0-9]\d|20[0-4]\d)\b/g)].map((m) => m[1]);
  if (season) g.year = `${season[1]}-${season[2]}`;
  else if (years.length) {
    // the most frequent year tends to be the product year
    const counts = new Map<string, number>();
    years.forEach((y) => counts.set(y, (counts.get(y) ?? 0) + 1));
    g.year = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  }
  // Card number: "#123", "No. 123", "NO 45", or alphanumeric like "#RA-LD"
  const num = t.match(/(?:#|\bNo\.?\s?)\s*([A-Z]{0,4}-?\d{1,4}[A-Z]?)\b/i);
  if (num) g.number = num[1];
  // Brand / set
  const lower = t.toLowerCase();
  const found = BRANDS.filter((b) => lower.includes(b.toLowerCase()));
  if (found.length) {
    const manuf = found.find((b) => ['Panini', 'Topps', 'Upper Deck', 'Leaf', 'Fleer', 'Donruss', 'Bowman'].includes(b));
    const product = found.find((b) => b !== manuf);
    g.set = [manuf, product].filter(Boolean).join(' ');
  }
  const par: string[] = [];
  if (/\b(RC|ROOKIE)\b/i.test(t)) par.push('RC');
  if (/\bAUTO(GRAPH)?\b/i.test(t)) par.push('Auto');
  const serial = t.match(/\b\d{1,4}\s*\/\s*(\d{1,4})\b/);
  if (serial) par.push(`/${serial[1]}`);
  if (par.length) g.parallel = par.join(' ');
  return g;
}

/** Candidate words to offer as tap-to-add chips (likely names / set words). */
export function chipsFrom(text: string): string[] {
  const words = text
    .split(/[\s,.;:()"“”]+/)
    .map((w) => w.replace(/[^A-Za-z0-9'\-/#.]/g, ''))
    .filter((w) => w.length >= 2 && /[A-Za-z]/.test(w));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const w of words) {
    const k = w.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(w);
    if (out.length >= 60) break;
  }
  return out;
}
