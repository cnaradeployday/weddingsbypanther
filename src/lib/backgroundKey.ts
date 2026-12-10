// Removes an uploaded logo's flat background when it has no real alpha
// transparency of its own (a JPG, or a PNG exported "flattened" with an
// opaque canvas) — without this, silhouetting (recolorLogoToSolid) and
// curve-tracing (vectorizeLogo) have no transparency to key off and treat
// the *entire* rectangle as opaque artwork, producing a solid block instead
// of the logo's true shape.
//
// Was hardcoded to assume the background is white — plenty of real uploads
// have a black (or other flat-color) canvas instead, which this silently
// left untouched ("necesito que detecte si el fondo es blanco o negro... no
// solo blanco"). Detects the actual background color instead of assuming
// one: a logo's artwork essentially never fills the frame edge-to-edge, so
// sampling the image's own outer border and taking its most common color is
// a reliable stand-in for "whatever the background actually is," white,
// black, or anything else.
//
// Still only handles a flat, roughly-uniform background — a photographic
// one needs real subject/background segmentation, which is a different,
// much harder problem (see LogoToolPanel's note on why that isn't available
// here).
export function detectBackgroundColor(
  data: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number
): { r: number; g: number; b: number } | null {
  const STEP = 24; // same quantization bucket size as logoColors.ts's palette detection
  const buckets = new Map<string, { r: number; g: number; b: number; count: number }>();
  const sample = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    if (data[i + 3] < 200) return; // already transparent — not part of the flat background
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const key = `${Math.round(r / STEP)}-${Math.round(g / STEP)}-${Math.round(b / STEP)}`;
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.r += r;
      bucket.g += g;
      bucket.b += b;
      bucket.count++;
    } else {
      buckets.set(key, { r, g, b, count: 1 });
    }
  };
  for (let x = 0; x < width; x++) {
    sample(x, 0);
    sample(x, height - 1);
  }
  for (let y = 0; y < height; y++) {
    sample(0, y);
    sample(width - 1, y);
  }
  if (buckets.size === 0) return null;
  const top = [...buckets.values()].sort((a, b) => b.count - a.count)[0];
  return { r: Math.round(top.r / top.count), g: Math.round(top.g / top.count), b: Math.round(top.b / top.count) };
}

function isCloseToColor(data: Uint8ClampedArray | Uint8Array, i: number, color: { r: number; g: number; b: number }, tolerance: number) {
  return (
    Math.abs(data[i] - color.r) <= tolerance &&
    Math.abs(data[i + 1] - color.g) <= tolerance &&
    Math.abs(data[i + 2] - color.b) <= tolerance
  );
}

// A PDF/.ai upload's paint mask (see pdfToImage.ts) records, per pixel, how
// much real ink the source file painted there — anything above this is
// treated as deliberate artwork (even a drawn-white shape, pixel-identical
// to whatever the page's own unpainted background resolves to) and must
// never be keyed out as "background," whatever color it happens to be.
// Low rather than a stricter mid-point: a faint antialiased vector edge
// still means the file's artwork reaches here, and under-protecting it
// would fray that edge exactly where crispness matters most.
const PAINT_MASK_THRESHOLD = 8;

export function isProtectedByMask(maskData: Uint8ClampedArray | Uint8Array | null, i: number): boolean {
  return maskData != null && maskData[i] > PAINT_MASK_THRESHOLD;
}

// Keys every pixel close to the detected background color to transparent,
// wherever it sits — including the counter of a letter like "A" or "R",
// which almost never touches the image's outer edge. An earlier version
// only flood-filled inward from the border to preserve intentional
// background-colored pixels *inside* the artwork, but in practice that left
// every enclosed letterform hole filled solid with the chosen ink color
// instead of cut through, which reads far worse than the rare case of a
// genuinely background-colored interior design element getting keyed out
// too.
//
// No-ops (returns false) if the image already carries real transparency:
// that alpha is trustworthy and must not be second-guessed.
export function keyOutWhiteBackground(
  data: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  tolerance = 32
): boolean {
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 250) return false;
  }
  const bg = detectBackgroundColor(data, width, height);
  if (!bg) return false;

  let removed = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (isCloseToColor(data, i, bg, tolerance)) {
      data[i + 3] = 0;
      removed++;
    }
  }
  return removed > 0;
}

// EDIT-11's "Background only" mode: keys out only the detected-background-
// color region connected to the image's outer edge (a 4-connected flood
// fill from every border pixel), leaving that same color fully enclosed
// *inside* the artwork alone — e.g. the counter of a letter like "A" or "O"
// stays filled instead of being cut through. The unconditional
// keyOutWhiteBackground above is "All [background color]" (also keys
// interior holes) — kept as-is since it's already the existing, working
// default for most logos. No-ops (returns false) on an image that already
// carries real transparency, same guard as above.
export function keyOutWhiteBackgroundConnectedToEdge(
  data: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  tolerance = 32,
  maskData: Uint8ClampedArray | Uint8Array | null = null
): boolean {
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 250) return false;
  }
  const bg = detectBackgroundColor(data, width, height);
  if (!bg) return false;

  const matchesBg = (px: number) => !isProtectedByMask(maskData, px * 4) && isCloseToColor(data, px * 4, bg, tolerance);

  const visited = new Uint8Array(width * height);
  const queue: number[] = [];
  const pushIfBorderMatch = (x: number, y: number) => {
    const px = y * width + x;
    if (!visited[px] && matchesBg(px)) {
      visited[px] = 1;
      queue.push(px);
    }
  };
  for (let x = 0; x < width; x++) {
    pushIfBorderMatch(x, 0);
    pushIfBorderMatch(x, height - 1);
  }
  for (let y = 0; y < height; y++) {
    pushIfBorderMatch(0, y);
    pushIfBorderMatch(width - 1, y);
  }

  let head = 0;
  let removed = 0;
  while (head < queue.length) {
    const px = queue[head++];
    data[px * 4 + 3] = 0;
    removed++;
    const x = px % width;
    const y = (px - x) / width;
    const neighbors: [number, number][] = [
      [x - 1, y],
      [x + 1, y],
      [x, y - 1],
      [x, y + 1],
    ];
    for (const [nx, ny] of neighbors) {
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const npx = ny * width + nx;
      if (!visited[npx] && matchesBg(npx)) {
        visited[npx] = 1;
        queue.push(npx);
      }
    }
  }
  return removed > 0;
}

// Bigger enclosed islands of the background color are left solid instead
// of keyed out — see keyOutWhiteBackgroundSmart below for why. Raised from
// the original 0.12 — "el logo tiene un blanco adentro... una parte
// blanca que cuando quita el logo se la come" was a lockup (icon + a
// separate, much wider wordmark below it), where a deliberately-drawn
// interior shape inside the icon was a healthy chunk of the ICON but a
// small sliver of the icon+wordmark TOGETHER. There is no ratio that
// cleanly separates that from an ordinary round letter's counter (a plain
// "O" or "D" has a comparably large hole-to-ink ratio on its own), so this
// is still just a tuned threshold, not a fix for that in general — biased
// higher because a false "keep" (a rare interior background-colored shape
// staying solid) is a minor cosmetic miss, while a false "remove" visibly
// punches a hole through real artwork.
const HOLE_AREA_RATIO = 0.18;

// A hole's ratio below is scored against the bounding box of the specific
// ink shape that actually encloses it (e.g. just the icon's own circle),
// not the whole artwork's bounding box — "el arrow sigue roto" after the
// artwork-bbox version shipped: the icon sat next to a separate wordmark
// elsewhere in the same canvas, and even measuring against their COMBINED
// tight bounding box still diluted the hole's ratio by however much wider
// the (functionally unrelated) wordmark happened to be. Labels every
// connected ink component once, up front, so each hole can be scored
// against only the component immediately surrounding it — invariant to
// anything else drawn anywhere else in the image.
function labelInkComponents(
  matchesBg: (px: number) => boolean,
  width: number,
  height: number
): { labels: Int32Array; boxArea: number[]; combinedBoxArea: number } {
  const total = width * height;
  const labels = new Int32Array(total).fill(-1);
  const boxArea: number[] = [];
  let gMinX = width;
  let gMaxX = -1;
  let gMinY = height;
  let gMaxY = -1;
  for (let start = 0; start < total; start++) {
    if (labels[start] !== -1 || matchesBg(start)) continue;
    const id = boxArea.length;
    const queue = [start];
    labels[start] = id;
    let head = 0;
    let minX = width;
    let maxX = -1;
    let minY = height;
    let maxY = -1;
    while (head < queue.length) {
      const px = queue[head++];
      const x = px % width;
      const y = (px - x) / width;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x < gMinX) gMinX = x;
      if (x > gMaxX) gMaxX = x;
      if (y < gMinY) gMinY = y;
      if (y > gMaxY) gMaxY = y;
      const neighbors: [number, number][] = [
        [x - 1, y],
        [x + 1, y],
        [x, y - 1],
        [x, y + 1],
      ];
      for (const [nx, ny] of neighbors) {
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const npx = ny * width + nx;
        if (labels[npx] === -1 && !matchesBg(npx)) {
          labels[npx] = id;
          queue.push(npx);
        }
      }
    }
    boxArea.push((maxX - minX + 1) * (maxY - minY + 1));
  }
  const combinedBoxArea = gMaxX >= gMinX ? (gMaxX - gMinX + 1) * (gMaxY - gMinY + 1) : 0;
  return { labels, boxArea, combinedBoxArea };
}

// A single letter's counter (e.g. the "o" in a wordmark) is, by itself,
// topologically identical to a deliberate icon hole: scored against only
// its own tiny bounding box, a round letter's interior opening is *also* a
// big fraction of that box (that's just what an "o" or "D" looks like) —
// "AHORA QUEDA PEOR... NO CALA LA O" after the per-component fix above
// shipped: scoring each hole purely against the shape immediately
// enclosing it now wrongly preserves individual letter counters too, since
// a single glyph is a far smaller component than the icon. Flooring the
// denominator at a fraction of the WHOLE artwork's combined bounding box
// (every component together) fixes this: a lone letter is a small sliver
// of the full lockup's footprint even though it isn't a small sliver of
// itself, while the icon — normally a substantial fraction of the overall
// lockup on its own — keeps using its own (bigger) box. Not a complete
// fix either (an extreme enough wordmark could still push this too high),
// but it covers realistic icon+wordmark proportions without reintroducing
// the letter-counter regression.
const ARTWORK_FLOOR_RATIO = 0.25;

// A soft highlight/shading effect inside a solid icon shape (a glossy
// circle's bright spot, a drop shadow's lit edge) fades smoothly toward
// white — its brightest pixels end up within `tolerance` of the detected
// background color even though nothing was ever meant to be cut out there.
// "sigue mal el logo" after the ratio-based fixes above shipped: the Arrow
// icon's own glossy highlight has exactly this shape, so its peak got
// treated as a tiny enclosed "hole" (small relative to the icon, same as a
// letter's counter) and punched straight through to the product color,
// biting a hole out of solid ink nowhere near any real edge.
//
// A genuine cutout — a letter's counter, a deliberately-drawn interior
// shape — is bordered by fully-saturated ink within a pixel or two: the
// designer filled it with the flat background color right up against a
// flat ink color, and ordinary anti-aliasing only blurs that boundary
// across a pixel or so. A gradient's hole fades back out just as slowly as
// it faded in, so the near-background color keeps going for many more
// pixels past the hole's own edge. Re-testing with a much looser tolerance
// and seeing how far the "close enough to background" region grows tells
// the two apart: a sharp edge barely grows (there's nothing gradual to
// catch), while a gradient's halo balloons outward.
const GRADIENT_PROBE_MULTIPLIER = 3;
const GRADIENT_GROWTH_RATIO = 2.5;

function isGradientHighlight(
  island: number[],
  data: Uint8ClampedArray | Uint8Array,
  bg: { r: number; g: number; b: number },
  tolerance: number,
  width: number,
  height: number
): boolean {
  const looseCutoff = tolerance * GRADIENT_PROBE_MULTIPLIER;
  const matchesBgLoose = (px: number) => {
    const i = px * 4;
    return (
      Math.abs(data[i] - bg.r) <= looseCutoff &&
      Math.abs(data[i + 1] - bg.g) <= looseCutoff &&
      Math.abs(data[i + 2] - bg.b) <= looseCutoff
    );
  };
  const visited = new Uint8Array(width * height);
  const queue: number[] = [...island];
  for (const px of island) visited[px] = 1;
  let head = 0;
  let looseSize = 0;
  while (head < queue.length) {
    const px = queue[head++];
    looseSize++;
    const x = px % width;
    const y = (px - x) / width;
    const neighbors: [number, number][] = [
      [x - 1, y],
      [x + 1, y],
      [x, y - 1],
      [x, y + 1],
    ];
    for (const [nx, ny] of neighbors) {
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const npx = ny * width + nx;
      if (!visited[npx] && matchesBgLoose(npx)) {
        visited[npx] = 1;
        queue.push(npx);
      }
    }
  }
  return looseSize / island.length >= GRADIENT_GROWTH_RATIO;
}

// The ink component bordering the most pixels of this hole's boundary is
// treated as "the shape enclosing it" — for a genuinely enclosed hole
// (never touching the image border) that's normally the only ink it
// borders at all. Falls back to the whole canvas on the degenerate case of
// no ink neighbor at all (shouldn't happen for a real enclosed island).
function findEnclosingInk(island: number[], labels: Int32Array, width: number, height: number): number {
  const counts = new Map<number, number>();
  for (const px of island) {
    const x = px % width;
    const y = (px - x) / width;
    const neighbors: [number, number][] = [
      [x - 1, y],
      [x + 1, y],
      [x, y - 1],
      [x, y + 1],
    ];
    for (const [nx, ny] of neighbors) {
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const id = labels[ny * width + nx];
      if (id === -1) continue;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  let bestId = -1;
  let bestCount = -1;
  for (const [id, count] of counts) {
    if (count > bestCount) {
      bestCount = count;
      bestId = id;
    }
  }
  return bestId;
}

// "1) arrow se sigue viendo mal... borra una parte de la flecha interna del
// logo porque identifica que es blanco... esta bien que calo el interior de
// la O pero esta mal que tambien haya calado el interior de la flecha" — the
// Arrow icon's own white arrowhead sits inside the red circle at a ratio
// (~14% of the circle's own bounding box) that lands squarely in the same
// range real letter counters occupy (a round "o" here measured ~20%, but a
// bold font's tighter counters can run lower) — there is no size threshold
// that cleanly separates them, confirmed by testing the real uploaded
// artwork directly. But the *shape* of the two differs even when their size
// doesn't: a round or oval counter fills most of its own bounding box
// (~0.6–1.0, since an ellipse is close to a rectangle), while an arrow,
// chevron, or similar angular icon glyph is pointed and fills much less of
// its own box (~0.35–0.55) — the same test confirmed this arrow measured
// 0.48 against every real counter in this exact wordmark measuring 0.6+.
//
// A thin triangular letter counter (a condensed "A") can fall in that same
// low range, so this only applies when the hole's own component is also
// clearly the *dominant* shape in a multi-part lockup — at least twice the
// bounding-box area of every other ink component in the image. An ordinary
// wordmark's letters are all similarly sized, so no single glyph stands out
// this way; a lone monogram letter has no second component to compare
// against at all and is excluded outright, so "AHORA QUEDA PEOR... NO CALA
// LA O"-style single-letter logos are unaffected. Only an icon that's
// unambiguously bigger than everything else next to it — exactly an
// icon-next-to-a-wordmark lockup — qualifies.
const DOMINANT_COMPONENT_RATIO = 2;
const HOLE_COMPACTNESS_RATIO = 0.6;

function isAngularIconFeature(island: number[], labels: Int32Array, boxArea: number[], width: number, height: number): boolean {
  const enclosingId = findEnclosingInk(island, labels, width, height);
  if (enclosingId === -1) return false;
  const enclosingArea = boxArea[enclosingId];
  let secondLargestOther = -1;
  for (let id = 0; id < boxArea.length; id++) {
    if (id === enclosingId) continue;
    if (boxArea[id] > secondLargestOther) secondLargestOther = boxArea[id];
  }
  if (secondLargestOther === -1 || enclosingArea < secondLargestOther * DOMINANT_COMPONENT_RATIO) return false;

  let minX = width, maxX = -1, minY = height, maxY = -1;
  for (const px of island) {
    const x = px % width;
    const y = (px - x) / width;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const ownBbox = (maxX - minX + 1) * (maxY - minY + 1);
  return island.length / ownBbox < HOLE_COMPACTNESS_RATIO;
}

function enclosingInkArea(island: number[], labels: Int32Array, boxArea: number[], width: number, height: number): number {
  const bestId = findEnclosingInk(island, labels, width, height);
  return bestId === -1 ? width * height : boxArea[bestId];
}

function floodFillIsland(
  matchesBg: (px: number) => boolean,
  visited: Uint8Array,
  width: number,
  height: number,
  start: number
): number[] {
  const island = [start];
  let head = 0;
  while (head < island.length) {
    const px = island[head++];
    const x = px % width;
    const y = (px - x) / width;
    const neighbors: [number, number][] = [
      [x - 1, y],
      [x + 1, y],
      [x, y - 1],
      [x, y + 1],
    ];
    for (const [nx, ny] of neighbors) {
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const npx = ny * width + nx;
      if (!visited[npx] && matchesBg(npx)) {
        visited[npx] = 1;
        island.push(npx);
      }
    }
  }
  return island;
}

// "fijate que me toma el blanco interno del logo y me lo cala... se que
// este logo es raro por que tiene un blanco adentro que el sistema lo
// interpreta como blanco de fondo" — unconditionally keying out EVERY
// pixel matching the background color (keyOutWhiteBackground above) treats
// a deliberate interior shape drawn in that same flat color (e.g. a white
// arrow icon inside a red circle) exactly like a letter's counter hole,
// cutting a hole clean through artwork that was never meant to be
// transparent. Telling "this enclosed region is a letter's hole" apart
// from "this enclosed region IS the artwork" can't be done with certainty
// without real image understanding, but size is a simple, effective
// proxy: a letter's counter is always a small sliver of the artwork,
// while an interior shape big enough to deliberately draw takes up a much
// larger share of it. Keys out the border-connected background exactly
// like keyOutWhiteBackgroundConnectedToEdge, then also keys out any
// enclosed island smaller than HOLE_AREA_RATIO of the artwork's own
// bounding box (small holes), while leaving bigger enclosed islands solid.
export function keyOutWhiteBackgroundSmart(
  data: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  tolerance = 32,
  maskData: Uint8ClampedArray | Uint8Array | null = null
): boolean {
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 250) return false;
  }
  const bg = detectBackgroundColor(data, width, height);
  if (!bg) return false;

  const matchesBg = (px: number) => !isProtectedByMask(maskData, px * 4) && isCloseToColor(data, px * 4, bg, tolerance);
  const total = width * height;
  const { labels, boxArea, combinedBoxArea } = labelInkComponents(matchesBg, width, height);
  const artworkFloor = combinedBoxArea * ARTWORK_FLOOR_RATIO;
  const visited = new Uint8Array(total);
  let removed = 0;

  const keyOutIsland = (island: number[]) => {
    for (const px of island) {
      data[px * 4 + 3] = 0;
      removed++;
    }
  };

  // Border-connected background: always keyed out, whatever its size.
  for (let x = 0; x < width; x++) {
    for (const y of [0, height - 1]) {
      const px = y * width + x;
      if (!visited[px] && matchesBg(px)) {
        visited[px] = 1;
        keyOutIsland(floodFillIsland(matchesBg, visited, width, height, px));
      }
    }
  }
  for (let y = 0; y < height; y++) {
    for (const x of [0, width - 1]) {
      const px = y * width + x;
      if (!visited[px] && matchesBg(px)) {
        visited[px] = 1;
        keyOutIsland(floodFillIsland(matchesBg, visited, width, height, px));
      }
    }
  }

  // Every remaining matching pixel belongs to some enclosed island — key
  // it out only if that island is small enough to be a hole, and isn't
  // actually just the bright tip of a smooth gradient/highlight.
  for (let i = 0; i < total; i++) {
    if (visited[i] || !matchesBg(i)) continue;
    visited[i] = 1;
    const island = floodFillIsland(matchesBg, visited, width, height, i);
    const holeDenominator = Math.max(enclosingInkArea(island, labels, boxArea, width, height), artworkFloor);
    if (island.length / holeDenominator > HOLE_AREA_RATIO) continue;
    if (isGradientHighlight(island, data, bg, tolerance, width, height)) continue;
    if (isAngularIconFeature(island, labels, boxArea, width, height)) continue;
    keyOutIsland(island);
  }

  return removed > 0;
}
