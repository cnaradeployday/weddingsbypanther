import { describe, it, expect } from "vitest";
import { buildOutlineArtworkSvg, computeOutlineLayout, type OutlineLayoutParams } from "./personalizationOutline";

const baseParams: OutlineLayoutParams = {
  canvasW: 60,
  canvasH: 30,
  positions: {},
  names: "",
  date: "",
  monogram: "",
  inkColor: "#000000",
};

// "y por otro lado fijate que no esta calando las letras adentro cuando
// descargo el svg" — a logo's traced path data (logoVectorize.ts, via
// potrace) winds a letter's outer boundary and its inner counter (the hole
// in an "A", "O", "P"...) the *same* direction, which only renders as a
// hole under fill-rule="evenodd". Left at the SVG default (nonzero), the
// counter fills in solid — this was missing on both the downloadable SVG
// and the vector PDF, even though the exact same path data renders a real
// hole correctly wherever it's actually tested against (logoVectorize's own
// test suite), because nothing else re-renders it as an SVG path at all.
describe("buildOutlineArtworkSvg", () => {
  it("marks a logo layer's path fill-rule=evenodd so letter counters render as real holes", async () => {
    // A simple "donut": an outer 10x10 square and an inner 4x4 square hole,
    // both wound the same direction (clockwise) — exactly how potrace
    // outputs a letter's outer contour and its counter.
    const donut = "M0,0 L10,0 L10,10 L0,10 Z M3,3 L7,3 L7,7 L3,7 Z";
    const svg = await buildOutlineArtworkSvg({
      ...baseParams,
      logoVector: { ds: [], width: 10, height: 10, layers: [{ ds: [donut], color: "#ff0000" }] },
    });
    expect(svg).toContain(`<path d="${donut}" fill="#ff0000" fill-rule="evenodd" />`);
  });

  it("does not force evenodd onto text paths, which would punch false holes where overlapping glyphs meet", async () => {
    const svg = await buildOutlineArtworkSvg({ ...baseParams, names: "Hi" });
    const textPaths = Array.from(svg.matchAll(/<path d="([^"]+)" fill="[^"]*"( fill-rule="evenodd")? \/>/g));
    expect(textPaths.length).toBeGreaterThan(0);
    for (const match of textPaths) {
      expect(match[2]).toBeUndefined();
    }
  }, 15000);

  // "el archivo SVG que se descargo esta distinto a lo que veia (y aprobo)
  // en el previsualizador" — names/date/monogram used to be sized as a flat
  // fraction of canvasH (e.g. canvasH*0.14 for the monogram), left over
  // from before computeOutlineLayout's canvasW/canvasH carried real
  // physical mm. buildArtworkImage (the live preview/approved render) sizes
  // these to a fixed mm target instead, so a zone whose height isn't close
  // to ~45mm got a monogram/names/date size wildly different from what the
  // customer actually approved. The monogram's `scale` must now come out
  // identical regardless of the print zone's height, since the fixed-mm
  // target no longer depends on canvasH at all.
  it("sizes the monogram the same regardless of the print zone's height", async () => {
    const short = await computeOutlineLayout({ ...baseParams, canvasH: 30, monogram: "AB" });
    const tall = await computeOutlineLayout({ ...baseParams, canvasH: 300, monogram: "AB" });
    const shortMonogram = short.find((i) => i.kind === "monogram");
    const tallMonogram = tall.find((i) => i.kind === "monogram");
    expect(shortMonogram?.scale).toBeCloseTo(6 / 24, 10);
    expect(tallMonogram?.scale).toBeCloseTo(6 / 24, 10);
  });
});
