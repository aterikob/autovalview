// Watches the card frame and decides when a card is held steady enough to capture.
import { frameRect } from './camera';

const W = 48, H = 66; // tiny grayscale sample of the frame region

export interface Sample { gray: Float32Array; motion: number; detail: number }

export class Detector {
  private c = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;
  private prev: Float32Array | null = null;
  private video: HTMLVideoElement;
  private frame: HTMLElement;

  constructor(video: HTMLVideoElement, frame: HTMLElement) {
    this.video = video; this.frame = frame;
    this.c.width = W; this.c.height = H;
    this.ctx = this.c.getContext('2d', { willReadFrequently: true })!;
  }

  sample(): Sample | null {
    if (!this.video.videoWidth) return null;
    const { sx, sy, sw, sh } = frameRect(this.video, this.frame);
    this.ctx.drawImage(this.video, sx, sy, sw, sh, 0, 0, W, H);
    const d = this.ctx.getImageData(0, 0, W, H).data;
    const gray = new Float32Array(W * H);
    for (let i = 0, j = 0; j < gray.length; i += 4, j++) gray[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    // detail: mean gradient (cards have print, borders and text; a blank desk or hand is smoother)
    let detail = 0;
    for (let y = 1; y < H; y++) for (let x = 1; x < W; x++) {
      const k = y * W + x;
      detail += Math.abs(gray[k] - gray[k - 1]) + Math.abs(gray[k] - gray[k - W]);
    }
    detail /= (W - 1) * (H - 1);
    const motion = this.prev ? diff(gray, this.prev) : 255;
    this.prev = gray;
    return { gray, motion, detail };
  }
}

/** Mean absolute difference after normalizing brightness, 0..255. */
export function diff(a: Float32Array, b: Float32Array): number {
  let ma = 0, mb = 0;
  for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b[i]; }
  ma /= a.length; mb /= b.length;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - ma - (b[i] - mb));
  return s / a.length;
}
