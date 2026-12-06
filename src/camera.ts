// Camera access: device listing, start/stop, torch/zoom, and frame capture.

export interface CameraInfo { deviceId: string; label: string }

let stream: MediaStream | null = null;

export async function listCameras(): Promise<CameraInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === 'videoinput')
    .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Camera ${i + 1}` }));
}

/** Ask for permission once so device labels become available. */
export async function primePermission(): Promise<void> {
  const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
  s.getTracks().forEach((t) => t.stop());
}

export async function startCamera(video: HTMLVideoElement, deviceId: string | undefined, width: number, height: number): Promise<MediaStreamTrack> {
  stopCamera();
  const video_: MediaTrackConstraints = {
    width: { ideal: width },
    height: { ideal: height },
  };
  if (deviceId) video_.deviceId = { exact: deviceId };
  else video_.facingMode = { ideal: 'environment' };
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: video_, audio: false });
  } catch (e) {
    // Some cameras reject the resolution; retry with no size hints.
    if ((e as DOMException).name === 'OverconstrainedError') {
      stream = await navigator.mediaDevices.getUserMedia({ video: deviceId ? { deviceId: { exact: deviceId } } : true, audio: false });
    } else throw e;
  }
  video.srcObject = stream;
  await video.play().catch(() => {});
  const track = stream.getVideoTracks()[0];
  // Continuous autofocus helps a lot with close-up cards, where supported.
  const caps = getCaps(track);
  if (caps.focusMode?.includes('continuous')) {
    track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] }).catch(() => {});
  }
  return track;
}

export function stopCamera() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}

// Capabilities beyond the standard lib typings (torch, zoom, focusMode).
export interface ExtCaps { torch?: boolean; zoom?: { min: number; max: number; step: number }; focusMode?: string[] }
export function getCaps(track: MediaStreamTrack): ExtCaps {
  return (track.getCapabilities?.() ?? {}) as ExtCaps;
}
export function setTorch(track: MediaStreamTrack, on: boolean) {
  return track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
}
export function setZoom(track: MediaStreamTrack, zoom: number) {
  return track.applyConstraints({ advanced: [{ zoom } as MediaTrackConstraintSet] });
}

/**
 * Grab the region of the video under the on-screen card frame, at full sensor resolution.
 * The video is shown with object-fit: cover, so map the frame's on-screen rect back to source pixels.
 */
/** Region of the video (in source pixels) that sits under the on-screen card frame (video uses object-fit: cover). */
export function frameRect(video: HTMLVideoElement, frameEl: HTMLElement) {
  const vw = video.videoWidth, vh = video.videoHeight;
  const vr = video.getBoundingClientRect();
  const fr = frameEl.getBoundingClientRect();
  const scale = Math.max(vr.width / vw, vr.height / vh);
  const offX = (vr.width - vw * scale) / 2;
  const offY = (vr.height - vh * scale) / 2;
  let sx = (fr.left - vr.left - offX) / scale;
  let sy = (fr.top - vr.top - offY) / scale;
  let sw = fr.width / scale, sh = fr.height / scale;
  sx = Math.max(0, sx); sy = Math.max(0, sy);
  sw = Math.min(vw - sx, sw); sh = Math.min(vh - sy, sh);
  return { sx, sy, sw, sh };
}

/** Grab the card frame region at full sensor resolution. */
export function captureFrame(video: HTMLVideoElement, frameEl: HTMLElement): string {
  const { sx, sy, sw, sh } = frameRect(video, frameEl);
  const c = document.createElement('canvas');
  c.width = Math.round(sw); c.height = Math.round(sh);
  c.getContext('2d')!.drawImage(video, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.92);
}

/** Whole camera frame, downscaled, for identification (the card may sit partly outside the guide frame). */
export function captureFull(video: HTMLVideoElement, maxSide = 1400): string {
  const s = Math.min(1, maxSide / Math.max(video.videoWidth, video.videoHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(video.videoWidth * s); c.height = Math.round(video.videoHeight * s);
  c.getContext('2d')!.drawImage(video, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.88);
}

export function fileToDataUrl(file: File): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result as string);
    r.onerror = rej;
    r.readAsDataURL(file);
  });
}

/** Downscale for storage (collection thumbnails). */
export async function shrink(dataUrl: string, maxSide = 600, quality = 0.8): Promise<string> {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const s = Math.min(1, maxSide / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', quality);
}
