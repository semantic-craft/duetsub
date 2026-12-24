export interface PictureInPictureVideo {
  disablePictureInPicture?: boolean;
  requestPictureInPicture?: () => Promise<unknown>;
  getRootNode?: () => unknown;
  readonly videoWidth?: number;
  readonly videoHeight?: number;
}

export interface PictureInPictureDocument {
  readonly pictureInPictureEnabled?: boolean;
  readonly pictureInPictureElement?: unknown;
  exitPictureInPicture?: () => Promise<void>;
}

const MIN_PIP_ASPECT_RATIO = 0.25;
const MAX_PIP_ASPECT_RATIO = 4.0;

export function clampPipAspectRatio(ratio: number): number {
  return Math.min(MAX_PIP_ASPECT_RATIO, Math.max(MIN_PIP_ASPECT_RATIO, ratio));
}

function browserDocument(): PictureInPictureDocument | undefined {
  return typeof document === 'undefined' ? undefined : document;
}

export function isElementInPictureInPicture(
  video: PictureInPictureVideo,
  doc: PictureInPictureDocument | undefined = browserDocument(),
): boolean {
  // Check both shadow root (e.g. Disney+ Shadow DOM player) and document.
  const root = video.getRootNode?.() as
    | { readonly pictureInPictureElement?: unknown }
    | undefined;
  if (root?.pictureInPictureElement === video) return true;
  return doc?.pictureInPictureElement === video;
}

export function readVideoPipState(
  video: PictureInPictureVideo,
  doc: PictureInPictureDocument | undefined = browserDocument(),
): { readonly active: boolean; readonly aspectRatio?: number } {
  const active = isElementInPictureInPicture(video, doc);
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (
    typeof width === 'number' &&
    typeof height === 'number' &&
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0
  ) {
    return {
      active,
      aspectRatio: clampPipAspectRatio(width / height),
    };
  }
  return { active };
}

export async function exitNativePictureInPicture(
  video: PictureInPictureVideo,
  doc: PictureInPictureDocument | undefined = browserDocument(),
): Promise<void> {
  if (typeof doc?.exitPictureInPicture !== 'function') return;
  const active = () =>
    isElementInPictureInPicture(video, doc) || doc.pictureInPictureElement != null;
  if (!active()) return;
  try {
    await doc.exitPictureInPicture();
  } catch (error) {
    // A concurrent browser exit may have already closed the window.
    if (active()) throw error;
  }
}

export async function toggleNativePictureInPicture(
  video: PictureInPictureVideo,
  doc: PictureInPictureDocument | undefined = browserDocument(),
): Promise<boolean> {
  if (doc === undefined) return false;

  try {
    if (isElementInPictureInPicture(video, doc)) {
      await exitNativePictureInPicture(video, doc);
      return false;
    }
    if (
      doc.pictureInPictureEnabled &&
      typeof video.requestPictureInPicture === 'function'
    ) {
      if (video.disablePictureInPicture) {
        video.disablePictureInPicture = false;
      }
      await video.requestPictureInPicture();
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
