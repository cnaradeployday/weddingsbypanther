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
