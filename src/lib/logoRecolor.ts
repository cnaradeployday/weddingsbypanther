"use client";

import { keyOutWhiteBackground, keyOutWhiteBackgroundConnectedToEdge, keyOutWhiteBackgroundSmart } from "./backgroundKey";
import type { LogoRemoveWhiteMode } from "@/components/customizer/types";

// Flattens an uploaded logo into a solid silhouette filled with `hex`,
// keeping its original alpha shape — how a one-color print/engrave/
// embroider technique actually reproduces a multi-color upload. Draws the
// source image to a canvas, keys out a flat white background into
// transparency when the source has no real alpha of its own (a JPG, or a
// PNG exported "flattened" onto white — otherwise there'd be nothing to key
// off and the fill would cover the whole rectangle), then paints the fill
// color only where the image is still opaque (globalCompositeOperation
// "source-in"), so the result traces the logo's true silhouette.
export function recolorLogoToSolid(dataUrl: string, hex: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("Canvas not supported"));
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      keyOutWhiteBackground(imageData.data, canvas.width, canvas.height);
      ctx.putImageData(imageData, 0, 0);
      ctx.globalCompositeOperation = "source-in";
      ctx.fillStyle = hex;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL("image/png"));
    };
    img.onerror = reject;
    img.src = dataUrl;
  });
}

// Removes a flat white background from the logo exactly as uploaded, with no
// recoloring — a standalone action for a customer/admin who wants a
// transparent logo under a full-color technique, independent of the
// automatic silhouette flattening a single-color technique triggers via
// recolorLogoToSolid above. keyOutWhiteBackground already no-ops when the
// image has no white to key or already carries real transparency, so this
// safely returns the original data URL unchanged in that case.
export function removeLogoBackground(dataUrl: string): Promise<string> {
  return removeLogoBackgroundByMode(dataUrl, "all");
}

function loadImageDataFromDataUrl(dataUrl: string): Promise<{ data: Uint8ClampedArray; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("Canvas not supported"));
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      resolve({ data: imageData.data, width: canvas.width, height: canvas.height });
    };
    img.onerror = reject;
    img.src = dataUrl;
  });
}

// EDIT-11's three "Remove white" options: Never (return the upload
// untouched), Background only (key just the region connected to the
// image's outer edge, preserving white fully enclosed inside the
// artwork), All background color (the same, plus small enclosed holes
// like a letter's counter — see keyOutWhiteBackgroundSmart for why a big
// enclosed shape in that same color is left alone instead of cut out too).
//
// `paintMaskDataUrl` (PDF/.ai uploads only — see pdfToImage.ts) protects
// whatever it marks as real ink from either mode, even when that ink
// happens to be the same color as the detected background — e.g. a
// deliberately-drawn white badge behind a logo, which a plain color
// comparison can't tell apart from the page's own unpainted white margin.
// Silently ignored (falls back to pure color comparison) when its size
// doesn't match the logo's own — e.g. a stale mask left over from before a
// crop changed the logo's dimensions.
export function removeLogoBackgroundByMode(
  dataUrl: string,
  mode: LogoRemoveWhiteMode,
  paintMaskDataUrl?: string | null
): Promise<string> {
  if (mode === "never") return Promise.resolve(dataUrl);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = async () => {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("Canvas not supported"));
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);

      let maskData: Uint8ClampedArray | null = null;
      if (paintMaskDataUrl) {
        try {
          const mask = await loadImageDataFromDataUrl(paintMaskDataUrl);
          if (mask.width === canvas.width && mask.height === canvas.height) maskData = mask.data;
        } catch {
          // Fall back to pure color comparison below.
        }
      }

      const changed =
        mode === "background"
          ? keyOutWhiteBackgroundConnectedToEdge(imageData.data, canvas.width, canvas.height, 32, maskData)
          : keyOutWhiteBackgroundSmart(imageData.data, canvas.width, canvas.height, 32, maskData);
      if (!changed) {
        resolve(dataUrl);
        return;
      }
      ctx.putImageData(imageData, 0, 0);
      resolve(canvas.toDataURL("image/png"));
    };
    img.onerror = reject;
    img.src = dataUrl;
  });
}
