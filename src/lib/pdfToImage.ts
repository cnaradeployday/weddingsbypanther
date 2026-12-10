"use client";

// Rasterizes the first page of an uploaded PDF — or a modern Illustrator
// .ai file, which Illustrator saves as PDF-compatible by default, so it
// opens the same way here — into a PNG data URL, entirely in the browser.
// pdf.js already ships its own renderer built on the native <canvas> API,
// so this needs no server-side native dependency (no Ghostscript, no
// node-canvas) at all — real PostScript .eps files aren't PDF-compatible
// and aren't handled by this path.
export function isPdfLikeFile(file: File): boolean {
  if (file.type === "application/pdf") return true;
  const name = file.name.toLowerCase();
  return name.endsWith(".pdf") || name.endsWith(".ai");
}

export type RenderedPdfLogo = {
  dataUrl: string;
  // "el logo tiene un borde blanco... podes detectarlo [sin] nada forzado"
  // — a same-size grayscale PNG recording, per pixel, how much real ink
  // pdf.js actually painted there (0 = untouched page, 255 = fully painted,
  // including a deliberately-drawn white shape) — see the render function
  // below for why this is the only point this distinction can be captured
  // at all. Downstream background removal (logoRecolor.ts) treats anything
  // this marks as "painted" as off-limits, whatever color it resolved to,
  // instead of only ever comparing colors.
  paintMaskDataUrl: string;
};

export async function renderPdfFirstPageToDataUrl(file: File): Promise<RenderedPdfLogo> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();

  const buffer = await file.arrayBuffer();
  const pdf = await pdfjs.getDocument({ data: buffer }).promise;
  const page = await pdf.getPage(1);

  // A PDF's own default viewport is 72dpi — far too coarse for a logo
  // that's about to be traced into print-ready curves (vectorizeLogo) or
  // printed directly. Scale up toward a generous max dimension instead of
  // a fixed multiplier, so a huge artboard doesn't produce an enormous
  // canvas while a small one (the common case for a logo) still renders
  // plenty sharp.
  const baseViewport = page.getViewport({ scale: 1 });
  const maxDim = 2000;
  const scale = Math.min(6, Math.max(1, maxDim / Math.max(baseViewport.width, baseViewport.height)));
  const viewport = page.getViewport({ scale });

  const width = Math.ceil(viewport.width);
  const height = Math.ceil(viewport.height);

  // Render onto a TRANSPARENT canvas first, not a white-filled one — a
  // <canvas> starts fully transparent, and pdf.js only paints pixels the
  // PDF itself actually draws, so whatever alpha comes out of THIS render
  // is the one place we can tell "the file really painted this pixel"
  // (alpha > 0 — including a deliberately-drawn white shape) apart from
  // "this is just unpainted page" (alpha = 0). Once composited onto white
  // below, both look pixel-identical forever after — capture the
  // distinction now, into the mask, before that happens.
  const rawCanvas = document.createElement("canvas");
  rawCanvas.width = width;
  rawCanvas.height = height;
  const rawCtx = rawCanvas.getContext("2d");
  if (!rawCtx) throw new Error("Canvas not supported");
  // pdf.js's own default `background` is opaque white — it fills the
  // ENTIRE canvas before drawing content, regardless of what the page
  // itself paints, which silently defeated this whole raw-alpha capture
  // (every pixel came out alpha=255, "painted", including empty margin).
  // Transparent background here is what makes "untouched page" actually
  // read back as alpha=0.
  await page.render({ canvasContext: rawCtx, viewport, background: "rgba(0,0,0,0)" }).promise;
  const raw = rawCtx.getImageData(0, 0, width, height);

  // "el logo tiene un borde blanco, pero la plataforma le saca todo lo
  // blanco" — a PDF page's "white" is usually just unpainted canvas (the
  // implicit white of the page), not an actual white-filled rectangle, so
  // that area rendered as transparent above — the white layer never
  // existed in the rasterized logo at all, before the Remove background
  // picker (even "Never") ever got a pixel to show. Every PDF viewer and
  // Illustrator itself always show a page against white, so compositing
  // the raw render onto a white background now matches that same
  // assumption instead of silently dropping it.
  const visualCanvas = document.createElement("canvas");
  visualCanvas.width = width;
  visualCanvas.height = height;
  const visualCtx = visualCanvas.getContext("2d");
  if (!visualCtx) throw new Error("Canvas not supported");
  visualCtx.fillStyle = "#ffffff";
  visualCtx.fillRect(0, 0, width, height);
  visualCtx.drawImage(rawCanvas, 0, 0);

  // The mask: each pixel's own alpha from the raw (pre-white-fill) render,
  // re-expressed as opaque grayscale (so it survives a plain PNG round
  // trip) — 0 (black) = untouched page, 255 (white) = fully painted ink.
  const maskCanvas = document.createElement("canvas");
  maskCanvas.width = width;
  maskCanvas.height = height;
  const maskCtx = maskCanvas.getContext("2d");
  if (!maskCtx) throw new Error("Canvas not supported");
  const maskImageData = maskCtx.createImageData(width, height);
  for (let i = 0; i < raw.data.length; i += 4) {
    const alpha = raw.data[i + 3];
    maskImageData.data[i] = alpha;
    maskImageData.data[i + 1] = alpha;
    maskImageData.data[i + 2] = alpha;
    maskImageData.data[i + 3] = 255;
  }
  maskCtx.putImageData(maskImageData, 0, 0);

  return { dataUrl: visualCanvas.toDataURL("image/png"), paintMaskDataUrl: maskCanvas.toDataURL("image/png") };
}
