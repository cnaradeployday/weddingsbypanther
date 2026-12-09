import { describe, it, expect } from "vitest";
import { measureLineWidth, textLinesToPathData } from "./textOutline";
import { TEXT_FONTS } from "./textFonts";

// Every font a customer can pick (including the four "classic" Illustrator
// equivalents — Arimo/Roboto/Tinos/Jost) must actually have a bundled .ttf
// file that opentype.js can load and extract real glyph outlines from — a
// typo in FONT_FILES or a corrupt/missing download would otherwise only
// surface as silently-wrong output in the print-ready SVG/PDF export.
describe("textOutline font bundle", () => {
  for (const font of TEXT_FONTS) {
    it(`loads ${font.id} and traces real glyph outlines`, async () => {
      const width = await measureLineWidth(font.id, "Hello", 10);
      expect(width).toBeGreaterThan(0);
      const [path] = await textLinesToPathData(["Hello"], font.id, 10, 0, [0]);
      expect(path.length).toBeGreaterThan(0);
    });
  }
});
