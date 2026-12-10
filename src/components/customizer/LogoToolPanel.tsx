"use client";

import { useMemo, useState } from "react";
import { fileToDataUrl } from "@/lib/dataUrl";
import { nearestPantone, hexToCmyk } from "@/lib/pantoneMatch";
import { isPdfLikeFile, renderPdfFirstPageToDataUrl } from "@/lib/pdfToImage";
import type { LogoRemoveWhiteMode } from "./types";

// A generous technical safety cap, not a business rule — no maximum upload
// size is defined anywhere in the product/technique configuration
// (DISCOVERY.md), so this only guards against a pathologically large file
// freezing the tab while it's read/decoded, not a configured limit.
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

// Labels kept generic ("background color," not "white") since the
// underlying detection now samples the logo's own border to find whatever
// flat color its background actually is — white, black, or anything else
// — instead of assuming white.
const REMOVE_WHITE_OPTIONS: { id: LogoRemoveWhiteMode; label: string; hint: string }[] = [
  { id: "never", label: "Never", hint: "Keep the logo exactly as uploaded." },
  { id: "background", label: "Background only", hint: "Removes the detected background color around the edges, keeps that color where it appears inside the logo." },
  { id: "all", label: "All background color", hint: "Removes the background plus small gaps like letter counters; bigger shapes drawn in that same color are kept." },
];

export function LogoToolPanel({
  preview,
  onUpload,
  onReplace,
  onRemove,
  onCrop,
  cropPreparing,
  removeWhiteMode,
  onChangeRemoveWhiteMode,
  removeWhiteModePreviews,
  isLowRes,
  sizeLabel,
  detectedColors,
  processing,
  selectedInkColor,
  onSelectInkColor,
  selectedPantoneHexes,
  onTogglePantone,
}: {
  preview: string | null;
  // `paintMaskDataUrl` is set only for a PDF/.ai upload (pdfToImage.ts) —
  // null for a plain image, which has no such distinction to capture.
  onUpload: (file: File, dataUrl: string, paintMaskDataUrl?: string | null) => void;
  onReplace: (file: File, dataUrl: string, paintMaskDataUrl?: string | null) => void;
  onRemove: () => void;
  onCrop: () => void;
  // True while the current on-canvas rotation is being baked into the
  // image's pixels before the crop modal opens (see ProductConfigurator's
  // openCropModal) — near-instant for a typical logo, but still async.
  cropPreparing?: boolean;
  removeWhiteMode: LogoRemoveWhiteMode;
  onChangeRemoveWhiteMode: (mode: LogoRemoveWhiteMode) => void;
  // "necesitamos meter estas 3 miniaturas para que se entiendan que hace
  // cada boton" — a live thumbnail of THIS logo under each mode, rendered
  // next to its option, so the difference is visible instead of only
  // described in words. Undefined/null entries (still computing, or no
  // logo yet) just render without a thumbnail.
  removeWhiteModePreviews?: Partial<Record<LogoRemoveWhiteMode, string | null>>;
  isLowRes: boolean;
  sizeLabel: string | null;
  detectedColors: { hex: string; pct: number }[];
  // True while a background-removal mode change is being computed (EDIT-11)
  // — the flood-fill runs on the full-resolution logo and can take a moment.
  processing?: boolean;
  // The order's current ink color (only meaningful when the technique lets
  // the customer choose one) — lets a detected color show as "already
  // selected." Omitted entirely (no tap-to-select) when the technique has
  // no choosable ink at all (e.g. laser engraving).
  selectedInkColor?: string | null;
  onSelectInkColor?: (hex: string) => void;
  // Reference colors the customer has confirmed independent of a single
  // chosen ink — used whenever the technique has no single customer-
  // choosable ink (onSelectInkColor is omitted), where more than one
  // detected color can be flagged at once instead of just one.
  selectedPantoneHexes?: string[];
  onTogglePantone?: (hex: string) => void;
}) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Groups detected colors by their nearest Pantone match and sums their
  // percentages — two different hexes in the same logo (e.g. anti-aliased
  // edge pixels) can easily both round to the same nearest PMS reference,
  // which used to show as two separate, confusingly-small chips instead of
  // one chip with their combined share.
  const pantoneGroups = useMemo(() => {
    const groups = new Map<
      string,
      { code: string; hex: string; pct: number; sourceCount: number; detectedHex: string; detectedPct: number }
    >();
    const unmatched: { hex: string; pct: number }[] = [];
    for (const c of detectedColors) {
      const pantone = nearestPantone(c.hex);
      if (!pantone) {
        unmatched.push(c);
        continue;
      }
      const existing = groups.get(pantone.code);
      if (existing) {
        existing.pct += c.pct;
        existing.sourceCount += 1;
        // Keeps the CMYK readout anchored to the single real logo color
        // that dominates this group, not the Pantone reference swatch —
        // "el CMYK equivalente" means the equivalent of what's actually in
        // the artwork, not of the suggested ink.
        if (c.pct > existing.detectedPct) {
          existing.detectedHex = c.hex;
          existing.detectedPct = c.pct;
        }
      } else {
        groups.set(pantone.code, { code: pantone.code, hex: pantone.hex, pct: c.pct, sourceCount: 1, detectedHex: c.hex, detectedPct: c.pct });
      }
    }
    return { matched: Array.from(groups.values()).sort((a, b) => b.pct - a.pct), unmatched };
  }, [detectedColors]);

  const handleFile = async (file: File, mode: "upload" | "replace") => {
    setError(null);
    // PDF (and a modern Illustrator .ai file, which Illustrator saves as
    // PDF-compatible by default) is rasterized client-side first — nothing
    // downstream of this point needs to know the original wasn't a plain
    // image. A real PostScript .eps isn't PDF-compatible and isn't
    // supported by this path yet.
    const isPdfLike = isPdfLikeFile(file);
    if (!file.type.startsWith("image/") && !isPdfLike) {
      setError("That file isn't a supported type. Upload a PNG, JPG, SVG, PDF, or AI file.");
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setError(`That file is too large (max ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB).`);
      return;
    }
    setUploading(true);
    try {
      if (isPdfLike) {
        const { dataUrl, paintMaskDataUrl } = await renderPdfFirstPageToDataUrl(file);
        if (mode === "upload") onUpload(file, dataUrl, paintMaskDataUrl);
        else onReplace(file, dataUrl, paintMaskDataUrl);
      } else {
        const dataUrl = await fileToDataUrl(file);
        if (mode === "upload") onUpload(file, dataUrl, null);
        else onReplace(file, dataUrl, null);
      }
    } catch {
      setError(
        isPdfLike
          ? "Couldn't open that file as a PDF. A pre-PDF .ai file or a real .eps isn't supported yet — try exporting a PNG or JPG instead."
          : "Couldn't read that file. Try a different one."
      );
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="font-serif text-[22px]" style={{ color: "var(--pc-ink-950)" }}>
          Logo
        </h2>
        <p className="text-sm" style={{ color: "var(--pc-ink-500)" }}>
          Higher-resolution files print more sharply.
        </p>
      </div>

      {!preview && (
        <label
          className="flex-1 min-h-[160px] rounded-2xl border-[1.5px] border-dashed flex flex-col items-center justify-center gap-2.5 cursor-pointer text-[15px] transition-colors"
          style={{ borderColor: "var(--pc-ink-200)", background: "var(--pc-ink-50)", color: "var(--pc-ink-700)" }}
        >
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 15V3" />
            <path d="m7 8 5-5 5 5" />
            <path d="M20 15v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4" />
          </svg>
          {uploading ? "Uploading…" : "Upload a logo"}
          <span className="text-xs" style={{ color: "var(--pc-ink-400)" }}>
            Drag here or click · PNG, JPG, SVG, PDF, AI · max {Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB
          </span>
          <input
            type="file"
            accept="image/*,.pdf,.ai,application/pdf"
            className="hidden"
            disabled={uploading}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleFile(file, "upload");
              e.target.value = "";
            }}
          />
        </label>
      )}

      {error && <p className="text-xs text-red-600">{error}</p>}

      {preview && (
        <>
          <div className="flex items-center gap-3">
            <span className="relative h-16 w-16 rounded-2xl overflow-hidden bg-white shrink-0" style={{ border: "1px solid var(--pc-ink-100)" }}>
              {/* Logo already validated as an image; a plain <img> avoids
                  next/image's remote-loader requirements for a data: URL. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={preview} alt="" className="absolute inset-0 w-full h-full object-contain" />
            </span>
            <div className="flex flex-col gap-1.5 text-xs">
              <label className="font-medium underline underline-offset-2 cursor-pointer" style={{ color: "var(--pc-ink-950)" }}>
                {uploading ? "Uploading…" : "Replace"}
                <input
                  type="file"
                  accept="image/*,.pdf,.ai,application/pdf"
                  className="hidden"
                  disabled={uploading}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handleFile(file, "replace");
                    e.target.value = "";
                  }}
                />
              </label>
              <button
                type="button"
                onClick={onCrop}
                disabled={cropPreparing}
                className="text-left font-medium underline underline-offset-2 disabled:opacity-50"
                style={{ color: "var(--pc-ink-950)" }}
              >
                {cropPreparing ? "Preparing…" : "Crop"}
              </button>
              <button type="button" onClick={onRemove} className="text-left font-medium" style={{ color: "var(--pc-danger)" }}>
                Remove
              </button>
            </div>
          </div>

          {sizeLabel && (
            <p className="text-xs" style={{ color: "var(--pc-ink-500)" }}>
              {sizeLabel}
            </p>
          )}
          {isLowRes && (
            <p className="text-xs" style={{ color: "var(--pc-danger)" }}>
              ⚠️ This logo is low resolution for the size it&apos;s being printed at — it may look blurry or pixelated on the finished product.
            </p>
          )}

          <div className="flex flex-col gap-2">
            <span className="text-[11px] tracking-[0.14em] uppercase" style={{ color: "var(--pc-ink-500)" }}>
              Remove background{processing ? " · Processing…" : ""}
            </span>
            <div className="flex flex-col gap-1.5">
              {REMOVE_WHITE_OPTIONS.map((opt) => (
                <label
                  key={opt.id}
                  className={`flex items-start gap-2.5 rounded-2xl border px-3 py-2.5 ${processing ? "opacity-60 cursor-not-allowed" : "cursor-pointer"}`}
                  style={{
                    borderColor: removeWhiteMode === opt.id ? "var(--color-terracotta)" : "var(--pc-ink-200)",
                    background: removeWhiteMode === opt.id ? "var(--pc-ink-50)" : "transparent",
                  }}
                >
                  <input
                    type="radio"
                    name="remove-white-mode"
                    checked={removeWhiteMode === opt.id}
                    disabled={processing}
                    onChange={() => onChangeRemoveWhiteMode(opt.id)}
                    className="mt-0.5"
                  />
                  {removeWhiteModePreviews?.[opt.id] && (
                    // Checkered backdrop (the standard "this is transparent"
                    // convention) so a mode that keys out most of the logo
                    // doesn't just look like a blank white square.
                    <span
                      className="h-9 w-9 shrink-0 rounded-md overflow-hidden border"
                      style={{
                        borderColor: "var(--pc-ink-200)",
                        backgroundColor: "#fff",
                        backgroundImage:
                          "conic-gradient(#e5e5e5 90deg, transparent 90deg 180deg, #e5e5e5 180deg 270deg, transparent 270deg)",
                        backgroundSize: "8px 8px",
                      }}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element -- a locally-generated data: URL, not something next/image's remote optimizer can handle */}
                      <img src={removeWhiteModePreviews[opt.id]!} alt="" className="h-full w-full object-contain" />
                    </span>
                  )}
                  <span className="flex flex-col">
                    <span className="text-sm font-medium" style={{ color: "var(--pc-ink-950)" }}>
                      {opt.label}
                    </span>
                    <span className="text-xs" style={{ color: "var(--pc-ink-500)" }}>
                      {opt.hint}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </div>

          {detectedColors.length > 0 && (
            <div className="pt-3" style={{ borderTop: "1px solid var(--pc-ink-100)" }}>
              <p className="text-xs mb-1.5" style={{ color: "var(--pc-ink-500)" }}>
                Colors detected in this logo
              </p>
              <div className="flex flex-wrap gap-2">
                {pantoneGroups.matched.map((group) => {
                  // Two modes, depending on whether the technique has a
                  // single customer-choosable ink: onSelectInkColor sets
                  // that one ink color (single-select — the same field the
                  // Technique panel's ink picker uses). Otherwise there's
                  // no single ink to set, but the customer can still flag
                  // any number of detected colors as references for the
                  // order via onTogglePantone (multi-select) — previously
                  // this whole button was disabled in that case, so tapping
                  // a color silently did nothing ("no los selecciona").
                  const isSingleMode = !!onSelectInkColor;
                  // Compared by matched Pantone code, not raw hex, so a
                  // saved selection stays matched to this chip regardless
                  // of which of the group's source hexes originally set it.
                  const isSelected = isSingleMode
                    ? !!selectedInkColor && nearestPantone(selectedInkColor)?.code === group.code
                    : !!selectedPantoneHexes?.some((hex) => nearestPantone(hex)?.code === group.code);
                  // "que muestre el CMYK equivalente y debajo el pantone
                  // sugerido" — CMYK of the color actually detected in the
                  // artwork (detectedHex), with the Pantone match (which is
                  // itself only an approximation — see nearestPantone)
                  // underneath it, in that order.
                  const cmyk = hexToCmyk(group.detectedHex);
                  return (
                    <button
                      key={group.code}
                      type="button"
                      onClick={() => {
                        if (isSingleMode) onSelectInkColor?.(group.hex);
                        else onTogglePantone?.(group.hex);
                      }}
                      aria-pressed={isSelected}
                      className="inline-flex flex-col gap-0.5 text-[11px] rounded-xl px-2 py-1.5 text-left"
                      style={{ border: `1px solid ${isSelected ? "var(--color-terracotta)" : "var(--pc-ink-100)"}`, background: isSelected ? "var(--pc-ink-50)" : "transparent" }}
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-3 w-3 rounded-full shrink-0" style={{ backgroundColor: group.detectedHex, border: "1px solid var(--pc-ink-200)" }} />
                        {cmyk ? `CMYK ${cmyk.c}/${cmyk.m}/${cmyk.y}/${cmyk.k}` : group.detectedHex.toUpperCase()} · {Math.round(group.pct)}%
                        {isSelected && (
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--color-terracotta)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M20 6 9 17l-5-5" />
                          </svg>
                        )}
                      </span>
                      <span style={{ color: "var(--pc-ink-500)" }}>{group.code} (closest Pantone match)</span>
                      <span style={{ color: "var(--pc-ink-500)" }}>
                        {group.sourceCount > 1 ? `${group.sourceCount} shades combined · ` : ""}
                        <span className="text-[10px]">{isSelected ? "used for this order" : "approximate — tap to use"}</span>
                      </span>
                    </button>
                  );
                })}
                {pantoneGroups.unmatched.map((c) => {
                  const cmyk = hexToCmyk(c.hex);
                  return (
                    <span
                      key={c.hex}
                      className="inline-flex flex-col gap-0.5 text-[11px] rounded-xl px-2 py-1.5"
                      style={{ border: "1px solid var(--pc-ink-100)", color: "var(--pc-ink-500)" }}
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-3 w-3 rounded-full shrink-0" style={{ backgroundColor: c.hex, border: "1px solid var(--pc-ink-200)" }} />
                        {cmyk ? `CMYK ${cmyk.c}/${cmyk.m}/${cmyk.y}/${cmyk.k}` : c.hex.toUpperCase()} · {c.pct}%
                      </span>
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          <div className="pt-3" style={{ borderTop: "1px solid var(--pc-ink-100)" }}>
            <p className="text-xs" style={{ color: "var(--pc-ink-400)" }}>
              The options above detect and remove a flat background color (white, black, or any other solid
              color). Removing a photographic background isn&apos;t available yet — the in-browser library
              considered for it (@imgly/background-removal) is AGPL-licensed, which isn&apos;t compatible with
              this app, and no adequately free, production-quality alternative was found.
            </p>
          </div>
        </>
      )}
    </div>
  );
}
