import { describe, it, expect } from "vitest";
import { keyOutWhiteBackground, keyOutWhiteBackgroundConnectedToEdge, keyOutWhiteBackgroundSmart } from "./backgroundKey";

// A PDF/.ai paint mask (pdfToImage.ts), built the same way as buildImage
// below but from "P" (painted/protected) vs "." (untouched page) — RGB all
// set to the same value so it reads the same whether used as a mask or
// eyeballed as a grayscale preview.
function buildMask(rows: string[]): Uint8ClampedArray {
  const height = rows.length;
  const width = rows[0].length;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const v = rows[y][x] === "P" ? 255 : 0;
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
      data[i + 3] = 255;
    }
  }
  return data;
}

// Builds a flat RGBA buffer for a WxH image from a 2D grid of "W" (white)
// or "K" (black), all fully opaque — enough to exercise the flood-fill
// logic without needing a real image/canvas.
function buildImage(rows: string[]): { data: Uint8ClampedArray; width: number; height: number } {
  const height = rows.length;
  const width = rows[0].length;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const isWhite = rows[y][x] === "W";
      data[i] = isWhite ? 255 : 0;
      data[i + 1] = isWhite ? 255 : 0;
      data[i + 2] = isWhite ? 255 : 0;
      data[i + 3] = 255;
    }
  }
  return { data, width, height };
}

describe("keyOutWhiteBackground (All background color)", () => {
  it("keys out every near-white pixel, including an enclosed hole", () => {
    // A ring of black with a white "hole" in the middle (like the counter
    // of a letter O), surrounded by a white background.
    const { data, width, height } = buildImage(["WWWWW", "WKKKW", "WKWKW", "WKKKW", "WWWWW"]);
    keyOutWhiteBackground(data, width, height);
    const centerAlpha = data[(2 * 5 + 2) * 4 + 3];
    expect(centerAlpha).toBe(0);
  });

  it("detects a black background too, not just white", () => {
    // Inverse of the fixture above: a white ring with a black "hole",
    // surrounded by a black background — the background color here is
    // black, which the old hardcoded-white assumption would have missed
    // entirely.
    const { data, width, height } = buildImage(["KKKKK", "KWWWK", "KWKWK", "KWWWK", "KKKKK"]);
    keyOutWhiteBackground(data, width, height);
    const cornerAlpha = data[0 * 4 + 3];
    const centerAlpha = data[(2 * width + 2) * 4 + 3];
    expect(cornerAlpha).toBe(0);
    expect(centerAlpha).toBe(0);
  });
});

describe("keyOutWhiteBackgroundConnectedToEdge (Background only)", () => {
  it("keys out the border-connected white background", () => {
    const { data, width, height } = buildImage(["WWWWW", "WKKKW", "WKWKW", "WKKKW", "WWWWW"]);
    keyOutWhiteBackgroundConnectedToEdge(data, width, height);
    const cornerAlpha = data[0 * 4 + 3];
    expect(cornerAlpha).toBe(0);
  });

  it("leaves an enclosed white hole intact, unlike All white", () => {
    const { data, width, height } = buildImage(["WWWWW", "WKKKW", "WKWKW", "WKKKW", "WWWWW"]);
    keyOutWhiteBackgroundConnectedToEdge(data, width, height);
    const centerAlpha = data[(2 * width + 2) * 4 + 3];
    expect(centerAlpha).toBe(255);
  });

  it("does not touch opaque (non-white) pixels", () => {
    const { data, width, height } = buildImage(["WWWWW", "WKKKW", "WKWKW", "WKKKW", "WWWWW"]);
    keyOutWhiteBackgroundConnectedToEdge(data, width, height);
    const ringAlpha = data[(1 * width + 1) * 4 + 3];
    expect(ringAlpha).toBe(255);
  });

  it("detects a black background too, keying out only the edge-connected region", () => {
    const { data, width, height } = buildImage(["KKKKK", "KWWWK", "KWKWK", "KWWWK", "KKKKK"]);
    keyOutWhiteBackgroundConnectedToEdge(data, width, height);
    const cornerAlpha = data[0 * 4 + 3];
    const centerAlpha = data[(2 * width + 2) * 4 + 3];
    expect(cornerAlpha).toBe(0);
    expect(centerAlpha).toBe(255);
  });

  it("no-ops on an image that already has real transparency", () => {
    const { data, width, height } = buildImage(["WWW", "WKW", "WWW"]);
    data[3] = 0; // give the first pixel real (non-255) alpha
    const changed = keyOutWhiteBackgroundConnectedToEdge(data, width, height);
    expect(changed).toBe(false);
  });
});

describe("keyOutWhiteBackgroundSmart (All background color, size-aware)", () => {
  // 10x10: a white border (the real background, connected to the edge),
  // a black ring, and two enclosed white islands inside it — a small
  // single-pixel "hole" (like a letter's counter) and a big 4x4 square
  // (16% of the image, like a deliberate icon drawn in the background
  // color — the "blanco adentro" from the bug report).
  const FIXTURE = [
    "WWWWWWWWWW",
    "WKKKKKKKKW",
    "WKWWWWKKKW",
    "WKWWWWKKKW",
    "WKWWWWKKKW",
    "WKWWWWKKKW",
    "WKKKKKKKKW",
    "WKKKKKKWKW",
    "WKKKKKKKKW",
    "WWWWWWWWWW",
  ];

  it("keys out the border-connected background", () => {
    const { data, width, height } = buildImage(FIXTURE);
    keyOutWhiteBackgroundSmart(data, width, height);
    expect(data[0 * 4 + 3]).toBe(0);
  });

  it("keys out a small enclosed hole, same as All background color", () => {
    const { data, width, height } = buildImage(FIXTURE);
    keyOutWhiteBackgroundSmart(data, width, height);
    const holeAlpha = data[(7 * width + 7) * 4 + 3];
    expect(holeAlpha).toBe(0);
  });

  it("leaves a big enclosed shape in the background color intact", () => {
    const { data, width, height } = buildImage(FIXTURE);
    keyOutWhiteBackgroundSmart(data, width, height);
    const squareAlpha = data[(3 * width + 3) * 4 + 3];
    expect(squareAlpha).toBe(255);
  });

  it("does not touch opaque (non-background) pixels", () => {
    const { data, width, height } = buildImage(FIXTURE);
    keyOutWhiteBackgroundSmart(data, width, height);
    const ringAlpha = data[(1 * width + 1) * 4 + 3];
    expect(ringAlpha).toBe(255);
  });

  it("no-ops on an image that already has real transparency", () => {
    const { data, width, height } = buildImage(["WWW", "WKW", "WWW"]);
    data[3] = 0;
    const changed = keyOutWhiteBackgroundSmart(data, width, height);
    expect(changed).toBe(false);
  });

  // "el logo tiene un blanco adentro... una parte blanca que cuando quita
  // el logo se la come" — a real-world lockup: an icon (with a big
  // deliberate hole, same shape as FIXTURE above) sitting next to a
  // separate block of ink standing in for a wordmark, with a background
  // gap between them. The hole is still 16/36 = 44% of the icon alone, but
  // only 16/200 = 8% of the FULL canvas — under the original total-canvas-
  // area denominator this read as a small, removable hole purely because
  // the wordmark (which has nothing to do with the icon) padded out the
  // canvas, exactly the bug reported. Scoring the hole against just the
  // ink component that actually encloses it (the icon's own ring, found
  // via labelInkComponents/enclosingInkArea) keeps this readable as "big"
  // regardless of anything else drawn anywhere else in the image.
  const LOCKUP_FIXTURE = [
    "WWWWWWWWWWWWWWWWWWWW",
    "WKKKKKKWWWWWKKWWWWWW",
    "WKWWWWKWWWWWKKWWWWWW",
    "WKWWWWKWWWWWKKWWWWWW",
    "WKWWWWKWWWWWKKWWWWWW",
    "WKWWWWKWWWWWKKWWWWWW",
    "WKKKKKKWWWWWKKWWWWWW",
    "WWWWWWWWWWWWWWWWWWWW",
    "WWWWWWWWWWWWWWWWWWWW",
    "WWWWWWWWWWWWWWWWWWWW",
  ];

  it("leaves an icon's big interior hole intact even when a separate wordmark pads out the canvas", () => {
    const { data, width, height } = buildImage(LOCKUP_FIXTURE);
    keyOutWhiteBackgroundSmart(data, width, height);
    const holeAlpha = data[(3 * width + 3) * 4 + 3];
    expect(holeAlpha).toBe(255);
  });

  it("still keys out the background gap between the icon and the wordmark", () => {
    const { data, width, height } = buildImage(LOCKUP_FIXTURE);
    keyOutWhiteBackgroundSmart(data, width, height);
    const gapAlpha = data[(1 * width + 8) * 4 + 3];
    expect(gapAlpha).toBe(0);
  });

  it("does not touch the wordmark's own ink", () => {
    const { data, width, height } = buildImage(LOCKUP_FIXTURE);
    keyOutWhiteBackgroundSmart(data, width, height);
    const wordmarkAlpha = data[(1 * width + 12) * 4 + 3];
    expect(wordmarkAlpha).toBe(255);
  });

  // "el arrow sigue roto" — reported again in production after the
  // artwork-bounding-box version above had already shipped: that fix only
  // narrowed the denominator from the full canvas to the icon+wordmark's
  // COMBINED bounding box, which a wordmark wide enough still dilutes just
  // as badly (16/36 = 44% against the icon alone, but 16/264 = 6% against
  // a 44-wide combined bbox — still under the 0.18 threshold). Scoring
  // against just the ink component enclosing the hole (the icon's own
  // ring) is invariant to the wordmark's width entirely.
  const WIDE_WORDMARK_FIXTURE = [
    "W".repeat(50),
    `W${"K".repeat(6)}${"W".repeat(8)}${"K".repeat(30)}${"W".repeat(5)}`,
    `WK${"W".repeat(4)}K${"W".repeat(8)}${"K".repeat(30)}${"W".repeat(5)}`,
    `WK${"W".repeat(4)}K${"W".repeat(8)}${"K".repeat(30)}${"W".repeat(5)}`,
    `WK${"W".repeat(4)}K${"W".repeat(8)}${"K".repeat(30)}${"W".repeat(5)}`,
    `WK${"W".repeat(4)}K${"W".repeat(8)}${"K".repeat(30)}${"W".repeat(5)}`,
    `W${"K".repeat(6)}${"W".repeat(8)}${"K".repeat(30)}${"W".repeat(5)}`,
    "W".repeat(50),
    "W".repeat(50),
    "W".repeat(50),
  ];

  it("leaves the icon's hole intact even when the wordmark is far wider than the icon itself", () => {
    const { data, width, height } = buildImage(WIDE_WORDMARK_FIXTURE);
    keyOutWhiteBackgroundSmart(data, width, height);
    const holeAlpha = data[(3 * width + 3) * 4 + 3];
    expect(holeAlpha).toBe(255);
  });

  it("still keys out the gap and leaves the wide wordmark's ink untouched", () => {
    const { data, width, height } = buildImage(WIDE_WORDMARK_FIXTURE);
    keyOutWhiteBackgroundSmart(data, width, height);
    expect(data[(1 * width + 10) * 4 + 3]).toBe(0);
    expect(data[(3 * width + 20) * 4 + 3]).toBe(255);
  });

  // "AHORA QUEDA PEOR QUE ANTES PORQUE NO CALA LA O" — the per-component
  // fix above (scoring a hole only against the ink shape enclosing it) cut
  // the other way: a single letter's own counter is, on its own, a big
  // fraction of that one letter's tiny bounding box (16/36=44% for the icon
  // ring here, 4/16=25% for the small "o"-shaped ring below — both read as
  // "big" in isolation), so letter counters started getting preserved
  // instead of punched through. A lone letter is still a small sliver of
  // the full icon+wordmark lockup even though it isn't small relative to
  // itself — flooring the denominator at a fraction of the whole artwork's
  // combined bounding box tells them apart.
  const ICON_PLUS_LETTER_O_FIXTURE = [
    "W".repeat(30),
    `W${"K".repeat(6)}${"W".repeat(13)}${"K".repeat(4)}${"W".repeat(6)}`,
    `WK${"W".repeat(4)}K${"W".repeat(13)}K${"W".repeat(2)}K${"W".repeat(6)}`,
    `WK${"W".repeat(4)}K${"W".repeat(13)}K${"W".repeat(2)}K${"W".repeat(6)}`,
    `WK${"W".repeat(4)}K${"W".repeat(13)}${"K".repeat(4)}${"W".repeat(6)}`,
    `WK${"W".repeat(4)}K${"W".repeat(23)}`,
    `W${"K".repeat(6)}${"W".repeat(23)}`,
    "W".repeat(30),
  ];

  it("leaves the icon's own big hole intact next to a separate small letter", () => {
    const { data, width, height } = buildImage(ICON_PLUS_LETTER_O_FIXTURE);
    keyOutWhiteBackgroundSmart(data, width, height);
    const holeAlpha = data[(3 * width + 3) * 4 + 3];
    expect(holeAlpha).toBe(255);
  });

  it("still punches through a lone letter's own counter", () => {
    const { data, width, height } = buildImage(ICON_PLUS_LETTER_O_FIXTURE);
    keyOutWhiteBackgroundSmart(data, width, height);
    const counterAlpha = data[(2 * width + 21) * 4 + 3];
    expect(counterAlpha).toBe(0);
  });

  // "1) arrow se sigue viendo mal" — a glossy highlight inside a solid icon
  // (a circle's bright spot fading smoothly toward white) has its brightest
  // pixels land within tolerance of the detected white background, even
  // though nothing there was ever meant to be cut out. Scored purely by
  // size, that bright core reads exactly like a tiny enclosed hole and gets
  // punched straight through to the product color, biting a hole out of
  // solid ink nowhere near any real edge of the icon.
  function buildGradientHighlightIcon(): { data: Uint8ClampedArray; width: number; height: number } {
    const width = 100, height = 100;
    const data = new Uint8ClampedArray(width * height * 4);
    const cx = 50, cy = 50, r = 40;
    const hx = 65, hy = 35, hr = 18; // soft highlight center/radius
    const red = { r: 220, g: 20, b: 30 };
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        if (Math.hypot(x - cx, y - cy) > r) {
          data[i] = 255; data[i + 1] = 255; data[i + 2] = 255; data[i + 3] = 255;
          continue;
        }
        const t = Math.max(0, Math.min(1, 1 - Math.hypot(x - hx, y - hy) / hr));
        data[i] = Math.round(red.r + (255 - red.r) * t);
        data[i + 1] = Math.round(red.g + (255 - red.g) * t);
        data[i + 2] = Math.round(red.b + (255 - red.b) * t);
        data[i + 3] = 255;
      }
    }
    return { data, width, height };
  }

  it("leaves a gradient highlight's bright core intact instead of punching a hole", () => {
    const { data, width, height } = buildGradientHighlightIcon();
    keyOutWhiteBackgroundSmart(data, width, height);
    const cx = 50, cy = 50;
    let interiorHoles = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (Math.hypot(x - cx, y - cy) < 38 && data[(y * width + x) * 4 + 3] === 0) interiorHoles++;
      }
    }
    expect(interiorHoles).toBe(0);
  });

  // Same shape, but with a real anti-aliased letter counter (not a
  // synthetic hard pixel grid) standing in for a realistic font edge, next
  // to the gradient-highlight icon above — the gradient fix must not make
  // ordinary soft-edged letters stop punching through.
  function buildIconPlusAntiAliasedLetterO() {
    const width = 140, height = 40;
    const data = new Uint8ClampedArray(width * height * 4);
    const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
    const setPx = (x: number, y: number, r: number, g: number, b: number) => {
      const i = (y * width + x) * 4;
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
    };
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) setPx(x, y, 255, 255, 255);
    for (let y = 5; y < 35; y++) for (let x = 5; x < 35; x++) setPx(x, y, 0, 0, 0);
    const cx = 100, cy = 20, outerR = 9, innerR = 5;
    const ink = { r: 20, g: 90, b: 110 };
    for (let y = cy - outerR - 2; y <= cy + outerR + 2; y++) {
      for (let x = cx - outerR - 2; x <= cx + outerR + 2; x++) {
        const d = Math.hypot(x - cx, y - cy);
        const t = Math.max(clamp01(innerR + 0.5 - d), clamp01(d - (outerR - 0.5)));
        setPx(
          x,
          y,
          Math.round(ink.r + (255 - ink.r) * t),
          Math.round(ink.g + (255 - ink.g) * t),
          Math.round(ink.b + (255 - ink.b) * t)
        );
      }
    }
    return { data, width, height, cx, cy };
  }

  it("still punches through an anti-aliased letter counter next to a gradient-free icon", () => {
    const { data, width, height, cx, cy } = buildIconPlusAntiAliasedLetterO();
    keyOutWhiteBackgroundSmart(data, width, height);
    expect(data[(cy * width + cx) * 4 + 3]).toBe(0);
  });

  // "esta bien que calo el interior de la O pero esta mal que tambien haya
  // calado el interior de la flecha" — the Arrow icon's own white arrowhead
  // sits inside its circle at a ratio comfortably under HOLE_AREA_RATIO,
  // same as the icon-hole cases above, but it's an angular/pointed shape
  // (a chevron), not a round letter counter. Confirmed directly against the
  // real uploaded artwork: a diagonal-band-shaped hole, small relative to its
  // own dominant enclosing icon, used to get punched through exactly like a
  // letter counter would — this fixture reproduces that shape synthetically.
  function buildIconWithAngularHoleFixture() {
    const width = 20, height = 12;
    const grid: string[][] = Array.from({ length: height }, () => Array(width).fill("W"));
    for (let y = 1; y <= 10; y++) for (let x = 1; x <= 10; x++) grid[y][x] = "K";
    // A 2-wide diagonal band sliding right one column per row (angular, like
    // a chevron) — area 12 inside its own 6-tall x 7-wide bounding box
    // (compactness 12/42 = 0.29, well under HOLE_COMPACTNESS_RATIO), and
    // 12/100 = 0.12 of the icon's own box (well under HOLE_AREA_RATIO) — the
    // same proportions as the real bug.
    for (let r = 0; r < 6; r++) {
      const row = 3 + r;
      grid[row][2 + r] = "W";
      grid[row][3 + r] = "W";
    }
    // A separate, smaller wordmark letter — half the icon's bounding box,
    // so the icon is unambiguously the dominant shape next to it.
    for (let y = 3; y <= 7; y++) for (let x = 14; x <= 18; x++) grid[y][x] = "K";
    return buildImage(grid.map((row) => row.join("")));
  }

  it("preserves an icon's angular interior feature when the icon dominates a smaller wordmark letter", () => {
    const { data, width, height } = buildIconWithAngularHoleFixture();
    keyOutWhiteBackgroundSmart(data, width, height);
    expect(data[(3 * width + 3) * 4 + 3]).toBe(255);
  });

  it("still keys out the gap and leaves both the icon ink and the wordmark letter untouched", () => {
    const { data, width, height } = buildIconWithAngularHoleFixture();
    keyOutWhiteBackgroundSmart(data, width, height);
    expect(data[(1 * width + 12) * 4 + 3]).toBe(0); // gap between icon and letter
    expect(data[(1 * width + 1) * 4 + 3]).toBe(255); // icon's solid ink
    expect(data[(5 * width + 16) * 4 + 3]).toBe(255); // wordmark letter's ink
  });

  // "AHORA QUEDA PEOR... NO CALA LA O" risk, revisited: a dominant letter's
  // own counter could, in principle, also be angular/low-compactness (e.g. a
  // condensed triangular "A"). The dominance check above requires a SECOND
  // component to compare against — a lone monogram has none, so the
  // exception can never engage, and this must still be punched through
  // exactly as before, whatever its compactness.
  function buildLoneMonogramWithAngularCounter() {
    const width = 16, height = 16;
    const grid: string[][] = Array.from({ length: height }, () => Array(width).fill("W"));
    for (let y = 1; y <= 14; y++) for (let x = 1; x <= 14; x++) grid[y][x] = "K";
    // Same diagonal-band hole shape as the icon fixture above (compactness
    // 0.29, well under HOLE_COMPACTNESS_RATIO) but scaled against a much
    // bigger lone component (14x14=196), so 12/196 = 0.06 is still well
    // under HOLE_AREA_RATIO on its own, with no second component at all.
    for (let r = 0; r < 6; r++) {
      const row = 3 + r;
      grid[row][2 + r] = "W";
      grid[row][3 + r] = "W";
    }
    return buildImage(grid.map((row) => row.join("")));
  }

  it("still punches through a lone dominant monogram's own angular counter (no second component to compare against)", () => {
    const { data, width, height } = buildLoneMonogramWithAngularCounter();
    keyOutWhiteBackgroundSmart(data, width, height);
    expect(data[(3 * width + 3) * 4 + 3]).toBe(0);
  });
});

describe("paint mask protection (PDF/.ai uploads, pdfToImage.ts)", () => {
  // "el logo tiene un borde blanco... podes detectarlo [sin] nada forzado" —
  // a deliberately-drawn white shape (here, the whole image is flat white:
  // nothing but color tells "logo backing" apart from "empty page margin")
  // survives Background only / All exactly where the mask marks it as real
  // ink, even though it's pixel-identical to the background everywhere else.
  const ALL_WHITE = ["WWWWW", "WWWWW", "WWWWW", "WWWWW", "WWWWW"];
  const PROTECTED_CENTER_BLOCK = [".....", ".PPP.", ".PPP.", ".PPP.", "....."];

  it("Background only leaves a masked region intact and still removes the unmasked rest", () => {
    const { data, width, height } = buildImage(ALL_WHITE);
    const mask = buildMask(PROTECTED_CENTER_BLOCK);
    keyOutWhiteBackgroundConnectedToEdge(data, width, height, 32, mask);
    const centerAlpha = data[(2 * width + 2) * 4 + 3];
    const cornerAlpha = data[0 * 4 + 3];
    expect(centerAlpha).toBe(255);
    expect(cornerAlpha).toBe(0);
  });

  it("All background color leaves a masked region intact and still removes the unmasked rest", () => {
    const { data, width, height } = buildImage(ALL_WHITE);
    const mask = buildMask(PROTECTED_CENTER_BLOCK);
    keyOutWhiteBackgroundSmart(data, width, height, 32, mask);
    const centerAlpha = data[(2 * width + 2) * 4 + 3];
    const cornerAlpha = data[0 * 4 + 3];
    expect(centerAlpha).toBe(255);
    expect(cornerAlpha).toBe(0);
  });

  it("behaves exactly like no mask at all when every pixel is unprotected", () => {
    const { data, width, height } = buildImage(ALL_WHITE);
    const mask = buildMask(["....." , ".....", ".....", ".....", "....."]);
    keyOutWhiteBackgroundSmart(data, width, height, 32, mask);
    expect(data[(2 * width + 2) * 4 + 3]).toBe(0);
  });
});
