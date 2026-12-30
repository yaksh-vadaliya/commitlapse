/** Records a canvas to a video file, in the browser. */

const TYPES = ['video/mp4;codecs=avc1.640028', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'];

export const canRecord = (): boolean => typeof MediaRecorder !== 'undefined' && 'captureStream' in HTMLCanvasElement.prototype;

export interface Recording {
  /** Ends the recording and downloads it. */
  finish(): void;
  /** Ends the recording and throws it away. */
  discard(): void;
}

export function record(canvas: HTMLCanvasElement, project: string, onError: () => void): Recording {
  const stream = canvas.captureStream(30);
  const mimeType = TYPES.find((type) => MediaRecorder.isTypeSupported(type));
  const recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), videoBitsPerSecond: 8_000_000 });
  const parts: Blob[] = [];
  let keep = true;
  recorder.ondataavailable = (e) => parts.push(e.data);
  recorder.onerror = () => {
    keep = false;
    onError();
  };
  recorder.onstop = () => {
    for (const track of stream.getTracks()) track.stop();
    if (!keep) return;
    const type = recorder.mimeType || 'video/webm';
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob(parts, { type }));
    link.download = `${project.replace(/[^\w.-]+/g, '-') || 'commitlapse'}.${type.includes('mp4') ? 'mp4' : 'webm'}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  };
  recorder.start(1000);
  const end = (wanted: boolean) => {
    keep &&= wanted;
    if (recorder.state !== 'inactive') recorder.stop();
  };
  return { finish: () => end(true), discard: () => end(false) };
}
