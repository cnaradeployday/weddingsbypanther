// Crops a data URL image to a rectangle expressed as 0-1 fractions of the
// source image's own natural size — pure enough to unit test the fraction
// math even though the actual pixel work needs a canvas (browser-only).

export type CropRect = { x: number; y: number; width: number; height: number };

export function clampCropRect(rect: CropRect): CropRect {
  const width = Math.min(1, Math.max(0.05, rect.width));
  const height = Math.min(1, Math.max(0.05, rect.height));
  const x = Math.min(1 - width, Math.max(0, rect.x));
  const y = Math.min(1 - height, Math.max(0, rect.y));
  return { x, y, width, height };
}

export function cropRectToPixels(rect: CropRect, naturalWidth: number, naturalHeight: number) {
  return {
    x: Math.round(rect.x * naturalWidth),
    y: Math.round(rect.y * naturalHeight),
    width: Math.round(rect.width * naturalWidth),
    height: Math.round(rect.height * naturalHeight),
  };
}

// Bakes a 90°-multiple rotation into the image's own pixels, so the crop
// tool can show (and crop) the logo right-side up exactly as it already
// appears on the canvas, instead of the raw as-uploaded orientation. Only
// exact 90° multiples are supported — swapping width/height is then exact,
// with no interpolation or letterboxing ambiguity (an arbitrary angle would
// need real bounding-box geometry for comparatively little benefit, since
// typed/dragged rotations are rarely used to fix a sideways source file the
// way a quick 90°/180°/270° turn is).
export function rotateImageDataUrl90(dataUrl: string, deg: number): Promise<string> {
  const steps = (((Math.round(deg / 90) % 4) + 4) % 4) as 0 | 1 | 2 | 3;
  if (steps === 0) return Promise.resolve(dataUrl);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      const swapped = steps === 1 || steps === 3;
      const canvas = document.createElement("canvas");
      canvas.width = swapped ? h : w;
      canvas.height = swapped ? w : h;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("Canvas not supported"));
        return;
      }
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate((steps * 90 * Math.PI) / 180);
      ctx.drawImage(img, -w / 2, -h / 2, w, h);
      resolve(canvas.toDataURL("image/png"));
    };
    img.onerror = reject;
    img.src = dataUrl;
  });
}

export function cropImageDataUrl(dataUrl: string, rect: CropRect): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const naturalWidth = img.naturalWidth || img.width;
      const naturalHeight = img.naturalHeight || img.height;
      const px = cropRectToPixels(clampCropRect(rect), naturalWidth, naturalHeight);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, px.width);
      canvas.height = Math.max(1, px.height);
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("Canvas not supported"));
        return;
      }
      ctx.drawImage(img, px.x, px.y, px.width, px.height, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL("image/png"));
    };
    img.onerror = reject;
    img.src = dataUrl;
  });
}
