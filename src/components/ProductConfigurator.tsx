"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import dynamic from "next/dynamic";
import type { ZoneTextureInput } from "./Product3DViewer";
import { useRouter, usePathname, useSearchParams } from "next/navigation";
import { formatUSD, applyMarkup } from "@/lib/format";
import { useCart, type AreaPersonalization } from "@/lib/cart";
import { createClient } from "@/lib/supabase/client";
import { techniqueInkColor } from "@/lib/printTechniqueColors";
import { MONOGRAM_OPTIONS, monogramSvgInner } from "@/lib/monograms";
import { FRAME_TEMPLATES, frameSvgInner } from "@/lib/frameTemplates";
import { DEFAULT_TEXT_FONT, textFontStyle } from "@/lib/textFonts";
import { fitTextFontSize, estimateTextWidth, textLineCount } from "@/lib/textFit";
import { consumePersonalizationHandoff } from "@/lib/personalizationHandoff";
import { computeDefaultPositions } from "@/lib/defaultDesignLayout";
import { designStorage, type SavedDesign, type SavedDesignSummary } from "@/lib/designStorage";
import { formatPrintDate } from "@/lib/printDate";
import { parseQuantityInput, isQuantityBelowMinimum } from "@/lib/quantityValidation";
import { dataUrlToBlob } from "@/lib/dataUrl";
import { rotateImageDataUrl90 } from "@/lib/cropImage";
import { recolorLogoToSolid, removeLogoBackgroundByMode } from "@/lib/logoRecolor";
import { detectLogoColors, type DetectedColor } from "@/lib/logoColors";
import { estimatePrintDpi, estimateLogoFootprintMm, MIN_PRINT_DPI } from "@/lib/logoPrintQuality";
import { nearestPantone, resolveColorInput } from "@/lib/pantoneMatch";
import { leadTimeRange } from "@/lib/leadTime";
import { letterSpacingEm, lineHeightMultiplier, curveTextPath } from "@/lib/textStyle";
import { computeSnap, boxSnapTargets } from "@/lib/snapping";
import { alignHorizontal, alignVertical, type HorizontalAlign, type VerticalAlign } from "@/lib/alignment";
import { useQrSvg } from "@/lib/useQrSvg";
import { computeValidationIssues } from "@/lib/purchaseFlowValidation";
import type { BusinessType } from "@/lib/businessType";
import {
  boundingBox,
  availableAlongAxis,
  clampOrientedBoxToQuad,
  maxOrientedBoxScale,
  resolveRotatedContainment,
  type Point,
} from "@/lib/quadGeometry";
import type { RelatedProduct } from "@/lib/queries";
import type { LogoVector } from "@/lib/personalizationOutline";
import { RelatedProductsRail } from "./RelatedProductsRail";
import { QuoteRequestForm } from "./QuoteRequestForm";
import { useDesignReducer } from "./customizer/useDesignReducer";
import {
  DEFAULT_SCALES,
  DEFAULT_ROTATIONS,
  DEFAULT_TEXT_STYLE,
  ELEM_LABELS,
  isElemPresent,
  type Design,
  type ElemKey,
  type ElemPos,
} from "./customizer/types";
import { ToolRail, TOOL_LABELS, type ToolId } from "./customizer/ToolRail";
import { CanvasControls } from "./customizer/CanvasControls";
import { ContextualToolbar } from "./customizer/ContextualToolbar";
import { LayersPanel } from "./customizer/LayersPanel";
import { TextToolPanel } from "./customizer/TextToolPanel";
import { IconElementPanel } from "./customizer/IconElementPanel";
import { LogoToolPanel } from "./customizer/LogoToolPanel";
import { TechniqueToolPanel } from "./customizer/TechniqueToolPanel";
import { LogoCropModal } from "./customizer/LogoCropModal";
import { QrToolPanel } from "./customizer/QrToolPanel";
import { useKeyboardShortcuts } from "./customizer/useKeyboardShortcuts";
import { KeyboardShortcutsHelp } from "./customizer/KeyboardShortcutsHelp";
import type { FlowStep } from "./customizer/StepIndicator";
import { RecoveryModal } from "./customizer/RecoveryModal";
import { SaveDraftModal } from "./customizer/SaveDraftModal";
import { generateThumbnail } from "@/lib/imageThumbnail";
import { PreviewModal, type PreviewPhoto, type PreviewAiRender } from "./customizer/PreviewModal";
import { ConfirmationStep } from "./customizer/ConfirmationStep";
import { ConfirmationPreview } from "./customizer/ConfirmationPreview";

// three.js/WebGL can't run during SSR — loaded only once the shopper
// actually opens the 3D viewer, which also keeps its (fairly heavy) bundle
// out of every shopper's initial Design-step load.
const Product3DViewer = dynamic(() => import("./Product3DViewer").then((m) => m.Product3DViewer), {
  ssr: false,
  loading: () => <div className="flex items-center justify-center h-full text-sm text-muted">Loading 3D viewer…</div>,
});

// Approximates how each print technique looks on the manual (non-AI) live
// preview — a plain color swap for printed techniques, plus a debossed
// highlight/shadow pairing for engrave so it reads as cut into the material
// rather than printed on top of it.
function techniqueTextStyle(techniqueName?: string, colorOverride?: string): React.CSSProperties {
  const color = colorOverride ?? techniqueInkColor(techniqueName);
  const fontWeight = techniqueName === "Laser engrave" || techniqueName === "Foil stamp" ? 500 : techniqueName === "Embroidery" ? 600 : undefined;
  return fontWeight ? { color, fontWeight } : { color };
}

type Technique = {
  id: string;
  technique: string;
  extra_price: number;
  is_default: boolean;
  stripSourceColor?: boolean;
  singleColorInk?: boolean;
  singleColorFillMode?: "silhouette" | "reference";
};
type ProductImage = { id: string; url: string };
type Variant = {
  id: string;
  label: string;
  sku: string | null;
  price_delta: number;
  image_url: string | null;
  sort_order: number;
  // Which mesh/node in the product's (shared) GLB shows this color — the
  // other variant meshes are hidden while this one is active. Falls back
  // to the product-level glbMeshName when not set. Irrelevant once this
  // variant has its own glb_url (below): that file needs no mesh-hiding
  // since it isn't sharing space with any other color's meshes.
  glb_mesh_name: string | null;
  // "finalmente vamos a poner 1 glb por cada color" — an independent GLB
  // for just this color, overriding the product's shared one entirely.
  // Null means this color still comes from the product's shared file.
  glb_url: string | null;
};
type Zone = {
  id: string;
  label: string;
  max_chars_per_line: number | null;
  max_lines: number | null;
  width_mm: number | null;
  height_mm: number | null;
  corners_pct: { x: number; y: number }[];
  image_id: string | null;
  extra_price: number;
  // Where this zone's design gets composited onto the active 3D mesh's own
  // texture, in UV space (0..1) — null when this zone has no 3D region
  // configured, in which case it's skipped in the 3D viewer.
  glbUvBox: { u0: number; v0: number; u1: number; v1: number } | null;
};

const SAMPLE_FEE = 50;

// How much to amplify the raw mouse-drag gesture for the resize/rotate
// handles — see the comment at their pointermove handler. 1 = the old,
// unamplified 1:1 behavior reported as needing more drag than the screen
// has room for. Resize now applies this as a LINEAR gain on the size-ratio
// deviation from 1 (previously an exponent, which overshot wildly for a
// small element and then froze — see the resize pointermove comment);
// rotate still applies it directly to the swept angle.
const RESIZE_SENSITIVITY = 2.2;
// Kept coming back as still not sensitive enough (1.8, then 3.2) — for a
// small element the corner/rotate handle sits close to center, so the raw
// angle swept per pixel dragged is inherently small; push this further
// rather than re-raising it a third time on the next report.
const ROTATE_SENSITIVITY = 6;

// Measures the rendered zone box so text/logo sizing can be derived from the
// product's real print-area dimensions (mm), not a guessed fixed size.
//
// BUG-05: this used to attach the ResizeObserver once, in a mount-only
// effect, to whatever DOM node the ref pointed at that first time. The zone
// box unmounts and remounts every time the shopper views a photo that isn't
// this zone's own reference image (see `showOverlayHere`) — a fresh DOM node
// each time — so that one-time observer was left watching a detached node
// forever after the first switch, freezing the measured size (and
// everything derived from it: font sizes, the cm labels) at whatever it
// happened to be right before that first unmount. A callback ref instead
// re-attaches a fresh observer on every mount, including remounts — which
// also makes it safe for the same canvas to mount/unmount across
// 03-purchase-flow.md's Design/Options/Review steps.
function useElementSize<T extends HTMLElement>() {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const observerRef = useRef<ResizeObserver | null>(null);
  // The Design step mounts a desktop AND a mobile copy of the canvas at
  // once (CSS `hidden`/`md:hidden` toggles which one is visible — both are
  // always in the DOM), and both copies use the SAME ref from a single
  // useElementSize() call in the parent. Whichever copy's ref callback
  // fires last used to win, no matter whether it was the hidden one — a
  // hidden element measures 0x0, so the reported size (and anything
  // computed from it, like the zoom "Fit" percentage) could silently end
  // up stuck at zero depending on mount order. Track whether the currently
  // bound element was actually visible, and never let a hidden new mount
  // steal the binding from a visible one that's already attached.
  const boundWasVisible = useRef(false);

  const ref = useCallback((el: T | null) => {
    if (!el) {
      observerRef.current?.disconnect();
      observerRef.current = null;
      boundWasVisible.current = false;
      return;
    }
    const isVisible = el.offsetWidth > 0 || el.offsetHeight > 0;
    if (observerRef.current && boundWasVisible.current && !isVisible) return;
    observerRef.current?.disconnect();
    boundWasVisible.current = isVisible;
    const observer = new ResizeObserver(([entry]) => {
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(el);
    observerRef.current = observer;
  }, []);

  return [ref, size] as const;
}

// The design-step editor is built as a single-viewport app shell: a side
// panel and the canvas share one editing frame below the store header, each
// column scrolling internally once that frame's height is fixed (every
// column below pairs `min-h-0` with its own `overflow-y-auto`/
// `overflow-hidden`). But StorefrontLayout's own wrapper only sets
// `min-h-screen` — ordinary storefront pages need to grow past one viewport
// and scroll normally — so this frame has never actually had a bounded
// height to flex against: its real rendered height was just "however tall
// the tallest column's content needs," which silently changed every time a
// shopper switched tools (Logo's longer panel vs. Technique's shorter one),
// resizing the product photo along with it even though the zoom percentage
// shown never changed. "el tamaño del producto cambia cuando paso de una
// herramienta a la otra". Measuring this element's own distance from the
// top of the viewport and pinning its height there (instead of leaving it
// to flex-grow against an unbounded ancestor) makes it a real constraint
// the columns below can finally scroll against, independent of which tool
// panel happens to be open.
function useViewportFillHeight<T extends HTMLElement>(minPx: number, deps: React.DependencyList) {
  const elRef = useRef<T | null>(null);
  const [height, setHeight] = useState<number | null>(null);

  useEffect(() => {
    const update = () => {
      const el = elRef.current;
      if (!el) return;
      // getBoundingClientRect().top is relative to the CURRENT scroll
      // position, not the document — and the page briefly scrolls to
      // wherever focus/the "Personalize" transition left it before
      // settling back to the top, so a plain `.top` reading taken in that
      // transient window (verified via a console.log: top -233.5 at
      // scrollY 331, i.e. the same 97.5 the page settles at) froze a
      // height computed against a scroll position that had already
      // scrolled most of this very element past the top of the viewport.
      // Adding scrollY back converts it to a document-relative offset that
      // doesn't care what the scroll position happened to be at the
      // moment this ran.
      const top = el.getBoundingClientRect().top + window.scrollY;
      setHeight(Math.max(minPx, Math.floor(window.innerHeight - top)));
    };
    update();
    window.addEventListener("resize", update);
    // The store header above this frame (planner logo/name, business-type
    // badge) renders async and can still be loading its image when the
    // measurement above runs, settling at a taller height moments later —
    // freezing `top` from that first measurement left the frame taller
    // than the viewport, with its content hugging the top and a dead gap
    // below. Re-measuring whenever the document's own layout shifts (an
    // image loading in, anything above resizing) keeps `top` — and so this
    // frame's height — in sync with wherever things actually settle.
    const bodyObserver = new ResizeObserver(update);
    bodyObserver.observe(document.body);
    return () => {
      window.removeEventListener("resize", update);
      bodyObserver.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return [elRef, height] as const;
}

function makeDefaultDesign(isMerchandise: boolean, zoneForDefaults?: Zone): Design {
  return {
    // Was "Your Company" for merchandise — a placeholder pre-filled into a
    // field the customer might never touch gets exported as if it were
    // their real text (the "Arrow County Supplies" logo's downloaded
    // print-ready SVG/PDF showed "Your Company" baked in on a design nobody
    // had personalized yet). Same reasoning as `date` below: default to
    // empty so nothing unintended ships unless the customer actually types
    // something.
    names: isMerchandise ? "" : "Amelia & Ravi",
    namesStyle: { ...DEFAULT_TEXT_STYLE },
    textFont: isMerchandise ? "montserrat" : DEFAULT_TEXT_FONT,
    // Was "2026-06-14" for wedding products — with the Date tool removed
    // from the editor there's no way to change or clear a pre-filled date,
    // so it defaulted to empty for every product type.
    date: "",
    dateStyle: { ...DEFAULT_TEXT_STYLE },
    monogram: "",
    monogramColor: "#1a1a1a",
    frame: "",
    frameColor: "#1a1a1a",
    logoFile: null,
    logoPreview: null,
    logoOriginalPreview: null,
    logoPaintMask: null,
    logoRemoveWhiteMode: "all",
    inkColor: "#1a1a1a",
    colorTextInput: "",
    selectedPantones: [],
    qrUrl: "",
    qrColor: "#1a1a1a",
    positions: computeDefaultPositions(zoneForDefaults),
    elemScale: DEFAULT_SCALES,
    elemRotationOffset: DEFAULT_ROTATIONS,
    elemOrder: ["logo", "monogram", "frame", "names", "date", "qr"],
    locked: {},
    hidden: {},
  };
}

// Exported so ProductLanding (the pre-builder product/variant screen) can
// type its own `product` prop against exactly what this component expects,
// instead of duplicating or loosely re-typing this shape.
export type ProductConfiguratorProduct = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  categoryName: string;
  supplierName: string;
  factoryPrice: number;
  markupPct: number;
  unitPrice: number;
  minOrder: number;
  popularQty: number | null;
  allowSample: boolean;
  leadTimeMin: number;
  leadTimeMax: number;
  personalizable: boolean;
  // "Necesito que el sistema pueda cargar FOTOS COMERCIALES... aparte las de
  // que usa el visual creator" — the browse/landing-facing commercial photo,
  // independent of whichever photo each print zone uses as its own builder
  // reference image. Defaults to the same photo on both sides until an
  // admin/supplier explicitly picks a different one for either.
  catalogImageUrl: string | null;
  images: ProductImage[];
  techniques: Technique[];
  zones: Zone[];
  variants: Variant[];
  // "boton para ver el render en 3d, rotarlo con el mouse" — null when no
  // GLB was uploaded for this product; the viewer button is hidden then.
  glbUrl: string | null;
  // Default mesh/node to show when the active variant has no glb_mesh_name
  // of its own (or the product has no variants at all).
  glbMeshName: string | null;
  plannerSlug: string;
  plannerId: string;
  businessType: BusinessType;
  aiRenderEnabled: boolean;
};

export function ProductConfigurator({
  product,
  relatedProducts = [],
  initialVariantId,
  initialQuantity,
}: {
  relatedProducts?: RelatedProduct[];
  product: ProductConfiguratorProduct;
  // Set by ProductLanding once the customer picks a color/variant on the
  // product screen, before the builder ever mounts — without this, the
  // builder always defaulted to product.variants[0], silently discarding
  // whatever the customer had just chosen.
  initialVariantId?: string;
  // Same idea, for the quantity the customer already picked on that same
  // product screen (its own quick-quantity buttons) — without this the
  // builder always re-defaulted to popularQty/minOrder, discarding
  // whatever quantity they'd actually chosen before clicking Personalize.
  initialQuantity?: number;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { addItem } = useCart();
  const isMerchandise = product.businessType === "merchandise";
  const primaryZone = product.zones[0];

  // FLOW-01: the current step lives in the URL (?step=design|confirmation)
  // so reloading keeps it and browser back/forward moves between steps —
  // derived straight from the URL rather than duplicated into local state.
  const step = (searchParams.get("step") as FlowStep | null) ?? "design";
  const goToStep = useCallback(
    (next: FlowStep) => {
      const params = new URLSearchParams(searchParams.toString());
      params.set("step", next);
      router.push(`${pathname}?${params.toString()}`, { scroll: true });
    },
    [pathname, router, searchParams]
  );

  // "por default dejalo escroleado arriba de todo, para no tener que subir"
  // — ProductLanding mounts this straight in place of the plain product
  // page (just a React state flip, not a route navigation) once the
  // shopper clicks Personalize, so the browser keeps whatever scroll
  // position the product page happened to be at — typically partway down,
  // past the price/color picker — leaving the editor's own header cut off
  // above the fold instead of visible from the top. goToStep's router.push
  // already resets scroll for step changes *within* the builder (`{ scroll:
  // true }`); this covers the one transition that isn't a navigation at
  // all: landing in the builder for the first time.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);
  // If the customer arrived here by tapping a suggested product on another
  // product's page, pick up the names/date/monogram/logo they'd already
  // entered there instead of starting blank — read once, synchronously, as
  // the initial state itself (not an effect) since sessionStorage is a
  // one-shot read, not a subscription. Cleared as soon as it's read, so it
  // only ever applies right after that click, not on a later unrelated visit.
  const [handoff] = useState(() => consumePersonalizationHandoff());

  const [initialDesign] = useState<Design>(() => {
    const base = makeDefaultDesign(isMerchandise, primaryZone);
    if (!handoff) return base;
    return {
      ...base,
      names: handoff.names || base.names,
      date: handoff.date || base.date,
      monogram: handoff.monogram || base.monogram,
      frame: handoff.frame || base.frame,
      textFont: handoff.textFont || base.textFont,
      logoPreview: handoff.logoDataUrl ?? base.logoPreview,
      positions: handoff.positions ? { ...base.positions, ...handoff.positions } : base.positions,
      elemScale: handoff.elemScale ? { ...base.elemScale, ...handoff.elemScale } : base.elemScale,
      elemRotationOffset: handoff.elemRotationOffset
        ? { ...base.elemRotationOffset, ...handoff.elemRotationOffset }
        : base.elemRotationOffset,
    };
  });

  const { design, setDesign, setDesignCoalescing, replaceDesign, undo, redo, commitGesture, canUndo, canRedo } =
    useDesignReducer(initialDesign);

  // The handoff logo is only a data URL (its File object couldn't survive
  // navigation) — reconstitute it as a real File async so it can still be
  // uploaded on checkout, same as one the customer picked here directly.
  useEffect(() => {
    if (!handoff?.logoDataUrl) return;
    dataUrlToBlob(handoff.logoDataUrl).then((blob) => {
      setDesign((prev) => ({ ...prev, logoFile: new File([blob], "logo.png", { type: blob.type || "image/png" }) }));
    });
    // Mount-only: the handoff itself never changes after the initial read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoff]);

  const [logoSilhouetteUrl, setLogoSilhouetteUrl] = useState<string | null>(null);
  const [logoVector, setLogoVector] = useState<LogoVector | null>(null);
  const [removingBackground, setRemovingBackground] = useState(false);
  const [logoNaturalSize, setLogoNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [detectedColors, setDetectedColors] = useState<DetectedColor[]>([]);
  const [showCropModal, setShowCropModal] = useState(false);
  // "cuando voy a cropear no guarda la rotacion" — the crop modal used to
  // always show (and crop) the logo in its raw as-uploaded orientation,
  // completely ignoring whatever rotation the customer had already applied
  // on the canvas. Cropping based on that unrotated view, while the canvas
  // kept displaying the old rotation on top of the new crop, is what read
  // as "roto": the two didn't match. When the current rotation is a clean
  // 90° multiple (the common "my logo file is sideways" case — see
  // rotateImageDataUrl90's own reasoning for why only that case is
  // supported), it's baked into the image shown in — and cropped from — the
  // modal, and the on-canvas rotation offset resets to 0 on confirm since
  // the new image already reflects it pixel-for-pixel.
  const [cropSourcePreview, setCropSourcePreview] = useState<string | null>(null);
  const [cropBakedRotation, setCropBakedRotation] = useState(false);
  const [cropPreparing, setCropPreparing] = useState(false);
  const openCropModal = useCallback(async () => {
    const source = design.logoPreview;
    if (!source) return;
    const rotationDeg = design.elemRotationOffset.logo;
    const nearestRightAngle = Math.round(rotationDeg / 90) * 90;
    const isCleanRightAngle = nearestRightAngle !== 0 && Math.abs(rotationDeg - nearestRightAngle) < 0.5;
    if (!isCleanRightAngle) {
      setCropSourcePreview(source);
      setCropBakedRotation(false);
      setShowCropModal(true);
      return;
    }
    setCropPreparing(true);
    try {
      const rotated = await rotateImageDataUrl90(source, rotationDeg);
      setCropSourcePreview(rotated);
      setCropBakedRotation(true);
      setShowCropModal(true);
    } finally {
      setCropPreparing(false);
    }
  }, [design.logoPreview, design.elemRotationOffset.logo]);

  // Which tool's panel is open (EDIT-01) and which element is selected on
  // the canvas (EDIT-04) — kept separate from `design` since neither is
  // part of the undoable design itself.
  // Opens straight into a tool panel rather than "Pick a tool to start
  // editing" — an extra click nearly every order needs to skip anyway.
  // Technique first when the product has one: it caps which ink colors
  // Logo/Text/Frame/Monogram/QR can use, so picking it before touching any
  // of those avoids a color choice that technique then invalidates.
  const [activeTool, setActiveTool] = useState<ToolId | null>(
    product.personalizable ? (product.techniques.length > 0 ? "technique" : "logo") : null
  );
  const [activeElem, setActiveElem] = useState<ElemKey | null>(null);
  // Brief, non-blocking feedback shown near an element's size tag while
  // resizing hits the print area's limit (BUG-10) or a rotation had to
  // shrink the element to keep it inside the print area (BUG-03).
  const [elemNotice, setElemNotice] = useState<{ key: ElemKey; message: string } | null>(null);
  // FLOW-06's "Fix in the design" link: which element to badge on the
  // canvas after jumping back from a Review alert. Cleared automatically —
  // it's a transient pointer, not part of the design itself.
  const [badgeElem, setBadgeElem] = useState<ElemKey | null>(null);
  useEffect(() => {
    if (!badgeElem) return;
    const timeout = setTimeout(() => setBadgeElem(null), 6000);
    return () => clearTimeout(timeout);
  }, [badgeElem]);

  // EDIT-03 canvas view state — never part of the undoable design (zoom
  // doesn't change what's printed).
  const [zoomPct, setZoomPct] = useState(100);
  const [canvasScrollRef, canvasScrollSize] = useElementSize<HTMLDivElement>();
  // Direct DOM access for scroll manipulation — useElementSize's own ref is
  // a callback (for its ResizeObserver), not an object with `.current`.
  // Combined with it on the same element below (`setCanvasScrollEl`).
  const canvasScrollElRef = useRef<HTMLDivElement | null>(null);
  const setCanvasScrollEl = useCallback(
    (el: HTMLDivElement | null) => {
      canvasScrollRef(el);
      canvasScrollElRef.current = el;
    },
    [canvasScrollRef]
  );
  // "Fit" was hardcoded to 100% — the photo wrapper is width:zoomPct% with
  // a fixed aspect-[4/5], so at 100% its height is 1.25x the scroll area's
  // width. Whenever the scroll area is wider than it is tall (any normal
  // desktop panel), that height overflows the visible area and the customer
  // has to scroll to see the bottom of the product — "no se ve toda la
  // foto". A real fit shrinks zoom just enough that BOTH dimensions land
  // inside the current container.
  const fitZoomPct = useCallback(() => {
    const w = canvasScrollSize.width;
    const h = canvasScrollSize.height;
    if (!w || !h) return 100;
    const heightConstrained = ((h / 1.25) / w) * 100;
    return Math.max(10, Math.min(100, Math.floor(heightConstrained)));
  }, [canvasScrollSize.width, canvasScrollSize.height]);
  // Also used as the *default* zoom on load (not just the "Fit" button),
  // per BUG report: the whole product photo should be visible from the
  // start, not only after the customer discovers and clicks Fit.
  //
  // "hay un espacio en blanco debajo del producto... te hace scrolear" — this
  // used to latch after the FIRST ResizeObserver tick that reported any
  // non-zero size, treating that single measurement as final. But the
  // container can report a too-small size on an early tick (layout still
  // settling — fonts/images loading, the grid row not yet at its full
  // height) and ResizeObserver fires again once it does settle; latching
  // immediately threw away that correction, freezing zoom at whatever small
  // "fit" the bad early size implied (down to the 10% floor below) even
  // once the container measured correctly a moment later. Now it keeps
  // re-deriving zoom from whatever size comes in until the shopper actually
  // touches zoom themselves (userZoomedRef, set from the controls below) —
  // self-correcting instead of trusting only the first tick.
  const [zoomInitialized, setZoomInitialized] = useState(false);
  const userZoomedRef = useRef(false);
  useEffect(() => {
    if (userZoomedRef.current || !canvasScrollSize.width || !canvasScrollSize.height) return;
    // Reacting to the ResizeObserver-backed measurement becoming available,
    // not to React state — same shape as the other one-time "sync once
    // external measurement is ready" effects in this file.
    //
    // "ahora quedo demasiado grande el producto, achicalo 30%" — now that
    // the canvas correctly fills its full available width/height (the
    // blank-canvas fix), a fitZoomPct() of 100% means the product photo
    // fills essentially the whole stage, reading as too large/zoomed in by
    // default. Starting at a fraction of that (not changing fitZoomPct
    // itself, which "Fit" still uses to actually maximize on request)
    // leaves room around the product by default while keeping it easy to
    // zoom back in.
    //
    // That fraction went 0.7 → 0.84 ("queda mucho espacio abajo del
    // cuaderno... tiene que ser mas grande la ventana un 20%") and even
    // then still left a reliable gap below the product — any fraction under
    // 1 guarantees one, since fitZoomPct() is already the exact zoom where
    // the constrained dimension (normally height, on a wide desktop stage)
    // touches both edges. "PODES HACER QUE EL AREA DEL PRODUCTO LLEVE HASTA
    // LA BASE... para aprovechar ese espacio" asked for that gap gone
    // outright, so this now starts at fitZoomPct() itself with no
    // reduction — the same value "Fit" already computes and applies on
    // request, just applied by default too.
    setZoomPct(Math.max(10, fitZoomPct()));
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!zoomInitialized) setZoomInitialized(true);
  }, [zoomInitialized, canvasScrollSize.width, canvasScrollSize.height, fitZoomPct]);
  // Any explicit zoom interaction (the slider/+/- controls, or an explicit
  // "Fit" click) opts this design session out of the auto-fit-on-resize
  // effect above for good — otherwise a later container resize (e.g. the
  // window itself resizing) would silently override a zoom level the
  // shopper picked on purpose.
  const setZoomManual = useCallback((pct: number) => {
    userZoomedRef.current = true;
    setZoomPct(pct);
  }, []);
  const [guidesOn, setGuidesOn] = useState(true);
  const [gridOn, setGridOn] = useState(false);
  const [snapLines, setSnapLines] = useState<{ x: number | null; y: number | null }>({ x: null, y: null });

  const selectElem = useCallback((key: ElemKey | null) => {
    setActiveElem(key);
    if (key) setActiveTool(key);
  }, []);

  const fixInDesign = useCallback(
    (elemKey: string) => {
      goToStep("design");
      selectElem(elemKey as ElemKey);
      setBadgeElem(elemKey as ElemKey);
    },
    [goToStep, selectElem]
  );

  const bringToFront = useCallback((key: ElemKey) => {
    setDesignCoalescing((prev) =>
      prev.elemOrder[prev.elemOrder.length - 1] === key
        ? prev
        : { ...prev, elemOrder: [...prev.elemOrder.filter((k) => k !== key), key] }
    );
  }, [setDesignCoalescing]);

  const dragState = useRef<{
    key: ElemKey;
    startX: number;
    startY: number;
    originPx: Point;
    halfW: number;
    halfH: number;
    rotationRad: number;
  } | null>(null);
  const elemAdjustState = useRef<{
    key: ElemKey;
    mode: "resize" | "rotate";
    centerX: number;
    centerY: number;
    startDist: number;
    startAngle: number;
    startScale: number;
    startRotation: number;
    maxScale: number;
    quadCornersPx: Point[] | null;
    centerPhotoPx: Point | null;
    naturalHalfW: number;
    naturalHalfH: number;
    autoRotationDeg: number;
  } | null>(null);

  const [techniqueId, setTechniqueId] = useState(
    product.techniques.find((t) => t.is_default)?.id ?? product.techniques[0]?.id ?? ""
  );
  const [variantId, setVariantId] = useState(initialVariantId ?? product.variants[0]?.id ?? "");
  const [quantity, setQuantity] = useState(
    initialQuantity && initialQuantity >= product.minOrder
      ? initialQuantity
      : product.popularQty && product.popularQty >= product.minOrder
        ? product.popularQty
        : product.minOrder
  );
  const [quantityInput, setQuantityInput] = useState(String(quantity));
  const updateQuantity = (next: number) => {
    setQuantity(next);
    setQuantityInput(String(next));
  };
  // BUG-09: typing a value below the minimum (or an invalid one) no longer
  // silently snaps to the minimum on blur — it stays exactly as typed, with
  // an inline message and the cart buttons disabled, until corrected.
  const parsedQuantityInput = parseQuantityInput(quantityInput);
  const quantityBelowMinimum = isQuantityBelowMinimum(quantityInput, product.minOrder);
  const commitQuantityInput = () => {
    if (parsedQuantityInput !== null && parsedQuantityInput >= product.minOrder) {
      updateQuantity(parsedQuantityInput);
    }
  };
  const [justAdded, setJustAdded] = useState(false);
  const [addingToCart, setAddingToCart] = useState(false);
  const [sampleAdded, setSampleAdded] = useState(false);
  const [addingSample, setAddingSample] = useState(false);
  const [latestRender, setLatestRender] = useState<{
    imageDataUrl: string;
    contextImageDataUrl: string | null;
    zoneId: string;
  } | null>(null);
  // Every AI render generated this visit (not just the latest) — feeds the
  // views rail and the Preview modal (FLOW-05: "Generated images appear in
  // the views rail and in the preview modal").
  const [aiRenders, setAiRenders] = useState<
    { imageDataUrl: string; contextImageDataUrl: string | null; zoneId: string }[]
  >([]);
  const [showPreviewModal, setShowPreviewModal] = useState(false);
  // "boton para ver el render en 3d, rotarlo con el mouse, pero con el logo
  // que se agregó en el visual creator" — gated on product.glbUrl; see
  // open3DViewer below for how the per-zone textures get built.
  const [show3DViewer, setShow3DViewer] = useState(false);
  const [zoneTextures3D, setZoneTextures3D] = useState<ZoneTextureInput[]>([]);
  const [loading3D, setLoading3D] = useState(false);
  const [error3D, setError3D] = useState<string | null>(null);
  // "necesito que en el render 3d, tambien me crees un link que se pueda
  // enviar... tambien un codigo qr" — a public, persisted copy of the
  // CURRENT 3D render (GLB + baked zone artwork), so anyone opening the
  // link or scanning the QR sees this exact design with no login and no
  // live app state. null until Share is clicked; cleared on Refresh/Close
  // since a stale share would silently point at a design that no longer
  // matches what's on screen.
  const [share3DUrl, setShare3DUrl] = useState<string | null>(null);
  const [sharing3D, setSharing3D] = useState(false);
  const [error3DShare, setError3DShare] = useState<string | null>(null);

  // Which print area the shopper is currently viewing/personalizing. The
  // primary area is always included in the order; secondary/tertiary ones
  // (selectedExtraZoneIds) are additive add-ons the shopper opts into, each
  // with its own surcharge and its own independent design — switching areas
  // doesn't discard what was configured elsewhere. Not part of the undoable
  // design: switching zones loads a different design (history's "replace"),
  // it isn't itself a design edit.
  const [activeZoneId, setActiveZoneId] = useState(primaryZone?.id ?? "");
  const [selectedExtraZoneIds, setSelectedExtraZoneIds] = useState<Set<string>>(new Set());
  const zoneDesignsRef = useRef<Record<string, Design>>({});
  const zone = product.zones.find((z) => z.id === activeZoneId) ?? primaryZone;
  const zoneImageIndex = zone?.image_id ? product.images.findIndex((i) => i.id === zone.image_id) : -1;
  const [activeImage, setActiveImage] = useState(zoneImageIndex >= 0 ? zoneImageIndex : 0);

  // Switches which print area is active: snapshots the outgoing area's
  // current on-screen design so it isn't lost, then loads the incoming
  // area's own saved design (or a fresh one if this is the first visit to
  // it) and jumps the displayed photo to that area's own reference image.
  const switchActiveZone = useCallback(
    (newZoneId: string) => {
      if (newZoneId === activeZoneId) return;
      zoneDesignsRef.current[activeZoneId] = design;
      const newZone = product.zones.find((z) => z.id === newZoneId);
      const next = zoneDesignsRef.current[newZoneId] ?? makeDefaultDesign(isMerchandise, newZone);
      replaceDesign(next);
      selectElem(null);
      setActiveZoneId(newZoneId);
      const newImageIndex = newZone?.image_id ? product.images.findIndex((img) => img.id === newZone.image_id) : -1;
      setActiveImage(newImageIndex >= 0 ? newImageIndex : 0);
    },
    [activeZoneId, design, isMerchandise, product.images, product.zones, replaceDesign, selectElem]
  );

  const toggleExtraZone = (zoneId: string) => {
    const wasSelected = selectedExtraZoneIds.has(zoneId);
    setSelectedExtraZoneIds((prev) => {
      const next = new Set(prev);
      if (wasSelected) next.delete(zoneId);
      else next.add(zoneId);
      return next;
    });
    if (wasSelected) {
      if (activeZoneId === zoneId && primaryZone) switchActiveZone(primaryZone.id);
    } else {
      switchActiveZone(zoneId);
    }
  };

  // FLOW-02: which saved version this session is editing/autosaving to.
  // Null means "not decided yet" — either the recovery modal is pending a
  // choice, or (when there's nothing to recover) a fresh id is minted
  // immediately, silently. Autosave is gated on this being set (below), so
  // nothing is written until the decision is made.
  const [versionId, setVersionId] = useState<string | null>(() =>
    !product.personalizable || handoff ? crypto.randomUUID() : null
  );
  const [recoveryVersions, setRecoveryVersions] = useState<SavedDesignSummary[]>([]);
  const [showRecoveryModal, setShowRecoveryModal] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"saving" | "saved">("saved");

  const applyVersion = useCallback(
    (saved: SavedDesign) => {
      const resolvedActiveZoneId =
        saved.activeZoneId && product.zones.some((z) => z.id === saved.activeZoneId)
          ? saved.activeZoneId
          : primaryZone?.id ?? "";
      // A draft saved before `logoRemoveWhiteMode` existed has no value for
      // it at all, so it comes back as `undefined` here despite the type
      // claiming it's always "never" | "background" | "all" — that matched
      // neither the LogoToolPanel radios (none showed checked) nor the
      // `=== "never"` check in applyUploadedLogo (so replacing the logo kept
      // stripping white as if the mode were "all"). Backfill it per zone.
      const normalizedZones = Object.fromEntries(
        Object.entries(saved.zones).map(([zoneId, zoneDesign]) => [
          zoneId,
          { ...zoneDesign, logoRemoveWhiteMode: zoneDesign.logoRemoveWhiteMode ?? "all" },
        ])
      );
      zoneDesignsRef.current = normalizedZones as unknown as Record<string, Design>;
      const activeDesign = normalizedZones[resolvedActiveZoneId] as unknown as Design | undefined;
      if (activeDesign) replaceDesign(activeDesign);
      setActiveZoneId(resolvedActiveZoneId);
      setSelectedExtraZoneIds(
        new Set(saved.selectedExtraZoneIds.filter((id) => product.zones.some((z) => z.id === id)))
      );
      if (product.techniques.some((t) => t.id === saved.techniqueId)) setTechniqueId(saved.techniqueId);
      if (product.variants.some((v) => v.id === saved.variantId)) setVariantId(saved.variantId);
      if (Number.isFinite(saved.quantity) && saved.quantity > 0) updateQuantity(saved.quantity);
      const resolvedZone = product.zones.find((z) => z.id === resolvedActiveZoneId);
      const newImageIndex = resolvedZone?.image_id
        ? product.images.findIndex((img) => img.id === resolvedZone.image_id)
        : -1;
      setActiveImage(newImageIndex >= 0 ? newImageIndex : 0);
    },
    [product.zones, product.techniques, product.variants, product.images, primaryZone, replaceDesign]
  );

  const handleContinueVersion = useCallback(
    async (chosenVersionId: string) => {
      const saved = await designStorage.load(product.id, chosenVersionId);
      if (saved) applyVersion(saved);
      setVersionId(chosenVersionId);
      setShowRecoveryModal(false);
    },
    [applyVersion, product.id]
  );
  const handleStartNewVersion = useCallback(() => {
    setVersionId(crypto.randomUUID());
    setShowRecoveryModal(false);
  }, []);
  const handleCloseRecoveryModal = useCallback(() => {
    // "Close button: closes the modal and continues with the most recent
    // version" (FLOW-02) — recoveryVersions[0] since list() returns newest
    // first.
    if (recoveryVersions[0]) handleContinueVersion(recoveryVersions[0].versionId);
    else handleStartNewVersion();
  }, [recoveryVersions, handleContinueVersion, handleStartNewVersion]);
  // "permitir eliminar diseños. Desde aca poder eliminarlos con un tachito
  // y que no los recuerde mas" — the trash icon already existed on this
  // exact modal (RecoveryModal's own `onDelete` prop) but was deliberately
  // left unwired here, only for the separate on-demand "My Drafts" list.
  // Wired up the same way (handleDeleteDraft's own twin) now that it's
  // been asked for on this "Pick up where you left off?" modal directly.
  const handleDeleteRecoveryVersion = useCallback(
    async (deletedVersionId: string) => {
      await designStorage.remove(product.id, deletedVersionId);
      setRecoveryVersions((prev) => prev.filter((v) => v.versionId !== deletedVersionId));
    },
    [product.id]
  );

  // On-demand "My Drafts" — the same saved-versions list FLOW-02's recovery
  // modal shows automatically on load, but reachable any time from the
  // header, and re-fetched fresh on each open (drafts saved since mount
  // must show up too).
  const [showDraftsModal, setShowDraftsModal] = useState(false);
  const [draftsVersions, setDraftsVersions] = useState<SavedDesignSummary[]>([]);
  const openDraftsModal = useCallback(() => {
    designStorage.list(product.id).then(setDraftsVersions);
    setShowDraftsModal(true);
  }, [product.id]);
  const handleContinueFromDrafts = useCallback(
    async (chosenVersionId: string) => {
      const saved = await designStorage.load(product.id, chosenVersionId);
      if (saved) applyVersion(saved);
      setVersionId(chosenVersionId);
      setShowDraftsModal(false);
    },
    [applyVersion, product.id]
  );
  // "se tiene que poder eliminar los draft con un boton, hoy se acumulan" —
  // deletes the underlying saved version and refreshes the list in place so
  // the modal reflects the removal immediately instead of needing a reopen.
  const handleDeleteDraft = useCallback(
    async (deletedVersionId: string) => {
      await designStorage.remove(product.id, deletedVersionId);
      setDraftsVersions((prev) => prev.filter((v) => v.versionId !== deletedVersionId));
    },
    [product.id]
  );
  const handleStartNewFromDrafts = useCallback(() => {
    setVersionId(crypto.randomUUID());
    setShowDraftsModal(false);
  }, []);

  // A small downscaled copy of the active zone's logo, kept in sync with
  // logoPreview and carried into every save (autosave and explicit "Save
  // Draft" alike) — see designStorage.ts's SavedZoneDesign.logoThumbnail.
  // Regenerated only when the logo itself changes, not on every debounced
  // save, since most saves are triggered by an unrelated edit.
  const [logoThumbnail, setLogoThumbnail] = useState<string | null>(null);
  useEffect(() => {
    if (!design.logoPreview) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLogoThumbnail(null);
      return;
    }
    let cancelled = false;
    generateThumbnail(design.logoPreview, 96)
      .then((thumb) => {
        if (!cancelled) setLogoThumbnail(thumb);
      })
      .catch(() => {
        if (!cancelled) setLogoThumbnail(null);
      });
    return () => {
      cancelled = true;
    };
  }, [design.logoPreview]);

  // "Save Draft" — unlike the continuous autosave (which keeps writing to
  // this session's own `versionId`), each explicit save creates its own new,
  // separate, named version — a customer with a blue-logo and a red-logo
  // variant of the same product can keep both, side by side, in My Drafts.
  const [showSaveDraftModal, setShowSaveDraftModal] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const handleSaveDraft = useCallback(
    async (draftName: string) => {
      // "duplica el draft cuando se le coloca Logo name y se aprieta el
      // botón Save draft" — the disabled={saving} on the modal's submit
      // button closes this same race only after React re-renders; an
      // explicit guard here closes it immediately, in case the form's
      // native Enter-to-submit and a near-simultaneous button click both
      // reach this handler before that re-render commits.
      if (savingDraft) return;
      setSavingDraft(true);
      try {
        await designStorage.save({
          productId: product.id,
          versionId: crypto.randomUUID(),
          updatedAt: Date.now(),
          activeZoneId,
          selectedExtraZoneIds: Array.from(selectedExtraZoneIds),
          techniqueId,
          variantId,
          quantity,
          zones: { ...zoneDesignsRef.current, [activeZoneId]: { ...design, logoThumbnail } } as never,
          draftName,
        });
        setShowSaveDraftModal(false);
      } finally {
        setSavingDraft(false);
      }
    },
    [product.id, activeZoneId, selectedExtraZoneIds, techniqueId, variantId, quantity, design, logoThumbnail, savingDraft]
  );

  // BUG-01 + FLOW-02: on mount, list every saved version for this product.
  // None → this is a first visit, mint a fresh version id silently (today's
  // behavior). One or more → show the recovery modal instead of silently
  // picking one, so a shopper with several drafts isn't dropped into
  // whichever happens to be newest without being asked. A handoff from
  // another product's page is a more recent, explicit signal than any old
  // saved draft, so it still takes priority, unchanged.
  useEffect(() => {
    // A handoff or a non-personalizable product needs no recovery check at
    // all — handled as part of the initial state below instead, so this
    // effect only ever does async work (listing IndexedDB), never a
    // synchronous setState.
    if (!product.personalizable || handoff) return;
    let cancelled = false;
    designStorage.list(product.id).then((versions) => {
      if (cancelled) return;
      if (versions.length === 0) {
        setVersionId(crypto.randomUUID());
        return;
      }
      setRecoveryVersions(versions);
      setShowRecoveryModal(true);
    });
    return () => {
      cancelled = true;
    };
    // Deliberately mount-only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // BUG-01: saves the current design shortly after each change, debounced
  // so a burst of edits (typing, dragging) writes once, not per keystroke.
  // Gated on `versionId` being decided — nothing is written while the
  // recovery modal is still pending a choice.
  useEffect(() => {
    if (!product.personalizable || !versionId) return;
    // Reflects the debounced autosave's own in-flight status (FLOW-01's
    // "Saving… / Saved" indicator), not something derivable from render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSaveStatus("saving");
    const timeout = setTimeout(() => {
      designStorage
        .save({
          productId: product.id,
          versionId,
          updatedAt: Date.now(),
          activeZoneId,
          selectedExtraZoneIds: Array.from(selectedExtraZoneIds),
          techniqueId,
          variantId,
          quantity,
          zones: { ...zoneDesignsRef.current, [activeZoneId]: { ...design, logoThumbnail } } as never,
        })
        .then(() => setSaveStatus("saved"));
    }, 600);
    return () => clearTimeout(timeout);
  }, [product.personalizable, product.id, design, activeZoneId, selectedExtraZoneIds, techniqueId, variantId, quantity, versionId, logoThumbnail]);

  const [zoneRef, zoneSize] = useElementSize<HTMLDivElement>();
  const [photoRef, photoSize] = useElementSize<HTMLDivElement>();

  const zoneBox = useMemo(() => (zone ? boundingBox(zone.corners_pct) : null), [zone]);
  const zonePoints = useMemo(() => (zone ? zone.corners_pct.map((c) => `${c.x},${c.y}`).join(" ") : ""), [zone]);

  const autoRotationDeg = useMemo(() => {
    if (!zone || zone.corners_pct.length !== 4 || !zoneBox || !zoneBox.width || !zoneBox.height) return 0;
    if (!zoneSize.width || !zoneSize.height) return 0;
    const pxPerPctX = zoneSize.width / zoneBox.width;
    const pxPerPctY = zoneSize.height / zoneBox.height;
    const [tl, tr] = zone.corners_pct;
    const dx = (tr.x - tl.x) * pxPerPctX;
    const dy = (tr.y - tl.y) * pxPerPctY;
    return (Math.atan2(dy, dx) * 180) / Math.PI;
  }, [zone, zoneBox, zoneSize.width, zoneSize.height]);

  const elemRotationDeg: Record<ElemKey, number> = useMemo(
    () => ({
      logo: autoRotationDeg + design.elemRotationOffset.logo,
      monogram: autoRotationDeg + design.elemRotationOffset.monogram,
      frame: autoRotationDeg + design.elemRotationOffset.frame,
      names: autoRotationDeg + design.elemRotationOffset.names,
      date: autoRotationDeg + design.elemRotationOffset.date,
      qr: autoRotationDeg + design.elemRotationOffset.qr,
    }),
    [autoRotationDeg, design.elemRotationOffset]
  );

  const quadCornersPx = useMemo<Point[] | null>(() => {
    if (!zone || zone.corners_pct.length !== 4 || !photoSize.width || !photoSize.height) return null;
    return zone.corners_pct.map((c) => ({ x: (c.x / 100) * photoSize.width, y: (c.y / 100) * photoSize.height }));
  }, [zone, photoSize.width, photoSize.height]);

  const posToPhotoPx = useCallback(
    (pos: ElemPos): Point | null => {
      if (!zoneBox || !photoSize.width || !photoSize.height) return null;
      const fullPctX = zoneBox.left + (pos.x / 100) * zoneBox.width;
      const fullPctY = zoneBox.top + (pos.y / 100) * zoneBox.height;
      return { x: (fullPctX / 100) * photoSize.width, y: (fullPctY / 100) * photoSize.height };
    },
    [zoneBox, photoSize.width, photoSize.height]
  );

  const photoPxToPos = useCallback(
    (pt: Point): ElemPos | null => {
      if (!zoneBox || !photoSize.width || !photoSize.height) return null;
      const fullPctX = (pt.x / photoSize.width) * 100;
      const fullPctY = (pt.y / photoSize.height) * 100;
      return {
        x: ((fullPctX - zoneBox.left) / zoneBox.width) * 100,
        y: ((fullPctY - zoneBox.top) / zoneBox.height) * 100,
      };
    },
    [zoneBox, photoSize.width, photoSize.height]
  );

  // Mirrors `design` for the drag effect below without being part of its
  // reactive closure — see the note on `setDesignCoalescing`'s stability in
  // useDesignReducer.ts. `computeSnapTargets` needs the *current* design
  // (other elements' positions to snap against), but if it closed over
  // `design` directly it would get a new identity on every dispatch during
  // a drag — many times a second — which, as a dependency of the drag
  // effect below, would force that effect to tear down and re-subscribe
  // its window listeners constantly instead of once per gesture. A plain
  // ref assignment during render keeps it in sync without that churn: it's
  // never read during render, only later inside an event handler.
  const designRef = useRef(design);
  useEffect(() => {
    designRef.current = design;
  }, [design]);

  // EDIT-03 snapping: the print area's own center/edge lines, plus every
  // OTHER visible element's center/edge — computed fresh each drag from
  // current on-screen boxes, in the same photo-local px space as dragging.
  const computeSnapTargets = useCallback(
    (excludeKey: ElemKey) => {
      const targetsX: number[] = [];
      const targetsY: number[] = [];
      if (quadCornersPx && quadCornersPx.length === 4) {
        const xs = quadCornersPx.map((c) => c.x);
        const ys = quadCornersPx.map((c) => c.y);
        targetsX.push(...boxSnapTargets(Math.min(...xs), Math.max(...xs)));
        targetsY.push(...boxSnapTargets(Math.min(...ys), Math.max(...ys)));
      }
      const currentDesign = designRef.current;
      for (const key of currentDesign.elemOrder) {
        if (key === excludeKey || currentDesign.hidden[key] || !isElemPresent(currentDesign, key)) continue;
        const box = elemBoxRefs.current[key];
        const center = posToPhotoPx(currentDesign.positions[key]);
        if (!box || !center) continue;
        const halfW = box.offsetWidth / 2;
        const halfH = box.offsetHeight / 2;
        targetsX.push(...boxSnapTargets(center.x - halfW, center.x + halfW));
        targetsY.push(...boxSnapTargets(center.y - halfH, center.y + halfH));
      }
      return { targetsX, targetsY };
    },
    [posToPhotoPx, quadCornersPx]
  );

  // Lets the customer drag the logo, monogram, frame, names, date, and QR
  // independently within the print area. Listeners stay attached for the
  // component's lifetime and no-op unless a drag is in progress.
  useEffect(() => {
    const handleMove = (e: PointerEvent) => {
      const state = dragState.current;
      if (!state) return;
      const candidate: Point = {
        x: state.originPx.x + (e.clientX - state.startX),
        y: state.originPx.y + (e.clientY - state.startY),
      };
      const clamped =
        quadCornersPx && quadCornersPx.length === 4
          ? clampOrientedBoxToQuad(candidate, quadCornersPx, state.halfW, state.halfH, state.rotationRad)
          : candidate;
      if (!zoneBox || !photoSize.width || !photoSize.height) return;
      // EDIT-03: snap the element's center to nearby center/edge lines
      // before converting to a stored position.
      const { targetsX, targetsY } = computeSnapTargets(state.key);
      const snapped = computeSnap(clamped, targetsX, targetsY, 6);
      setSnapLines({ x: snapped.snappedToX, y: snapped.snappedToY });
      const fullPctX = (snapped.x / photoSize.width) * 100;
      const fullPctY = (snapped.y / photoSize.height) * 100;
      const nextPos: ElemPos = {
        x: ((fullPctX - zoneBox.left) / zoneBox.width) * 100,
        y: ((fullPctY - zoneBox.top) / zoneBox.height) * 100,
      };
      setDesignCoalescing((prev) => ({ ...prev, positions: { ...prev.positions, [state.key]: nextPos } }));
    };
    const handleUp = () => {
      if (dragState.current) commitGesture();
      dragState.current = null;
      setSnapLines({ x: null, y: null });
    };
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
    };
  }, [quadCornersPx, zoneBox, photoSize.width, photoSize.height, computeSnapTargets, setDesignCoalescing, commitGesture]);

  const startDrag = useCallback(
    (key: ElemKey) => (e: React.PointerEvent) => {
      if (design.locked[key]) return;
      e.preventDefault();
      e.stopPropagation();
      selectElem(key);
      bringToFront(key);
      const box = elemBoxRefs.current[key];
      const originPx = posToPhotoPx(design.positions[key]);
      if (!originPx) return;
      const halfW = box ? box.offsetWidth / 2 : 0;
      const halfH = box ? box.offsetHeight / 2 : 0;
      const rotationRad = (elemRotationDeg[key] * Math.PI) / 180;
      dragState.current = { key, startX: e.clientX, startY: e.clientY, originPx, halfW, halfH, rotationRad };
    },
    [design.locked, design.positions, posToPhotoPx, bringToFront, elemRotationDeg, selectElem]
  );

  const elemBoxRefs = useRef<Partial<Record<ElemKey, HTMLDivElement>>>({});
  // renderCanvas() below is called twice — once for the desktop layout, once
  // for the mobile one (CSS hidden/md:hidden toggles which is visible, both
  // stay mounted) — so this fires for BOTH copies of each element box.
  // Without a visible-wins guard, whichever copy mounts/remounts LAST wins
  // the single slot, even if it's the hidden one: a hidden box's
  // getBoundingClientRect() is all zeros, so startElemAdjust/startDrag would
  // compute a resize/rotate center of (0,0) and an empty footprint — exactly
  // the intermittent "a veces no permite agrandar... rotar no funciona
  // correctamente" reports, depending on which copy happened to mount last.
  // Same fix pattern as useElementSize's boundWasVisible above.
  const elemBoxVisible = useRef<Partial<Record<ElemKey, boolean>>>({});
  const setElemBoxRef = useCallback(
    (key: ElemKey) => (el: HTMLDivElement | null) => {
      if (!el) {
        delete elemBoxRefs.current[key];
        delete elemBoxVisible.current[key];
        return;
      }
      const isVisible = el.offsetWidth > 0 || el.offsetHeight > 0;
      if (elemBoxVisible.current[key] && !isVisible) return;
      elemBoxRefs.current[key] = el;
      elemBoxVisible.current[key] = isVisible;
    },
    []
  );

  useEffect(() => {
    const handleMove = (e: PointerEvent) => {
      const state = elemAdjustState.current;
      if (!state) return;
      if (state.mode === "resize") {
        const dist = Math.hypot(e.clientX - state.centerX, e.clientY - state.centerY);
        const rawRatio = state.startDist > 0 ? dist / state.startDist : 1;
        // Was Math.pow(rawRatio, RESIZE_SENSITIVITY) — for a small element
        // (a corner handle only a few dozen screen px from the center),
        // that exponential curve amplifies a completely ordinary drag into
        // an enormous ratio (e.g. dragging 100px out from a 20px start
        // distance is only a 6x raw ratio, but 6^2.2 ≈ 73x) — the resize
        // instantly overshoots past the print area's real size limit and
        // gets clamped (below) almost as soon as the drag starts, so
        // nearly the entire gesture produces no further visible change at
        // all ("el tirador... avanza una distancia mucho menor que el
        // mouse... obliga a realizar varios arrastres"). A linear
        // amplification of the ratio's *deviation* from 1 keeps the same
        // anchor property (no movement = no change) without that runaway
        // growth: a given amount of extra cursor travel always produces a
        // proportional, bounded amount of extra size change, all the way
        // out to the real limit, instead of saturating almost immediately.
        const ratio = 1 + (rawRatio - 1) * RESIZE_SENSITIVITY;
        const uncapped = state.startScale * ratio;
        const next = Math.max(0.3, Math.min(state.maxScale, uncapped));
        setElemNotice(uncapped > state.maxScale ? { key: state.key, message: "Max size for this print area" } : null);
        setDesignCoalescing((prev) => ({ ...prev, elemScale: { ...prev.elemScale, [state.key]: next } }));
      } else {
        const angle = (Math.atan2(e.clientY - state.centerY, e.clientX - state.centerX) * 180) / Math.PI;
        const rawDelta = angle - state.startAngle;
        // Same complaint, same fix: amplify the angle actually dragged
        // rather than requiring a wide arc for a modest rotation.
        const delta = rawDelta * ROTATE_SENSITIVITY;
        // Any orientation, not just a +/-45deg nudge — matches the range
        // the toolbar's typed degree field already allowed (BUG report:
        // "tengo que poder rotarlo 360"). +/-180 already covers every
        // possible final orientation (190deg and -170deg look identical),
        // it just can't be reached by spinning past 180 in one continuous
        // drag — reversing direction gets there from the other side.
        const next = Math.max(-180, Math.min(180, state.startRotation + delta));
        if (state.quadCornersPx && state.centerPhotoPx && state.naturalHalfW > 0 && state.naturalHalfH > 0) {
          const rotationRad = ((state.autoRotationDeg + next) * Math.PI) / 180;
          const resolved = resolveRotatedContainment(
            state.centerPhotoPx,
            state.quadCornersPx,
            state.naturalHalfW,
            state.naturalHalfH,
            rotationRad
          );
          const resolvedPos = photoPxToPos(resolved.center);
          setDesignCoalescing((prev) => ({
            ...prev,
            positions: resolvedPos ? { ...prev.positions, [state.key]: resolvedPos } : prev.positions,
            elemScale: { ...prev.elemScale, [state.key]: state.startScale * resolved.scale },
            elemRotationOffset: { ...prev.elemRotationOffset, [state.key]: next },
          }));
          setElemNotice(resolved.resized ? { key: state.key, message: "Resized to fit the print area" } : null);
        } else {
          setDesignCoalescing((prev) => ({ ...prev, elemRotationOffset: { ...prev.elemRotationOffset, [state.key]: next } }));
        }
      }
    };
    const handleUp = () => {
      if (elemAdjustState.current) commitGesture();
      elemAdjustState.current = null;
      setElemNotice(null);
    };
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
    };
  }, [photoPxToPos, setDesignCoalescing, commitGesture]);

  // BUG report #7 ("el zoom... no se centra en un punto, va yendo a puntos
  // distintos de la imagen cada vez"): setZoomPct only ever changed the
  // wrapper's CSS width — the scroll container's own scrollLeft/scrollTop
  // never moved, so whatever happened to be at the top-left of the
  // viewport before the zoom change stayed at the top-left pixel-for-pixel
  // after it, drifting the visible crop toward a different part of the
  // photo every time. Anchor explicitly instead: recenter on the selected
  // element when one is active, otherwise on the print area's own center,
  // expressed as a 0-1 fraction of the (unzoomed) photo and reapplied
  // against the new scrollWidth/scrollHeight. This only works because the
  // width change above is now instant (no CSS transition) — scrollWidth/
  // scrollHeight read here are already the final, post-zoom values.
  const prevZoomPctRef = useRef(zoomPct);
  useLayoutEffect(() => {
    const container = canvasScrollElRef.current;
    if (!container || !zoomInitialized || prevZoomPctRef.current === zoomPct) {
      prevZoomPctRef.current = zoomPct;
      return;
    }
    prevZoomPctRef.current = zoomPct;
    if (!photoSize.width || !photoSize.height) return;
    const anchorPx = activeElem ? posToPhotoPx(design.positions[activeElem]) : null;
    const fallbackPx = zoneBox
      ? {
          x: ((zoneBox.left + zoneBox.width / 2) / 100) * photoSize.width,
          y: ((zoneBox.top + zoneBox.height / 2) / 100) * photoSize.height,
        }
      : null;
    const anchor = anchorPx ?? fallbackPx;
    const fracX = anchor ? anchor.x / photoSize.width : 0.5;
    const fracY = anchor ? anchor.y / photoSize.height : 0.5;
    container.scrollLeft = fracX * container.scrollWidth - container.clientWidth / 2;
    container.scrollTop = fracY * container.scrollHeight - container.clientHeight / 2;
  }, [zoomPct, zoomInitialized, activeElem, design.positions, posToPhotoPx, zoneBox, photoSize.width, photoSize.height]);

  const mmPerPx = useMemo(() => {
    if (!zone?.width_mm || !zoneSize.width) return null;
    return zone.width_mm / zoneSize.width;
  }, [zone, zoneSize.width]);
  const pxPerMm = mmPerPx ? 1 / mmPerPx : null;

  const textAvailableWidth = useCallback(
    (key: "names" | "date") => {
      const fallback = zoneSize.width * 0.97;
      const origin = posToPhotoPx(design.positions[key]);
      if (!origin || !quadCornersPx) return fallback;
      const theta = (elemRotationDeg[key] * Math.PI) / 180;
      const dir: Point = { x: Math.cos(theta), y: Math.sin(theta) };
      const avail = 2 * availableAlongAxis(origin, dir, quadCornersPx) * 0.98;
      return Number.isFinite(avail) && avail > 0 ? avail : fallback;
    },
    [zoneSize.width, posToPhotoPx, design.positions, quadCornersPx, elemRotationDeg]
  );
  const nameFontPx = fitTextFontSize(
    design.names,
    (pxPerMm ? Math.max(10, Math.min(28, pxPerMm * 5)) : 18) * design.elemScale.names,
    textAvailableWidth("names")
  );
  const monogramFontPx = (pxPerMm ? Math.max(12, Math.min(32, pxPerMm * 6)) : 20) * design.elemScale.monogram;
  const frameFontPx = (pxPerMm ? Math.max(12, Math.min(32, pxPerMm * 6)) : 20) * design.elemScale.frame;
  // On-screen CSS size for the frame/monogram boxes, as a percentage of the
  // print-area zone rather than the raw px values above. The print-area
  // guide rectangle resizes with zoom purely via CSS (`width: ${zoomPct}%`
  // on an ancestor, resolved synchronously by the browser), but
  // frameFontPx/monogramFontPx are derived from `zoneSize`, a ResizeObserver
  // -driven React state that updates on a LATER render than the zoom CSS
  // change. For one or more frames after a zoom change, the frame/monogram
  // box was sized from the *previous* zoom level's measurement while the
  // guide rectangle had already resized — the frame appeared shifted
  // relative to the print area. Expressing the box's size as a % of the
  // same zone container the guide rectangle uses removes that gap: the
  // browser resolves a CSS percentage against the container's real current
  // size, not the possibly-stale `zoneSize` value used to compute it.
  const framePct = zoneSize.width > 0 ? ((frameFontPx * 5) / zoneSize.width) * 100 : 25;
  const monogramPct = zoneSize.width > 0 ? (monogramFontPx / zoneSize.width) * 100 : 12;
  const formattedDate = useMemo(() => formatPrintDate(design.date), [design.date]);
  const dateFontPx = fitTextFontSize(
    "0000000000",
    (pxPerMm ? Math.max(8, Math.min(14, pxPerMm * 2.4)) : 11) * design.elemScale.date,
    textAvailableWidth("date")
  );
  const qrSizePx = (pxPerMm ? Math.max(20, Math.min(80, pxPerMm * 15)) : 40) * design.elemScale.qr;

  const logoWidthPct = useMemo(() => {
    const fallbackPct = 45 * design.elemScale.logo;
    if (!zone?.width_mm || !zone?.height_mm || !zoneSize.width || !zoneSize.height) return fallbackPct;
    const pxPerMmX = zoneSize.width / zone.width_mm;
    const pxPerMmY = zoneSize.height / zone.height_mm;
    const scale = Math.min(pxPerMmX, pxPerMmY);
    const smallerMm = Math.min(zone.width_mm, zone.height_mm);
    const logoBoxPx = scale * smallerMm * 0.45 * design.elemScale.logo;
    return (logoBoxPx / zoneSize.width) * 100;
  }, [zone, zoneSize.width, zoneSize.height, design.elemScale.logo]);

  const logoWidthMm = useMemo(
    () => estimateLogoFootprintMm(zone, design.elemScale.logo),
    [zone, design.elemScale.logo]
  );

  const logoPrintDpi = useMemo(() => {
    if (!logoNaturalSize || !logoWidthMm) return null;
    return estimatePrintDpi(logoNaturalSize.width, logoWidthMm);
  }, [logoNaturalSize, logoWidthMm]);
  const logoIsLowRes = logoPrintDpi !== null && logoPrintDpi < MIN_PRINT_DPI;

  // The half-width/half-height footprint used for print-area containment
  // math. For every element except the logo, the measured box IS the
  // visible content (plus BUG-04's frame padding for names). The logo's
  // wrapper is a fixed aspectRatio:1 square (see logoWidthPct/the photo
  // JSX below) so its `Image` (object-contain) can letterbox any aspect
  // ratio inside it — but that means box.offsetWidth/offsetHeight measure
  // the SQUARE, not the actual visible logo. Using the square's own
  // footprint as the containment box overstates how much room the logo
  // needs in whichever axis it's letterboxed on, capping growth well short
  // of the print area's real edge ("no me deja agrandar el logo hasta el
  // limite del area de impresion"). Recovering the true visible footprint
  // from the logo's natural aspect ratio fixes that.
  const elemFootprint = useCallback(
    (key: ElemKey, box: HTMLElement): { halfW: number; halfH: number } => {
      if (key === "logo" && logoNaturalSize && logoNaturalSize.width > 0 && logoNaturalSize.height > 0) {
        const squareSize = box.offsetWidth;
        const aspect = logoNaturalSize.width / logoNaturalSize.height;
        const visibleW = aspect >= 1 ? squareSize : squareSize * aspect;
        const visibleH = aspect >= 1 ? squareSize / aspect : squareSize;
        return { halfW: visibleW / 2, halfH: visibleH / 2 };
      }
      const framePadX = key === "names" && design.frame ? nameFontPx * 1.4 : 0;
      const framePadY = key === "names" && design.frame ? nameFontPx * 0.9 : 0;
      return { halfW: (box.offsetWidth + framePadX) / 2, halfH: (box.offsetHeight + framePadY) / 2 };
    },
    [design.frame, nameFontPx, logoNaturalSize]
  );

  // stepElemScale (below) predicts the footprint a proposed scale would
  // produce by linearly projecting the CURRENT live box measurement
  // (elemFootprint) by proposedScale/currentScale. That's correct for
  // logo/frame/monogram/qr, whose on-screen size is a plain linear function
  // of elemScale — but "names"/"date" go through fitTextFontSize first,
  // which is NOT linear: once the text's estimated width already exceeds
  // its print-area allowance, fitTextFontSize returns a width-derived font
  // size that ignores the requested size entirely (src/lib/textFit.ts).
  // Projecting linearly from an already-capped live box overstates how
  // much bigger the proposed scale would actually render, so
  // maxOrientedBoxScale below sees a bogus containment violation and caps
  // (sometimes even SHRINKS) elemScale even though the real rendered text
  // was never going to grow that much — reported as the size stepper
  // feeling "stuck" and the cm label not matching what's rendered. Compute
  // the real font size fitTextFontSize would produce for the proposed
  // scale instead of projecting the live box.
  const proposedTextFootprint = useCallback(
    (key: "names" | "date", scale: number): { halfW: number; halfH: number } => {
      if (key === "date") {
        const desiredPx = (pxPerMm ? Math.max(8, Math.min(14, pxPerMm * 2.4)) : 11) * scale;
        const fontPx = fitTextFontSize("0000000000", desiredPx, textAvailableWidth("date"));
        return { halfW: estimateTextWidth(formattedDate, fontPx) / 2, halfH: (fontPx * 1.2) / 2 };
      }
      const desiredPx = (pxPerMm ? Math.max(10, Math.min(28, pxPerMm * 5)) : 18) * scale;
      const fontPx = fitTextFontSize(design.names, desiredPx, textAvailableWidth("names"));
      const width = estimateTextWidth(design.names, fontPx);
      const height = fontPx * lineHeightMultiplier(design.namesStyle.lineSpacing) * textLineCount(design.names);
      const framePadX = design.frame ? fontPx * 1.4 : 0;
      const framePadY = design.frame ? fontPx * 0.9 : 0;
      return { halfW: (width + framePadX) / 2, halfH: (height + framePadY) / 2 };
    },
    [pxPerMm, textAvailableWidth, formattedDate, design.names, design.namesStyle.lineSpacing, design.frame]
  );

  const startElemAdjust = useCallback(
    (key: ElemKey, mode: "resize" | "rotate") => (e: React.PointerEvent) => {
      if (design.locked[key]) return;
      e.preventDefault();
      e.stopPropagation();
      const box = elemBoxRefs.current[key];
      if (!box) return;
      const rect = box.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      const currentScale = design.elemScale[key] || 1;
      const { halfW: naturalHalfW, halfH: naturalHalfH } = elemFootprint(key, box);
      const centerPhotoPx = posToPhotoPx(design.positions[key]);
      const rotationRad = (elemRotationDeg[key] * Math.PI) / 180;
      const growthRatio =
        quadCornersPx && centerPhotoPx && naturalHalfW > 0 && naturalHalfH > 0
          ? maxOrientedBoxScale(centerPhotoPx, quadCornersPx, naturalHalfW, naturalHalfH, rotationRad)
          : null;
      const maxScale =
        growthRatio != null && Number.isFinite(growthRatio) ? Math.max(0.3, currentScale * growthRatio * 0.98) : 4;
      elemAdjustState.current = {
        key,
        mode,
        centerX,
        centerY,
        startDist: Math.hypot(e.clientX - centerX, e.clientY - centerY),
        startAngle: (Math.atan2(e.clientY - centerY, e.clientX - centerX) * 180) / Math.PI,
        startScale: currentScale,
        startRotation: design.elemRotationOffset[key],
        maxScale,
        quadCornersPx,
        centerPhotoPx,
        naturalHalfW,
        naturalHalfH,
        autoRotationDeg,
      };
    },
    [design.locked, design.elemScale, design.positions, design.elemRotationOffset, elemRotationDeg, posToPhotoPx, quadCornersPx, autoRotationDeg, elemFootprint]
  );

  // EDIT-07/BUG-03 for the size steppers (+/-): unlike the drag-resize
  // handle (startElemAdjust above), the steppers had no containment check
  // at all — repeatedly clicking "+" could grow an element past the print
  // area with nothing capping it. Mirrors startElemAdjust's own maxScale
  // computation (live box measurement, plus BUG-04's frame padding),
  // predicting the footprint the proposed scale would produce from the
  // currently-measured one.
  const stepElemScale = useCallback(
    (key: ElemKey, dir: 1 | -1) => {
      const currentScale = design.elemScale[key] || 1;
      const proposedScale = Math.max(0.3, Math.min(4, currentScale + dir * 0.05));
      const box = elemBoxRefs.current[key];
      const centerPhotoPx = posToPhotoPx(design.positions[key]);
      const isTextKey = key === "names" || key === "date";
      if (quadCornersPx && centerPhotoPx && (box || isTextKey) && currentScale > 0) {
        const rotationRad = (elemRotationDeg[key] * Math.PI) / 180;
        const { halfW, halfH } = isTextKey
          ? proposedTextFootprint(key, proposedScale)
          : (() => {
              const ratio = proposedScale / currentScale;
              const footprint = elemFootprint(key, box!);
              return { halfW: footprint.halfW * ratio, halfH: footprint.halfH * ratio };
            })();
        const fitScale = maxOrientedBoxScale(centerPhotoPx, quadCornersPx, halfW, halfH, rotationRad);
        // For text keys, `fitScale` already describes room around the ACTUAL
        // proposed footprint (not a linear projection), so growing further
        // only needs capping once that real footprint would itself overflow
        // (fitScale < 1) — never shrinks below the scale the user already had.
        if (Number.isFinite(fitScale) && fitScale < 1) {
          const cappedScale = isTextKey
            ? Math.max(0.3, Math.min(proposedScale, currentScale))
            : Math.max(0.3, proposedScale * fitScale * 0.98);
          setDesign((prev) => ({ ...prev, elemScale: { ...prev.elemScale, [key]: cappedScale } }));
          setElemNotice({ key, message: "Max size for this print area" });
          setTimeout(() => setElemNotice((prev) => (prev?.key === key ? null : prev)), 2000);
          return;
        }
      }
      setDesign((prev) => ({ ...prev, elemScale: { ...prev.elemScale, [key]: proposedScale } }));
    },
    [
      design.elemScale,
      design.positions,
      quadCornersPx,
      posToPhotoPx,
      elemRotationDeg,
      setDesign,
      elemFootprint,
      proposedTextFootprint,
    ]
  );

  // Picking a frame or monogram template (IconElementPanel's onSelect) sets
  // `design.frame`/`design.monogram` with no containment check at all —
  // unlike every other way an element's size/position can change (corner
  // drag, the size stepper, rotation), which all already clamp to the print
  // area. A frame/monogram's default on-screen size is a fixed fraction of
  // the zone, independent of how physically small that zone actually is, so
  // on a narrow print area the decorative frame could be bigger than the
  // print area from the moment it's picked, with nothing ever having
  // resolved it back inside — reported as "los elementos (ej. frames) no
  // deben sobrepasar el área de impresión." Runs after the element's box
  // has actually mounted (an effect, not inline in onSelect), since its
  // real rendered size is what containment needs to measure.
  useEffect(() => {
    (["frame", "monogram"] as const).forEach((key) => {
      if (!design[key]) return;
      const box = elemBoxRefs.current[key];
      const centerPhotoPx = posToPhotoPx(design.positions[key]);
      if (!box || !quadCornersPx || !centerPhotoPx) return;
      const { halfW, halfH } = elemFootprint(key, box);
      if (halfW <= 0 || halfH <= 0) return;
      const rotationRad = (elemRotationDeg[key] * Math.PI) / 180;
      const resolved = resolveRotatedContainment(centerPhotoPx, quadCornersPx, halfW, halfH, rotationRad);
      if (!resolved.resized) return;
      const resolvedPos = photoPxToPos(resolved.center);
      setDesign((prev) => ({
        ...prev,
        positions: resolvedPos ? { ...prev.positions, [key]: resolvedPos } : prev.positions,
        elemScale: { ...prev.elemScale, [key]: (prev.elemScale[key] || 1) * resolved.scale },
      }));
    });
    // Deliberately scoped to selection changes only — every other path that
    // changes an element's size/position already clamps itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [design.frame, design.monogram]);

  const technique = product.techniques.find((t) => t.id === techniqueId);
  const variant = product.variants.find((v) => v.id === variantId);

  const singleColorFillMode = technique?.singleColorInk ? technique.singleColorFillMode ?? "silhouette" : null;
  // Laser engraving burns/etches the material itself — there's no ink, so
  // the mark's color is fixed by the material, not something the customer
  // can choose (unlike screen print, foil stamp, etc., which use an actual
  // pigment/foil that could be special-ordered in another color). Report
  // "if you pick laser, it shouldn't offer a suggested pantone or hex."
  const canChooseInkColor = !!technique?.singleColorInk && technique.technique !== "Laser engrave";
  const effectiveInkColor =
    technique?.singleColorInk && !canChooseInkColor ? techniqueInkColor(technique.technique) : design.inkColor;
  const pantoneMatch = useMemo(
    () => (canChooseInkColor ? nearestPantone(design.inkColor) : null),
    [canChooseInkColor, design.inkColor]
  );
  // Under a single-color-ink technique, one ink prints/etches everything —
  // every element shares the same color, offered as the sole allowed color
  // rather than letting each element diverge.
  const singleAllowedColor = technique?.singleColorInk ? [effectiveInkColor] : undefined;
  const effectiveNamesColor = technique?.singleColorInk ? effectiveInkColor : design.namesStyle.color;
  const effectiveDateColor = technique?.singleColorInk ? effectiveInkColor : design.dateStyle.color;
  const effectiveMonogramColor = technique?.singleColorInk ? effectiveInkColor : design.monogramColor;
  const effectiveFrameColor = technique?.singleColorInk ? effectiveInkColor : design.frameColor;
  const effectiveQrColor = technique?.singleColorInk ? effectiveInkColor : design.qrColor;
  // Same effective-color logic as the four consts above, but for an
  // arbitrary zone's Design rather than only the currently-active one —
  // used to build the server snapshot request for every zone/photo (the
  // Confirmación preview and the cart snapshot), which previously sent no
  // color at all and let the server fall back to a technique-derived
  // near-black for everything, ignoring the customer's actual choices.
  const effectiveColorsFor = useCallback(
    (zoneDesign: Design) => {
      const ink =
        technique?.singleColorInk && !canChooseInkColor ? techniqueInkColor(technique.technique) : zoneDesign.inkColor;
      return {
        inkColor: ink,
        namesColor: technique?.singleColorInk ? ink : zoneDesign.namesStyle.color,
        dateColor: technique?.singleColorInk ? ink : zoneDesign.dateStyle.color,
        monogramColor: technique?.singleColorInk ? ink : zoneDesign.monogramColor,
        frameColor: technique?.singleColorInk ? ink : zoneDesign.frameColor,
      };
    },
    [technique, canChooseInkColor]
  );
  const applyColorTextInput = useCallback(() => {
    const resolved = resolveColorInput(design.colorTextInput);
    if (resolved) setDesign((prev) => ({ ...prev, inkColor: resolved.hex }));
  }, [design.colorTextInput, setDesign]);

  // Shared between the Design step's Technique tool panel and (previously)
  // the Options step — only single-color-ink techniques that actually use
  // a choosable ink (not laser engraving, see canChooseInkColor above)
  // offer a color choice at all; every other technique's ink/finish/mark
  // color is fixed.
  const inkColorSlot = canChooseInkColor ? (
    <div>
      <label htmlFor="ink-color-input" className="text-xs uppercase tracking-wide text-muted block mb-2">
        Ink color
      </label>
      <div className="flex items-center gap-2">
        <label className="h-11 w-11 shrink-0 rounded-lg border border-line p-1 flex" aria-label="Ink color swatch">
          <input
            type="color"
            value={design.inkColor}
            onChange={(e) => setDesign((prev) => ({ ...prev, inkColor: e.target.value }))}
            className="w-full h-full border-none p-0 bg-transparent cursor-pointer"
          />
        </label>
        <div className="flex-1 h-11 rounded-lg border border-line flex items-center px-3 gap-1.5">
          <input
            id="ink-color-input"
            type="text"
            value={design.colorTextInput}
            placeholder="#1A1A1A or PMS 355 C"
            onChange={(e) => setDesign((prev) => ({ ...prev, colorTextInput: e.target.value }))}
            onBlur={applyColorTextInput}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                applyColorTextInput();
              }
            }}
            className="w-full bg-transparent text-sm"
            aria-label="Hex or Pantone code"
          />
        </div>
      </div>
      {pantoneMatch && <p className="text-xs text-muted mt-2">Closest PANTONE match (approximate): {pantoneMatch.code}</p>}
      <p className="text-xs text-muted mt-1">This single ink color is used for every element in this design.</p>
    </div>
  ) : null;

  useEffect(() => {
    if (!design.logoPreview || singleColorFillMode !== "silhouette") {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLogoSilhouetteUrl(null);
      return;
    }
    let cancelled = false;
    recolorLogoToSolid(design.logoPreview, effectiveInkColor)
      .then((url) => {
        if (!cancelled) setLogoSilhouetteUrl(url);
      })
      .catch(() => {
        if (!cancelled) setLogoSilhouetteUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [design.logoPreview, effectiveInkColor, singleColorFillMode]);

  const effectiveLogoDataUrl =
    singleColorFillMode === "silhouette" && logoSilhouetteUrl ? logoSilhouetteUrl : design.logoPreview;

  useEffect(() => {
    if (!design.logoPreview) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLogoVector(null);
      return;
    }
    let cancelled = false;
    fetch("/api/vectorize-logo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ logoDataUrl: design.logoPreview }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (!cancelled) setLogoVector(json && json.ds ? json : null);
      })
      .catch(() => {
        if (!cancelled) setLogoVector(null);
      });
    return () => {
      cancelled = true;
    };
  }, [design.logoPreview]);

  useEffect(() => {
    if (!design.logoPreview) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLogoNaturalSize(null);
      setDetectedColors([]);
      return;
    }
    let cancelled = false;
    const img = new window.Image();
    img.onload = () => {
      if (!cancelled) setLogoNaturalSize({ width: img.naturalWidth, height: img.naturalHeight });
    };
    img.src = design.logoPreview;
    removeLogoBackgroundByMode(design.logoPreview, "background")
      .then((keyed) => detectLogoColors(keyed))
      .then((colors) => {
        if (!cancelled) setDetectedColors(colors);
      })
      .catch(() => {
        if (!cancelled) setDetectedColors([]);
      });
    return () => {
      cancelled = true;
    };
  }, [design.logoPreview]);

  // "necesitamos meter estas 3 miniaturas para que se entiendan que hace
  // cada boton" — a small live thumbnail of the actual uploaded logo under
  // each of the three Remove background modes, shown next to its option in
  // LogoToolPanel. Always derived from logoOriginalPreview (the untouched
  // upload), never logoPreview (which is whatever mode is CURRENTLY
  // applied) — reprocessing an already-processed image as if it were the
  // raw source would compound the effect instead of showing each mode on
  // equal footing.
  const [removeWhiteModePreviews, setRemoveWhiteModePreviews] = useState<
    Partial<Record<Design["logoRemoveWhiteMode"], string | null>>
  >({});
  useEffect(() => {
    const source = design.logoOriginalPreview ?? design.logoPreview;
    if (!source) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setRemoveWhiteModePreviews({});
      return;
    }
    const paintMask = design.logoPaintMask;
    let cancelled = false;
    setRemoveWhiteModePreviews({ never: source });
    Promise.all([
      removeLogoBackgroundByMode(source, "background", paintMask),
      removeLogoBackgroundByMode(source, "all", paintMask),
    ])
      .then(([background, all]) => {
        if (!cancelled) setRemoveWhiteModePreviews({ never: source, background, all });
      })
      .catch(() => {
        if (!cancelled) setRemoveWhiteModePreviews({ never: source, background: source, all: source });
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [design.logoOriginalPreview, design.logoPaintMask]);

  const handleRemoveWhiteModeChange = async (mode: Design["logoRemoveWhiteMode"]) => {
    const source = design.logoOriginalPreview ?? design.logoPreview;
    if (!source) return;
    setRemovingBackground(true);
    try {
      const result = await removeLogoBackgroundByMode(source, mode, design.logoPaintMask);
      const blob = await dataUrlToBlob(result);
      setDesign((prev) => ({
        ...prev,
        logoRemoveWhiteMode: mode,
        logoOriginalPreview: prev.logoOriginalPreview ?? source,
        logoPreview: result,
        logoFile: new File([blob], prev.logoFile?.name ?? "logo.png", { type: blob.type || "image/png" }),
      }));
    } finally {
      setRemovingBackground(false);
    }
  };

  const basePrice = product.factoryPrice + (variant?.price_delta ?? 0);
  const unitPriceWithVariant = applyMarkup(basePrice, product.markupPct);
  const extraAreas = product.zones.filter((z) => selectedExtraZoneIds.has(z.id));
  const areasExtraPrice = extraAreas.reduce((sum, z) => sum + z.extra_price, 0);
  const unitPriceWithTechnique = unitPriceWithVariant + (technique?.extra_price ?? 0) + areasExtraPrice;
  const total = unitPriceWithTechnique * quantity;
  const productionTime = leadTimeRange(product.leadTimeMin, product.leadTimeMax);

  const displayImage = variant?.image_url ?? product.images[activeImage]?.url ?? product.images[0]?.url;
  const showOverlayHere = !zone?.image_id || product.images[activeImage]?.id === zone.image_id;

  const sizeLabelWH = (widthPx: number, heightPx: number) =>
    mmPerPx ? `≈ ${((widthPx * mmPerPx) / 10).toFixed(1)}×${((heightPx * mmPerPx) / 10).toFixed(1)} cm` : null;
  const logoWidthPx = zoneSize.width ? (logoWidthPct / 100) * zoneSize.width : 0;
  const nameLineCount = textLineCount(design.names);
  const nameHeightPx = nameFontPx * lineHeightMultiplier(design.namesStyle.lineSpacing) * nameLineCount;
  const nameSizeCm = mmPerPx ? (nameFontPx * mmPerPx) / 10 : null;
  const dateSizeCm = mmPerPx ? (dateFontPx * mmPerPx) / 10 : null;

  const baseQuickQuantities = [product.minOrder, product.minOrder * 2, product.minOrder * 4, product.minOrder * 8];
  const quickQuantities = Array.from(new Set(baseQuickQuantities)).slice(0, 4);
  const popularQty = product.popularQty && product.popularQty >= product.minOrder ? product.popularQty : null;

  // A fresh upload used to store the raw file untouched, even though the
  // "Remove white" picker already shows a mode selected (default "all").
  // Since a radio button that's already checked doesn't fire onChange,
  // clicking that same already-selected option did nothing — the customer
  // had to click a DIFFERENT option first and then back to apply it
  // ("te obliga a primero tocar... y despues sacar el blanco interno").
  // Running the current mode immediately on upload makes what the picker
  // already shows match what's actually been applied.
  const applyUploadedLogo = async (file: File, dataUrl: string, paintMaskDataUrl?: string | null) => {
    setDesign((prev) => ({
      ...prev,
      logoFile: file,
      logoPreview: dataUrl,
      logoOriginalPreview: dataUrl,
      logoPaintMask: paintMaskDataUrl ?? null,
    }));
    if (design.logoRemoveWhiteMode === "never") return;
    setRemovingBackground(true);
    try {
      const processed = await removeLogoBackgroundByMode(dataUrl, design.logoRemoveWhiteMode, paintMaskDataUrl);
      const blob = await dataUrlToBlob(processed);
      setDesign((prev) =>
        prev.logoOriginalPreview === dataUrl
          ? { ...prev, logoPreview: processed, logoFile: new File([blob], file.name, { type: blob.type || "image/png" }) }
          : prev
      );
    } catch {
      // Keep the raw upload if processing fails — same fail-soft behavior
      // as handleRemoveWhiteModeChange below.
    } finally {
      setRemovingBackground(false);
    }
  };
  const handleLogoUpload = applyUploadedLogo;
  const handleLogoReplace = applyUploadedLogo;
  const clearLogo = () => {
    setDesign((prev) => ({ ...prev, logoFile: null, logoPreview: null, logoOriginalPreview: null, logoPaintMask: null }));
  };

  const quantityErrorId = "quantity-minimum-error";

  const handleAddToCart = () => submitToCart(false);
  const handleAddSample = () => submitToCart(true);

  const handleAiGenerated = useCallback(
    (result: { imageDataUrl: string; contextImageDataUrl: string | null }) => {
      const entry = { ...result, zoneId: activeZoneId };
      setLatestRender(entry);
      setAiRenders((prev) => [...prev, entry]);
    },
    [activeZoneId]
  );

  const buildAreaResult = async (
    client: ReturnType<typeof createClient>,
    uploadBase: string,
    zoneId: string,
    areaDesign: Design,
    precomputedLogoVector?: LogoVector | null
  ) => {
    let renderUrl: string | undefined;
    let renderContextUrl: string | undefined;
    if (latestRender && latestRender.zoneId === zoneId) {
      try {
        const productBlob = await dataUrlToBlob(latestRender.imageDataUrl);
        const { error: uploadError } = await client.storage
          .from("personalization-renders")
          .upload(`${uploadBase}-${zoneId}-product.png`, productBlob, { contentType: "image/png" });
        if (!uploadError) {
          renderUrl = client.storage.from("personalization-renders").getPublicUrl(`${uploadBase}-${zoneId}-product.png`)
            .data.publicUrl;
        }
        if (latestRender.contextImageDataUrl) {
          const contextBlob = await dataUrlToBlob(latestRender.contextImageDataUrl);
          const { error: contextError } = await client.storage
            .from("personalization-renders")
            .upload(`${uploadBase}-${zoneId}-context.png`, contextBlob, { contentType: "image/png" });
          if (!contextError) {
            renderContextUrl = client.storage.from("personalization-renders").getPublicUrl(
              `${uploadBase}-${zoneId}-context.png`
            ).data.publicUrl;
          }
        }
      } catch {
        // Best-effort — still add to cart even if the upload fails.
      }
    }

    let snapshotUrl: string | undefined = renderUrl;
    const hasContent = !!(
      areaDesign.names.trim() ||
      areaDesign.date.trim() ||
      areaDesign.monogram.trim() ||
      areaDesign.frame.trim() ||
      areaDesign.qrUrl.trim() ||
      areaDesign.logoFile
    );
    if (!snapshotUrl && product.personalizable && hasContent) {
      try {
        const areaColors = effectiveColorsFor(areaDesign);
        const logoDataUrl =
          areaDesign.logoPreview && singleColorFillMode === "silhouette"
            ? await recolorLogoToSolid(areaDesign.logoPreview, areaColors.inkColor).catch(() => areaDesign.logoPreview!)
            : areaDesign.logoPreview ?? undefined;
        const zoneRow = product.zones.find((z) => z.id === zoneId);
        const res = await fetch("/api/personalization-snapshot", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            productId: product.id,
            zoneId,
            imageId: zoneRow?.image_id ?? undefined,
            technique: technique?.technique,
            names: areaDesign.names,
            date: areaDesign.date,
            monogram: areaDesign.monogram,
            frame: areaDesign.frame,
            inkColor: areaColors.inkColor,
            namesColor: areaColors.namesColor,
            dateColor: areaColors.dateColor,
            monogramColor: areaColors.monogramColor,
            frameColor: areaColors.frameColor,
            textFont: areaDesign.textFont,
            logoDataUrl,
            positions: areaDesign.positions,
            elemScale: areaDesign.elemScale,
            elemRotationOffsetDeg: areaDesign.elemRotationOffset,
          }),
        });
        if (res.ok) {
          const json = await res.json();
          const blob = await dataUrlToBlob(json.imageDataUrl);
          const path = `${uploadBase}-${zoneId}-snapshot.png`;
          const { error: uploadError } = await client.storage
            .from("personalization-renders")
            .upload(path, blob, { contentType: "image/png" });
          if (!uploadError) {
            snapshotUrl = client.storage.from("personalization-renders").getPublicUrl(path).data.publicUrl;
          }
        }
      } catch {
        // Best-effort — still add to cart even if the snapshot fails.
      }
    }

    let logoVectorResult = precomputedLogoVector ?? null;
    if (precomputedLogoVector === undefined && areaDesign.logoPreview) {
      try {
        const res = await fetch("/api/vectorize-logo", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ logoDataUrl: areaDesign.logoPreview }),
        });
        const json = res.ok ? await res.json() : null;
        logoVectorResult = json && json.ds ? json : null;
      } catch {
        logoVectorResult = null;
      }
    }

    return { renderUrl, renderContextUrl, snapshotUrl, logoVector: logoVectorResult };
  };

  const submitToCart = async (sample: boolean) => {
    if (sample) setAddingSample(true);
    else setAddingToCart(true);

    const client = createClient();
    const uploadBase = `${product.plannerSlug}/${product.id}/${crypto.randomUUID()}`;

    const allDesigns: Record<string, Design> = { ...zoneDesignsRef.current, [activeZoneId]: design };

    const primaryDesign = (primaryZone && allDesigns[primaryZone.id]) ?? design;
    const primaryResult = primaryZone
      ? await buildAreaResult(client, uploadBase, primaryZone.id, primaryDesign, primaryZone.id === activeZoneId ? logoVector : undefined)
      : { renderUrl: undefined, renderContextUrl: undefined, snapshotUrl: undefined, logoVector: null };

    // Hidden elements aren't printed (EDIT-14) — omit their content/color
    // from the cart payload rather than relying on every downstream reader
    // to separately check a `hidden` map.
    const printedContent = (d: Design, key: "names" | "date" | "monogram" | "frame") =>
      d.hidden[key] ? "" : d[key];
    const printedColor = (d: Design, key: "names" | "date" | "monogram" | "frame" | "qr", color: string) =>
      technique?.singleColorInk || d.hidden[key] ? undefined : color;
    // Multi-color-technique reference colors (#24's sibling for techniques
    // with no single customer-choosable ink) — only meaningful when there's
    // no single inkColor/inkPantoneCode to carry this instead.
    const selectedPantoneCodesFor = (d: Design): string[] | undefined => {
      if (canChooseInkColor || !d.selectedPantones?.length) return undefined;
      const codes = d.selectedPantones.map((hex) => nearestPantone(hex)?.code).filter((c): c is string => !!c);
      return codes.length > 0 ? codes : undefined;
    };

    const additionalAreas: AreaPersonalization[] = [];
    for (const z of extraAreas) {
      const areaDesign = allDesigns[z.id] ?? makeDefaultDesign(isMerchandise, z);
      const result = await buildAreaResult(client, uploadBase, z.id, areaDesign, z.id === activeZoneId ? logoVector : undefined);
      additionalAreas.push({
        zoneId: z.id,
        label: z.label,
        extraPrice: z.extra_price,
        names: printedContent(areaDesign, "names"),
        date: printedContent(areaDesign, "date"),
        monogram: printedContent(areaDesign, "monogram"),
        frame: printedContent(areaDesign, "frame"),
        textFont: areaDesign.textFont,
        positions: areaDesign.positions,
        elemScale: areaDesign.elemScale,
        elemRotationOffset: areaDesign.elemRotationOffset,
        hasLogo: !!areaDesign.logoFile,
        renderUrl: result.renderUrl,
        snapshotUrl: result.snapshotUrl,
        inkColorHex: technique?.singleColorInk ? (canChooseInkColor ? areaDesign.inkColor : techniqueInkColor(technique.technique)) : undefined,
        inkPantoneCode: canChooseInkColor ? nearestPantone(areaDesign.inkColor)?.code : undefined,
        selectedPantoneCodes: selectedPantoneCodesFor(areaDesign),
        namesColor: printedColor(areaDesign, "names", areaDesign.namesStyle.color),
        dateColor: printedColor(areaDesign, "date", areaDesign.dateStyle.color),
        monogramColor: printedColor(areaDesign, "monogram", areaDesign.monogramColor),
        frameColor: printedColor(areaDesign, "frame", areaDesign.frameColor),
        qrUrl: areaDesign.hidden.qr ? undefined : areaDesign.qrUrl || undefined,
        qrColor: printedColor(areaDesign, "qr", areaDesign.qrColor),
        namesLetterSpacing: areaDesign.namesStyle.letterSpacing,
        namesLineSpacing: areaDesign.namesStyle.lineSpacing,
        namesCurve: areaDesign.namesStyle.curve,
        namesAlign: areaDesign.namesStyle.align,
        dateLetterSpacing: areaDesign.dateStyle.letterSpacing,
        dateCurve: areaDesign.dateStyle.curve,
        dateAlign: areaDesign.dateStyle.align,
        elemOrder: areaDesign.elemOrder,
        logoVector: result.logoVector,
      });
    }

    const primaryImageIndex = primaryZone?.image_id ? product.images.findIndex((i) => i.id === primaryZone.image_id) : -1;
    const primaryDisplayImage =
      variant?.image_url ?? product.images[primaryImageIndex >= 0 ? primaryImageIndex : 0]?.url ?? product.images[0]?.url;

    const extraKeyPart = extraAreas
      .map((z) => {
        const d = allDesigns[z.id] ?? makeDefaultDesign(isMerchandise, z);
        return `${z.id}:${d.names}:${d.date}:${d.monogram}:${d.frame}`;
      })
      .sort()
      .join("|");

    addItem({
      key: sample
        ? `${product.id}:${variantId}:${primaryDesign.names}:${primaryDesign.date}:${primaryDesign.monogram}:${primaryDesign.frame}:${techniqueId}:${extraKeyPart}:sample:${crypto.randomUUID()}`
        : `${product.id}:${variantId}:${primaryDesign.names}:${primaryDesign.date}:${primaryDesign.monogram}:${primaryDesign.frame}:${techniqueId}:${extraKeyPart}`,
      productId: product.id,
      slug: product.slug,
      name: variant ? `${product.name} — ${variant.label}` : product.name,
      image: primaryDisplayImage ?? null,
      unitPrice: unitPriceWithTechnique,
      quantity: sample ? 1 : quantity,
      minOrder: sample ? 1 : product.minOrder,
      leadTimeMin: product.leadTimeMin,
      leadTimeMax: product.leadTimeMax,
      variantId: variant?.id,
      variantLabel: variant?.label,
      isSample: sample || undefined,
      sampleFee: sample ? SAMPLE_FEE : undefined,
      personalization: product.personalizable
        ? {
            zoneId: primaryZone?.id,
            names: printedContent(primaryDesign, "names"),
            date: printedContent(primaryDesign, "date"),
            monogram: printedContent(primaryDesign, "monogram"),
            frame: printedContent(primaryDesign, "frame"),
            textFont: primaryDesign.textFont,
            technique: technique?.technique,
            positions: primaryDesign.positions,
            elemScale: primaryDesign.elemScale,
            elemRotationOffset: primaryDesign.elemRotationOffset,
            hasLogo: !!primaryDesign.logoFile,
            renderUrl: primaryResult.renderUrl,
            renderContextUrl: primaryResult.renderContextUrl,
            snapshotUrl: primaryResult.snapshotUrl,
            inkColorHex: technique?.singleColorInk ? (canChooseInkColor ? primaryDesign.inkColor : techniqueInkColor(technique.technique)) : undefined,
            inkPantoneCode: canChooseInkColor ? nearestPantone(primaryDesign.inkColor)?.code : undefined,
            selectedPantoneCodes: selectedPantoneCodesFor(primaryDesign),
            namesColor: printedColor(primaryDesign, "names", primaryDesign.namesStyle.color),
            dateColor: printedColor(primaryDesign, "date", primaryDesign.dateStyle.color),
            monogramColor: printedColor(primaryDesign, "monogram", primaryDesign.monogramColor),
            frameColor: printedColor(primaryDesign, "frame", primaryDesign.frameColor),
            qrUrl: primaryDesign.hidden.qr ? undefined : primaryDesign.qrUrl || undefined,
            qrColor: printedColor(primaryDesign, "qr", primaryDesign.qrColor),
            namesLetterSpacing: primaryDesign.namesStyle.letterSpacing,
            namesLineSpacing: primaryDesign.namesStyle.lineSpacing,
            namesCurve: primaryDesign.namesStyle.curve,
            namesAlign: primaryDesign.namesStyle.align,
            dateLetterSpacing: primaryDesign.dateStyle.letterSpacing,
            dateCurve: primaryDesign.dateStyle.curve,
            dateAlign: primaryDesign.dateStyle.align,
            elemOrder: primaryDesign.elemOrder,
            logoVector: primaryResult.logoVector,
            additionalAreas: additionalAreas.length > 0 ? additionalAreas : undefined,
          }
        : undefined,
    });
    if (sample) {
      setAddingSample(false);
      setSampleAdded(true);
      setTimeout(() => setSampleAdded(false), 2000);
    } else {
      setAddingToCart(false);
      setJustAdded(true);
      setTimeout(() => setJustAdded(false), 2000);
    }
  };

  // EDIT-06 keyboard shortcuts.
  useKeyboardShortcuts({
    activeElem,
    locked: activeElem ? !!design.locked[activeElem] : false,
    onNudge: (dx, dy) => {
      if (!activeElem) return;
      setDesignCoalescing((prev) => ({
        ...prev,
        positions: {
          ...prev.positions,
          [activeElem]: { x: prev.positions[activeElem].x + dx, y: prev.positions[activeElem].y + dy },
        },
      }));
    },
    onDelete: () => {
      if (!activeElem) return;
      removeElement(activeElem);
    },
    onDeselect: () => selectElem(null),
    onUndo: undo,
    onRedo: redo,
  });

  const removeElement = (key: ElemKey) => {
    setDesign((prev) => {
      switch (key) {
        case "logo":
          return { ...prev, logoFile: null, logoPreview: null, logoOriginalPreview: null, logoPaintMask: null };
        case "monogram":
          return { ...prev, monogram: "" };
        case "frame":
          return { ...prev, frame: "" };
        case "qr":
          return { ...prev, qrUrl: "" };
        case "date":
          return { ...prev, date: "" };
        case "names":
          return prev; // required, BUG-02 — not removable
      }
    });
    if (key !== "names") selectElem(null);
  };

  const toggleLock = (key: ElemKey) => {
    setDesign((prev) => ({ ...prev, locked: { ...prev.locked, [key]: !prev.locked[key] } }));
  };
  const toggleHide = (key: ElemKey) => {
    setDesign((prev) => ({ ...prev, hidden: { ...prev.hidden, [key]: !prev.hidden[key] } }));
  };

  // Date removed from the customer-facing editor per request — the
  // underlying design.date/dateStyle fields, canvas rendering, and cart/
  // server plumbing are left in place (harmless while unused) rather than
  // ripped out, so an existing order that already has a date in its saved
  // personalization still prints correctly; there's just no way to add a
  // new one.
  // Print technique moved here (Design, step 1) from the Options step per
  // request — it affects how the whole design renders (single-color fill,
  // engraved look, etc.), so it needs picking before/while designing.
  // Technique comes first (ahead of Logo): it determines how many ink
  // colors Logo/Text/Frame/Monogram/QR are even allowed to use (see
  // canChooseInkColor/singleAllowedColor below), so picking it after
  // already choosing those colors could silently invalidate a choice the
  // customer just made.
  const availableTools: ToolId[] = product.personalizable
    ? ([
        ...(product.techniques.length > 0 ? (["technique"] as ToolId[]) : []),
        "logo",
        "names",
        "frame",
        "monogram",
        "qr",
        "layers",
      ] as ToolId[])
    : [];

  const qrSvg = useQrSvg(design.qrUrl, effectiveQrColor);
  // The share-link QR code shown in the 3D modal — independent of the
  // design-time QR tool above (that one prints a QR ONTO the product;
  // this one just encodes the share3D link, always black).
  const share3DQrSvg = useQrSvg(share3DUrl ?? "", "#000000");

  // FLOW-06's validation engine — reuses BUG-02/BUG-09's own checks. See
  // purchaseFlowValidation.ts for why "element outside the print area,"
  // "color not allowed for the technique," and "QR below minimum size"
  // aren't separately re-checked here.
  // Was three separate items (names, logo, print area) — merged into one
  // per request, to cut down on scrolling on the Confirmación step.
  const [checklist, setChecklistRaw] = useState<{ confirmed: boolean; forDesign: Design }>(() => ({
    confirmed: false,
    forDesign: design,
  }));
  // Derived, not stored: as soon as `design` changes to a new object (any
  // real edit — useDesignReducer always returns a fresh object), the stored
  // checklist no longer matches `forDesign`, so it reads as unconfirmed
  // again — FLOW-06: "If the design changes after the items were checked...
  // the checks are cleared." No effect needed to reset anything; this
  // recomputes every render.
  const checklistCurrent = checklist.forDesign === design ? checklist : { confirmed: false, forDesign: design };
  const toggleChecklistItem = () => {
    setChecklistRaw((prev) => {
      const base = prev.forDesign === design ? prev : { confirmed: false, forDesign: design };
      return { ...base, confirmed: !base.confirmed };
    });
  };
  const checklistConfirmed = checklistCurrent.confirmed;

  const hiddenPresentElements = (["logo", "monogram", "frame", "names", "date", "qr"] as ElemKey[])
    .filter((k) => design.hidden[k] && isElemPresent(design, k))
    .map((k) => ({ key: k, label: ELEM_LABELS[k] }));

  const validationIssues = computeValidationIssues({
    names: design.names,
    quantityInput,
    minOrder: product.minOrder,
    checklistConfirmed,
    hasLogo: !!design.logoPreview,
    logoIsLowRes,
    hiddenElements: hiddenPresentElements,
  });

  // FLOW-04: every product photo, paired with a server-rendered snapshot
  // request when a print zone maps to it (PreviewModal fetches and caches
  // these lazily) — a photo with no mapping is shown as-is. Computed inside
  // the "Preview" button's click handler (an event handler, not render)
  // since it reads `zoneDesignsRef` — refs may only be read outside of
  // render.
  const [previewPhotos, setPreviewPhotos] = useState<PreviewPhoto[]>([]);
  // Shared by the "Preview" button's modal and the Confirmación step's
  // always-visible inline preview (ConfirmationPreview) — both show the
  // same per-image snapshot-request mapping, just one populates state on
  // click and the other stays live via useMemo.
  const computePreviewPhotos = useCallback((): PreviewPhoto[] => {
    // The live canvas's own `displayImage` always prefers the selected
    // variant's photo over the product's generic one — a variant chosen on
    // ProductLanding represents one specific colorway/photo, not a
    // secondary option layered on the generic gallery. Preview/Confirmation
    // need the exact same photo, not whatever the server would otherwise
    // look up by imageId alone.
    const photoUrl = variant?.image_url ?? undefined;
    return product.images.map((img) => {
      // A zone with no image_id (the common case — one photo, one print
      // area) applies to whichever image doesn't have a more specific
      // zone of its own, the same "null = default" rule `showOverlayHere`
      // already uses for the live canvas. Matching only `z.image_id ===
      // img.id` missed that default zone entirely, so the Preview for a
      // product's main photo silently fell back to the untouched photo
      // with nothing composited on it at all — "the preview doesn't
      // match what I see before" for the most common single-zone case.
      const mappedZone = product.zones.find((z) => z.image_id === img.id) ?? product.zones.find((z) => !z.image_id);
      if (!mappedZone) return { id: img.id, url: photoUrl ?? img.url, snapshotRequest: null };
      const zoneDesign =
        mappedZone.id === activeZoneId ? design : zoneDesignsRef.current[mappedZone.id] ?? makeDefaultDesign(isMerchandise, mappedZone);
      const colors = effectiveColorsFor(zoneDesign);
      return {
        id: img.id,
        url: photoUrl ?? img.url,
        snapshotRequest: {
          productId: product.id,
          zoneId: mappedZone.id,
          imageId: img.id,
          referenceImageUrl: photoUrl,
          technique: technique?.technique,
          names: zoneDesign.names,
          date: zoneDesign.date,
          monogram: zoneDesign.monogram,
          frame: zoneDesign.frame,
          textFont: zoneDesign.textFont,
          logoDataUrl: zoneDesign.logoPreview ?? undefined,
          positions: zoneDesign.positions,
          elemScale: zoneDesign.elemScale,
          elemRotationOffsetDeg: zoneDesign.elemRotationOffset,
          inkColor: colors.inkColor,
          namesColor: colors.namesColor,
          dateColor: colors.dateColor,
          monogramColor: colors.monogramColor,
          frameColor: colors.frameColor,
        },
      };
    });
  }, [product.images, product.zones, product.id, activeZoneId, design, isMerchandise, technique, effectiveColorsFor, variant]);
  const openPreviewModal = useCallback(() => {
    setPreviewPhotos(computePreviewPhotos());
    setShowPreviewModal(true);
  }, [computePreviewPhotos]);

  // "finalmente vamos a poner 1 glb por cada color" — the active variant's
  // own independent file, when it has one, entirely replaces the product's
  // shared GLB rather than just picking a mesh within it.
  const active3DGlbUrl = variant?.glb_url || product.glbUrl || null;
  // Which mesh/node in the GLB shows the shopper's current color — the
  // active variant's own glb_mesh_name, or the product's default when the
  // variant has none (or there are no variants at all). Only meaningful
  // when variant/product share one file; a variant with its own glb_url
  // has no other colors' meshes to pick among in that file.
  const active3DMeshName = variant?.glb_mesh_name || product.glbMeshName || null;
  // Every OTHER known variant mesh needs hiding so only the active color's
  // mesh renders when they share one file — harmless/empty otherwise (a
  // variant-specific file has none of those other mesh names to hide).
  const other3DMeshNames = product.variants
    .map((v) => v.glb_mesh_name)
    .filter((n): n is string => !!n && n !== active3DMeshName);

  // Reuses the exact same per-zone "photo + logo/text, server-composited"
  // snapshot already built for the 2D Preview/Confirmación steps (see
  // computePreviewPhotos above and useCompositedPreview.ts) — just fetched
  // eagerly for every zone with a 3D region configured, instead of lazily
  // one at a time, since the 3D viewer needs them all at once to build a
  // single texture.
  const open3DViewer = useCallback(async () => {
    if (!active3DGlbUrl) return;
    setShow3DViewer(true);
    setLoading3D(true);
    setError3D(null);
    // A Refresh re-bakes the texture from the design's current state, so
    // any share link/QR generated from the PREVIOUS bake no longer matches
    // what's about to be shown — forcing a fresh Share click keeps the
    // link always pointing at what's actually on screen.
    setShare3DUrl(null);
    setError3DShare(null);
    try {
      const photos = computePreviewPhotos();
      const targets = photos
        .map((p) => {
          if (!p.snapshotRequest) return null;
          const zoneRow = product.zones.find((z) => z.id === p.snapshotRequest!.zoneId);
          return zoneRow?.glbUvBox ? { request: p.snapshotRequest, zone: zoneRow } : null;
        })
        .filter((t): t is { request: NonNullable<PreviewPhoto["snapshotRequest"]>; zone: Zone } => !!t);

      const results = await Promise.all(
        targets.map(async ({ request, zone }) => {
          const res = await fetch("/api/personalization-snapshot", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(request),
          });
          if (!res.ok) return null;
          const json = await res.json();
          // "que no se note el area de impresion" — the transparent,
          // logo/text-only artwork (see personalizationComposite.ts), not
          // the full photo, so only the real ink pixels land on the mesh's
          // own texture and everything else still shows the model's own
          // material.
          if (!json?.artworkDataUrl) return null;
          return {
            uvBox: zone.glbUvBox!,
            artworkDataUrl: json.artworkDataUrl as string,
          };
        })
      );
      setZoneTextures3D(results.filter((r): r is ZoneTextureInput => !!r));
    } catch {
      setError3D("Could not build the 3D preview — showing the model as-is.");
    } finally {
      setLoading3D(false);
    }
  }, [active3DGlbUrl, product.zones, computePreviewPhotos]);

  // "necesito que en el render 3d, tambien me crees un link que se pueda
  // enviar y que el que lo abra, habra ese componente. tambien un codigo
  // qr" — persists the CURRENTLY baked 3D render (the live viewer's own
  // glbUrl/mesh names, plus each zone's artwork uploaded to storage so it
  // has a real URL instead of a data: URL too large for either the row or
  // a QR code) as one row in product_3d_shares, then builds the public
  // /share/3d/[id] link from its id. Anyone opening that link (or a QR
  // code encoding it) sees exactly this design with no login — see that
  // page for how it's read back.
  const createShare3D = useCallback(async () => {
    if (!active3DGlbUrl) return;
    setSharing3D(true);
    setError3DShare(null);
    try {
      const client = createClient();
      const shareBase = `share-3d-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const uploadedZoneTextures = await Promise.all(
        zoneTextures3D.map(async (zt, i) => {
          const blob = await dataUrlToBlob(zt.artworkDataUrl);
          const path = `${shareBase}-${i}.png`;
          const { error: uploadError } = await client.storage
            .from("personalization-renders")
            .upload(path, blob, { contentType: "image/png" });
          if (uploadError) throw uploadError;
          const artworkUrl = client.storage.from("personalization-renders").getPublicUrl(path).data.publicUrl;
          return { uvBox: zt.uvBox, artworkUrl };
        })
      );
      const { data, error: insertError } = await client
        .from("product_3d_shares")
        .insert({
          glb_url: active3DGlbUrl,
          active_mesh_name: active3DMeshName,
          other_mesh_names: other3DMeshNames,
          zone_textures: uploadedZoneTextures,
        })
        .select("id")
        .single();
      if (insertError || !data) throw insertError ?? new Error("No share id returned");
      setShare3DUrl(`${window.location.origin}/share/3d/${data.id}`);
    } catch {
      setError3DShare("Could not create the share link — please try again.");
    } finally {
      setSharing3D(false);
    }
  }, [active3DGlbUrl, active3DMeshName, other3DMeshNames, zoneTextures3D]);

  // "Necesitamos poder descargar el archivo en vectores con un botón en
  // esta pantalla" — a client-reachable twin of /api/order-items/[id]/
  // print-file (which needs an order that doesn't exist yet during
  // Design). Posts the live design state to /api/personalization-outline
  // and downloads whatever it returns, same print-ready SVG/PDF a
  // supplier would get after checkout, built from the current print area
  // (not just the logo — every element on the canvas).
  const [downloadingOutline, setDownloadingOutline] = useState(false);
  const [outlineError, setOutlineError] = useState<string | null>(null);
  const [editorFrameRef, editorFrameHeight] = useViewportFillHeight<HTMLDivElement>(480, [step, !!outlineError]);
  const handleDownloadOutline = useCallback(
    async (format: "svg" | "pdf") => {
      setOutlineError(null);
      setDownloadingOutline(true);
      try {
        const res = await fetch("/api/personalization-outline", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            productId: product.id,
            zoneId: activeZoneId,
            format,
            names: design.hidden.names ? "" : design.names,
            date: design.hidden.date ? "" : design.date,
            monogram: design.hidden.monogram ? "" : design.monogram,
            frame: design.hidden.frame ? "" : design.frame,
            textFont: design.textFont,
            positions: design.positions,
            elemScale: design.elemScale,
            elemRotationOffset: design.elemRotationOffset,
            inkColor: effectiveInkColor,
            namesColor: effectiveNamesColor,
            dateColor: effectiveDateColor,
            monogramColor: effectiveMonogramColor,
            frameColor: effectiveFrameColor,
            logoVector: design.hidden.logo ? null : logoVector,
            singleColorInk: !!technique?.singleColorInk,
          }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.error || "Could not generate the vector file.");
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `design-outline.${format}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Could not generate the vector file.";
        setOutlineError(message);
        setTimeout(() => setOutlineError((prev) => (prev === message ? null : prev)), 4000);
      } finally {
        setDownloadingOutline(false);
      }
    },
    [
      product.id,
      activeZoneId,
      design,
      effectiveInkColor,
      effectiveNamesColor,
      effectiveDateColor,
      effectiveMonogramColor,
      effectiveFrameColor,
      logoVector,
      technique,
    ]
  );
  // computePreviewPhotos reads zoneDesignsRef (a ref), which is only safe
  // outside of render — an effect, not useMemo, so it can't run during the
  // render pass itself.
  const [confirmationPreviewPhotos, setConfirmationPreviewPhotos] = useState<PreviewPhoto[]>([]);
  useEffect(() => {
    // An uncaught throw here (e.g. a pre-migration saved draft/version
    // missing a field this now reads) would leave confirmationPreviewPhotos
    // stuck at its initial [] forever, since the effect never gets to call
    // setConfirmationPreviewPhotos again — ConfirmationPreview then has no
    // entries at all to show, rendering completely blank rather than
    // falling back to the plain product photo the way every other failure
    // in this preview path already does.
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setConfirmationPreviewPhotos(computePreviewPhotos());
    } catch (err) {
      console.error("computePreviewPhotos failed", err);
    }
  }, [computePreviewPhotos]);
  const previewAiRenders: PreviewAiRender[] = aiRenders.flatMap((r, i) => [
    { label: `AI render ${i + 1} · Product`, url: r.imageDataUrl },
    ...(r.contextImageDataUrl ? [{ label: `AI render ${i + 1} · Wedding context`, url: r.contextImageDataUrl }] : []),
  ]);

  // Renders the whole editor canvas (photo + guides + grid + elements +
  // contextual toolbar + canvas controls) — used by the Design step's
  // desktop/mobile layouts and reused, read-only-in-spirit but not
  // interaction-gated, as the "design always visible" preview on the
  // Options and Review steps (FLOW-03/FLOW-06).
  // `showFloatingControls` is false on desktop, where CanvasControls now
  // renders in the side rail instead of floating over the canvas (see the
  // desktop editor body below) — true on mobile, which has no room for a
  // side rail.
  const renderCanvas = (showFloatingControls = true) => (
    // "las barras de herramientas tienen que quedar por fuera del área
    // blanca a donde está el producto" — the toolbars (this bar's own top
    // rotate/degree bar, the size badge, CanvasControls' bottom zoom bar)
    // were never actually overlapping the product — they already render
    // outside the scrollable area — but this whole wrapper shared the same
    // near-white background (--pc-ink-50) as the product photo itself, so
    // there was no visible boundary between "the product's own white area"
    // and the chrome around it: it all read as one continuous white
    // expanse. A visibly different (light gray) chrome background here,
    // with the product photo itself getting a card-like shadow below, now
    // makes that boundary actually visible.
    <div className="flex-1 min-w-0 min-h-0 flex flex-col bg-[var(--pc-ink-100)] relative overflow-hidden">
      <div ref={setCanvasScrollEl} className="flex-1 overflow-auto">
        <div
          className="mx-auto"
          style={{
            width: `${zoomPct}%`,
            maxWidth: zoomPct <= 100 ? "100%" : undefined,
            // Was a 120ms CSS transition — but that meant scrollWidth/
            // scrollHeight briefly reported an in-between (animating) size
            // right after a zoom change, which the re-centering effect
            // below needs to read correctly and immediately. An instant
            // size change keeps that measurement (and the resulting scroll
            // position) exact, with no stale/mid-transition frame to land
            // on wrong — a sharper jump cut, but zoom now reliably lands
            // centered on the intended point instead of drifting to one of
            // several wrong ones.
          }}
        >
          <div
            ref={photoRef}
            className="relative aspect-[4/5] w-full overflow-hidden rounded-xl"
            style={{ boxShadow: "var(--pc-shadow-sm)" }}
            onPointerDown={() => selectElem(null)}
          >
            {displayImage && <Image src={displayImage} alt={product.name} fill className="object-cover" priority />}
            {removingBackground && (
              // "pone el mensaje de REMOVE BACKGROUND PROCESING en el centro
              // de la pantalla mas grande para que el usuario sepa que tiene
              // que esperar" — the old indicator was a small text suffix
              // tucked into the Logo panel's "Remove background" label, easy
              // to miss entirely. This sits right over the work area the
              // customer is actually looking at, impossible to miss, and
              // doubles as a visible reason the Preview/Next buttons are
              // disabled right now.
              <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/40 pointer-events-none">
                <div className="flex flex-col items-center gap-3 px-6 py-5 rounded-2xl bg-white/95 shadow-lg text-center">
                  <span
                    className="h-8 w-8 rounded-full border-[3px] border-t-transparent animate-spin"
                    style={{ borderColor: "var(--color-terracotta)", borderTopColor: "transparent" }}
                    aria-hidden="true"
                  />
                  <span className="font-serif text-base" style={{ color: "var(--pc-ink-950)" }}>
                    Removing background…
                  </span>
                  <span className="text-xs max-w-[220px]" style={{ color: "var(--pc-ink-500)" }}>
                    One moment — Preview and Confirmation will be ready right after.
                  </span>
                </div>
              </div>
            )}
            {gridOn && (
              <div
                className="absolute inset-0 pointer-events-none opacity-30"
                style={{
                  backgroundImage:
                    "linear-gradient(to right, #6B6259 1px, transparent 1px), linear-gradient(to bottom, #6B6259 1px, transparent 1px)",
                  backgroundSize: "5% 5%",
                }}
                aria-hidden="true"
              />
            )}
            {product.personalizable && zone && showOverlayHere && guidesOn && (
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 w-full h-full pointer-events-none">
                {/* A plain colored dashed line can disappear against a
                    similarly-toned photo (e.g. a wood-toned coaster) — a
                    wider white halo underneath keeps the outline visible
                    against any product photo. */}
                <polygon points={zonePoints} fill="none" stroke="#FFFFFF" strokeWidth="2.5" vectorEffect="non-scaling-stroke" strokeOpacity="0.9" />
                <polygon
                  points={zonePoints}
                  fill="none"
                  stroke="var(--color-terracotta)"
                  strokeWidth="0.4"
                  strokeDasharray="2,1.5"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
            )}
            {snapLines.x != null && photoSize.width > 0 && (
              <div
                className="absolute top-0 bottom-0 w-px bg-terracotta pointer-events-none"
                style={{ left: `${(snapLines.x / photoSize.width) * 100}%` }}
                aria-hidden="true"
              />
            )}
            {snapLines.y != null && photoSize.height > 0 && (
              <div
                className="absolute left-0 right-0 h-px bg-terracotta pointer-events-none"
                style={{ top: `${(snapLines.y / photoSize.height) * 100}%` }}
                aria-hidden="true"
              />
            )}
            {product.personalizable && zone && zoneBox && showOverlayHere && (
              <div
                ref={zoneRef}
                className="absolute pointer-events-none text-dark text-center overflow-visible"
                style={{
                  left: `${zoneBox.left}%`,
                  top: `${zoneBox.top}%`,
                  width: `${zoneBox.width}%`,
                  height: `${zoneBox.height}%`,
                }}
              >
                {design.logoPreview && !design.hidden.logo && (
                  <div
                    ref={setElemBoxRef("logo")}
                    onPointerDown={startDrag("logo")}
                    className={`absolute touch-none ${design.locked.logo ? "pointer-events-none cursor-default" : "pointer-events-auto cursor-move"}`}
                    style={{
                      left: `${design.positions.logo.x}%`,
                      top: `${design.positions.logo.y}%`,
                      width: `${logoWidthPct}%`,
                      aspectRatio: "1",
                      zIndex: activeElem === "logo" ? 100 : design.elemOrder.indexOf("logo"),
                      transform: `translate(-50%, -50%) rotate(${elemRotationDeg.logo}deg)`,
                    }}
                  >
                    <div className="relative w-full h-full pointer-events-none">
                      <Image
                        src={effectiveLogoDataUrl ?? design.logoPreview}
                        alt=""
                        fill
                        className="object-contain"
                        style={technique?.stripSourceColor && !technique?.singleColorInk ? { filter: "grayscale(1)" } : undefined}
                        unoptimized
                      />
                    </div>
                    {activeElem === "logo" && !design.locked.logo && (
                      <AdjustHandles onResizeStart={startElemAdjust("logo", "resize")} onRotateStart={startElemAdjust("logo", "rotate")} notice={elemNotice?.key === "logo" ? elemNotice.message : undefined} />
                    )}
                    {badgeElem === "logo" && <ElementBadge />}
                  </div>
                )}
                {design.frame && !design.hidden.frame && (
                  <div
                    ref={setElemBoxRef("frame")}
                    onPointerDown={startDrag("frame")}
                    className={`absolute touch-none select-none ${design.locked.frame ? "pointer-events-none cursor-default" : "pointer-events-auto cursor-move"}`}
                    style={{
                      left: `${design.positions.frame.x}%`,
                      top: `${design.positions.frame.y}%`,
                      width: `${framePct}%`,
                      aspectRatio: "5 / 2.2",
                      zIndex: activeElem === "frame" ? 100 : design.elemOrder.indexOf("frame"),
                      transform: `translate(-50%, -50%) rotate(${elemRotationDeg.frame}deg)`,
                    }}
                  >
                    <svg
                      viewBox="0 0 200 90"
                      preserveAspectRatio="none"
                      width="100%"
                      height="100%"
                      className="pointer-events-none"
                      dangerouslySetInnerHTML={{ __html: frameSvgInner(design.frame, effectiveFrameColor) }}
                    />
                    {activeElem === "frame" && !design.locked.frame && (
                      <AdjustHandles onResizeStart={startElemAdjust("frame", "resize")} onRotateStart={startElemAdjust("frame", "rotate")} notice={elemNotice?.key === "frame" ? elemNotice.message : undefined} />
                    )}
                    {badgeElem === "frame" && <ElementBadge />}
                  </div>
                )}
                {design.monogram && !design.hidden.monogram && (
                  <div
                    ref={setElemBoxRef("monogram")}
                    onPointerDown={startDrag("monogram")}
                    className={`absolute touch-none select-none ${design.locked.monogram ? "pointer-events-none cursor-default" : "pointer-events-auto cursor-move"}`}
                    style={{
                      left: `${design.positions.monogram.x}%`,
                      top: `${design.positions.monogram.y}%`,
                      width: `${monogramPct}%`,
                      aspectRatio: "1",
                      zIndex: activeElem === "monogram" ? 100 : design.elemOrder.indexOf("monogram"),
                      transform: `translate(-50%, -50%) rotate(${elemRotationDeg.monogram}deg)`,
                    }}
                  >
                    <svg
                      viewBox="0 0 24 24"
                      width="100%"
                      height="100%"
                      className="pointer-events-none"
                      dangerouslySetInnerHTML={{ __html: monogramSvgInner(design.monogram, effectiveMonogramColor) }}
                    />
                    {activeElem === "monogram" && !design.locked.monogram && (
                      <AdjustHandles onResizeStart={startElemAdjust("monogram", "resize")} onRotateStart={startElemAdjust("monogram", "rotate")} notice={elemNotice?.key === "monogram" ? elemNotice.message : undefined} />
                    )}
                    {badgeElem === "monogram" && <ElementBadge />}
                  </div>
                )}
                {design.names && !design.hidden.names && (
                  <div
                    ref={setElemBoxRef("names")}
                    onPointerDown={startDrag("names")}
                    className={`absolute touch-none select-none font-serif flex flex-col items-center leading-tight ${design.locked.names ? "pointer-events-none cursor-default" : "pointer-events-auto cursor-move"}`}
                    style={{
                      left: `${design.positions.names.x}%`,
                      top: `${design.positions.names.y}%`,
                      zIndex: activeElem === "names" ? 100 : design.elemOrder.indexOf("names"),
                      transform: `translate(-50%, -50%) rotate(${elemRotationDeg.names}deg)`,
                      fontSize: nameFontPx,
                      letterSpacing: `${letterSpacingEm(design.namesStyle.letterSpacing)}em`,
                      lineHeight: lineHeightMultiplier(design.namesStyle.lineSpacing),
                      textAlign: design.namesStyle.align,
                      ...textFontStyle(design.textFont),
                      ...techniqueTextStyle(technique?.technique, effectiveNamesColor),
                    }}
                  >
                    <TextLines
                      text={design.names}
                      fontPx={nameFontPx}
                      curve={design.namesStyle.curve}
                      lineHeight={lineHeightMultiplier(design.namesStyle.lineSpacing)}
                    />
                    {activeElem === "names" && !design.locked.names && (
                      <AdjustHandles
                        onResizeStart={startElemAdjust("names", "resize")}
                        onRotateStart={startElemAdjust("names", "rotate")}
                        notice={elemNotice?.key === "names" ? elemNotice.message : undefined}
                        expandBy={design.frame ? { x: nameFontPx * 0.7, y: nameFontPx * 0.45 } : undefined}
                      />
                    )}
                    {badgeElem === "names" && <ElementBadge />}
                  </div>
                )}
                {design.date && !design.hidden.date && (
                  <div
                    ref={setElemBoxRef("date")}
                    onPointerDown={startDrag("date")}
                    className={`absolute touch-none select-none tracking-wide whitespace-nowrap ${design.locked.date ? "pointer-events-none cursor-default" : "pointer-events-auto cursor-move"}`}
                    style={{
                      left: `${design.positions.date.x}%`,
                      top: `${design.positions.date.y}%`,
                      zIndex: activeElem === "date" ? 100 : design.elemOrder.indexOf("date"),
                      transform: `translate(-50%, -50%) rotate(${elemRotationDeg.date}deg)`,
                      fontSize: dateFontPx,
                      letterSpacing: `${letterSpacingEm(design.dateStyle.letterSpacing)}em`,
                      ...textFontStyle(design.textFont),
                      ...techniqueTextStyle(technique?.technique, effectiveDateColor),
                    }}
                  >
                    <TextLines text={formattedDate} fontPx={dateFontPx} curve={design.dateStyle.curve} lineHeight={1.2} />
                    {activeElem === "date" && !design.locked.date && (
                      <AdjustHandles onResizeStart={startElemAdjust("date", "resize")} onRotateStart={startElemAdjust("date", "rotate")} notice={elemNotice?.key === "date" ? elemNotice.message : undefined} />
                    )}
                    {badgeElem === "date" && <ElementBadge />}
                  </div>
                )}
                {design.qrUrl && qrSvg && !design.hidden.qr && (
                  <div
                    ref={setElemBoxRef("qr")}
                    onPointerDown={startDrag("qr")}
                    className={`absolute touch-none select-none ${design.locked.qr ? "pointer-events-none cursor-default" : "pointer-events-auto cursor-move"}`}
                    style={{
                      left: `${design.positions.qr.x}%`,
                      top: `${design.positions.qr.y}%`,
                      width: qrSizePx,
                      height: qrSizePx,
                      zIndex: activeElem === "qr" ? 100 : design.elemOrder.indexOf("qr"),
                      transform: `translate(-50%, -50%) rotate(${elemRotationDeg.qr}deg)`,
                      background: "#fff",
                    }}
                  >
                    {/* "no funciona, no genera el código y te saca de la
                        página" — this div used to set BOTH
                        dangerouslySetInnerHTML AND render JSX children
                        (AdjustHandles/ElementBadge below) on the same
                        element. React treats that as a hard invariant
                        violation ("Can only set one of children or
                        props.dangerouslySetInnerHTML") and throws the
                        instant a QR code actually had something to render
                        — crashing the whole page with no error boundary to
                        catch it, exactly matching "it kicks me out of the
                        page I'm working on". The SVG markup now lives in
                        its own inner div that has nothing else inside it;
                        the outer div goes back to plain children. */}
                    <div className="w-full h-full pointer-events-none" dangerouslySetInnerHTML={{ __html: qrSvg }} />
                    {activeElem === "qr" && !design.locked.qr && (
                      <AdjustHandles onResizeStart={startElemAdjust("qr", "resize")} onRotateStart={startElemAdjust("qr", "rotate")} notice={elemNotice?.key === "qr" ? elemNotice.message : undefined} />
                    )}
                    {badgeElem === "qr" && <ElementBadge />}
                  </div>
                )}
              </div>
            )}
            <span className="absolute bottom-3 left-3 text-[11px] bg-cream-light/90 px-3 py-1 rounded-full flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-sage" /> Live preview
            </span>
          </div>
        </div>
      </div>
      {showFloatingControls && activeElem &&
        (() => {
          const toolbar = renderContextualToolbarFor(activeElem);
          if (!toolbar) return null;
          // "muevas esa barra para arriba para que no moleste" — this used
          // to be rendered inside zoneRef (the print zone's own box), so
          // "top-3" pinned it to the top of the ZONE, not the canvas. On a
          // tall zoomed-in product the zone can sit mid-photo (a label
          // partway down a bottle, say), so the toolbar still landed right
          // on top of the selected element instead of clearing it.
          // Rendered here instead — a sibling of the size badge below and
          // of CanvasControls further down, outside the scrollable/
          // zoomable canvas entirely — it now pins to the top of the
          // actual visible stage, the same way CanvasControls already
          // pins to the bottom and the size badge pins to the top-right,
          // regardless of zoom, scroll, or the selected element's own
          // position.
          return (
            <div
              className="absolute left-1/2 top-3 -translate-x-1/2 z-20 pointer-events-auto"
              // Nothing here stopped a pointerdown from bubbling up to the
              // canvas's own onPointerDown={() => selectElem(null)} (it
              // deselects on any background click). Clicking into the
              // toolbar's rotation-degree number field triggered exactly
              // that: the element deselected and the whole toolbar —
              // including the input the customer was about to type into —
              // unmounted before focus ever landed, so typing (and Enter)
              // appeared to do nothing.
              onPointerDown={(e) => e.stopPropagation()}
            >
              {toolbar}
            </div>
          );
        })()}
      {activeElem && mmPerPx && (
        <div className="absolute top-3 right-3 text-[11px] bg-dark text-cream-light px-2.5 py-1 rounded-full pointer-events-none">
          {activeElem === "names" && sizeLabelWH(estimateTextWidth(design.names, nameFontPx), nameHeightPx)}
          {activeElem === "date" && sizeLabelWH(estimateTextWidth("0000000000", dateFontPx), dateFontPx)}
          {activeElem === "monogram" && sizeLabelWH(monogramFontPx, monogramFontPx)}
          {activeElem === "frame" && sizeLabelWH(frameFontPx * 5, frameFontPx * 2.2)}
          {activeElem === "logo" && sizeLabelWH(logoWidthPx, logoWidthPx)}
          {activeElem === "qr" && sizeLabelWH(qrSizePx, qrSizePx)}
        </div>
      )}
      {showFloatingControls && (
        <div className="absolute left-1/2 bottom-4 -translate-x-1/2 z-30">
          <CanvasControls
            zoomPct={zoomPct}
            onZoomChange={setZoomManual}
            onFit={() => setZoomManual(fitZoomPct())}
            guidesOn={guidesOn}
            onToggleGuides={() => setGuidesOn((g) => !g)}
            gridOn={gridOn}
            onToggleGrid={() => setGridOn((g) => !g)}
            onReset={() => {
              setDesign((prev) => ({
                ...prev,
                positions: computeDefaultPositions(zone),
                elemScale: DEFAULT_SCALES,
                elemRotationOffset: DEFAULT_ROTATIONS,
              }));
            }}
          />
        </div>
      )}
    </div>
  );

  const renderContextualToolbarFor = (key: ElemKey, orientation: "horizontal" | "vertical" = "horizontal") => {
    if (!isElemPresent(design, key) || design.locked[key]) return null;
    const colorFor: Record<ElemKey, string> = {
      names: effectiveNamesColor,
      date: effectiveDateColor,
      monogram: effectiveMonogramColor,
      frame: effectiveFrameColor,
      logo: "#000000",
      qr: effectiveQrColor,
    };
    const setColorFor = (hex: string) => {
      switch (key) {
        case "names":
          setDesign((prev) => ({ ...prev, namesStyle: { ...prev.namesStyle, color: hex } }));
          break;
        case "date":
          setDesign((prev) => ({ ...prev, dateStyle: { ...prev.dateStyle, color: hex } }));
          break;
        case "monogram":
          setDesign((prev) => ({ ...prev, monogramColor: hex }));
          break;
        case "frame":
          setDesign((prev) => ({ ...prev, frameColor: hex }));
          break;
        case "qr":
          setDesign((prev) => ({ ...prev, qrColor: hex }));
          break;
        case "logo":
          break;
      }
    };
    return (
      <ContextualToolbar
        elemType={key}
        rotationDeg={design.elemRotationOffset[key]}
        color={colorFor[key]}
        colorEditable={key !== "logo"}
        onChangeColor={setColorFor}
        onChangeRotation={(deg) => {
          // The drag-rotate handle re-contains the box (resolveRotated-
          // Containment) after every change, but typing a degree or using
          // the quick-rotate buttons went straight through to state with
          // no such check — nothing stopped the resulting rotation from
          // leaving part of the element outside the print area. Mirror
          // the same containment the drag handle already applies.
          const box = elemBoxRefs.current[key];
          const { halfW: naturalHalfW, halfH: naturalHalfH } = box ? elemFootprint(key, box) : { halfW: 0, halfH: 0 };
          const centerPhotoPx = posToPhotoPx(design.positions[key]);
          const currentScale = design.elemScale[key] || 1;
          if (quadCornersPx && centerPhotoPx && naturalHalfW > 0 && naturalHalfH > 0) {
            const rotationRad = ((autoRotationDeg + deg) * Math.PI) / 180;
            const resolved = resolveRotatedContainment(centerPhotoPx, quadCornersPx, naturalHalfW, naturalHalfH, rotationRad);
            const resolvedPos = photoPxToPos(resolved.center);
            setDesign((prev) => ({
              ...prev,
              positions: resolvedPos ? { ...prev.positions, [key]: resolvedPos } : prev.positions,
              elemScale: { ...prev.elemScale, [key]: currentScale * resolved.scale },
              elemRotationOffset: { ...prev.elemRotationOffset, [key]: deg },
            }));
          } else {
            setDesign((prev) => ({ ...prev, elemRotationOffset: { ...prev.elemRotationOffset, [key]: deg } }));
          }
        }}
        onAlign={(axis, align) => {
          const box = elemBoxRefs.current[key];
          const halfWPct = box && zoneSize.width ? (box.offsetWidth / 2 / zoneSize.width) * 100 : 5;
          const halfHPct = box && zoneSize.height ? (box.offsetHeight / 2 / zoneSize.height) * 100 : 5;
          setDesign((prev) => ({
            ...prev,
            positions: {
              ...prev.positions,
              [key]:
                axis === "horizontal"
                  ? { ...prev.positions[key], x: alignHorizontal(align as HorizontalAlign, halfWPct) }
                  : { ...prev.positions[key], y: alignVertical(align as VerticalAlign, halfHPct) },
            },
          }));
        }}
        deletable={key !== "names"}
        onDelete={() => removeElement(key)}
        orientation={orientation}
      />
    );
  };

  // Shared between the top bar (mobile, and desktop's Confirmation step)
  // and the desktop design step's own left/right columns (see the header's
  // own comment above) — defined once here so both places render the exact
  // same markup instead of two copies drifting apart.
  const nameBlock = (
    <div className="flex items-center gap-2.5 min-w-0">
      <button
        type="button"
        onClick={() => (step === "confirmation" ? goToStep("design") : window.history.back())}
        aria-label="Back"
        className="h-8 w-8 rounded-full flex items-center justify-center shrink-0 transition-colors hover:bg-[var(--pc-ink-50)]"
        style={{ color: "var(--color-terracotta-dark)" }}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m15 18-6-6 6-6" />
        </svg>
      </button>
      <div className="flex flex-col min-w-0 leading-tight">
        <span className="font-serif text-[15px] truncate" style={{ color: "var(--pc-ink-950)" }}>
          {product.name}
        </span>
        <span className="text-xs truncate" style={{ color: "var(--pc-ink-500)" }}>
          {product.categoryName} · {product.supplierName}
        </span>
      </div>
    </div>
  );

  const headerActions = (
    <div className="flex items-center gap-1 shrink-0 flex-wrap">
      <span className="hidden md:flex items-center gap-1.5 text-xs mr-2" style={{ color: "var(--pc-ink-500)" }}>
        <span className="h-1.5 w-1.5 rounded-full" style={{ background: "var(--color-terracotta)" }} />
        {saveStatus === "saving" ? "Saving…" : "Saved"}
      </span>
      {step === "design" && (
        <>
          <button
            type="button"
            onClick={undo}
            disabled={!canUndo}
            aria-label="Undo"
            className="h-8 w-8 rounded-full flex items-center justify-center disabled:opacity-40 transition-colors hover:enabled:bg-[var(--pc-ink-50)]"
            style={{ color: "var(--pc-ink-600)" }}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9 14L4 9l5-5" />
              <path d="M4 9h10a6 6 0 0 1 0 12h-3" />
            </svg>
          </button>
          <button
            type="button"
            onClick={redo}
            disabled={!canRedo}
            aria-label="Redo"
            className="h-8 w-8 rounded-full flex items-center justify-center disabled:opacity-40 transition-colors hover:enabled:bg-[var(--pc-ink-50)]"
            style={{ color: "var(--pc-ink-600)" }}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M15 14l5-5-5-5" />
              <path d="M20 9H10a6 6 0 0 0 0 12h3" />
            </svg>
          </button>
          <KeyboardShortcutsHelp />
          <button
            type="button"
            onClick={() => setShowSaveDraftModal(true)}
            aria-label="Save draft"
            title="Save draft"
            className="h-8 w-8 rounded-full flex items-center justify-center transition-colors hover:bg-[var(--pc-ink-50)]"
            style={{ color: "var(--pc-ink-600)" }}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z" />
              <path d="M17 21v-8H7v8" />
              <path d="M7 3v5h8" />
            </svg>
          </button>
          <button
            type="button"
            onClick={openDraftsModal}
            aria-label="My drafts"
            title="My drafts"
            className="h-8 w-8 rounded-full flex items-center justify-center transition-colors hover:bg-[var(--pc-ink-50)]"
            style={{ color: "var(--pc-ink-600)" }}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
            </svg>
          </button>
          <button
            type="button"
            onClick={() => handleDownloadOutline("svg")}
            disabled={downloadingOutline}
            aria-label="Download vector file"
            title="Download vector file (SVG)"
            className="h-8 w-8 rounded-full flex items-center justify-center transition-colors hover:enabled:bg-[var(--pc-ink-50)] disabled:opacity-40"
            style={{ color: "var(--pc-ink-600)" }}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 3v12" />
              <path d="m7 10 5 5 5-5" />
              <path d="M5 21h14" />
            </svg>
          </button>
        </>
      )}
      <button
        type="button"
        onClick={openPreviewModal}
        disabled={removingBackground}
        aria-label="Preview"
        // "funciona bien con el color WHITE... como que se arregló
        // para un solo color?" — opening Preview while background
        // removal was still running sent the server the RAW,
        // not-yet-keyed-out logo (design.logoPreview only swaps to
        // the processed version once that async call resolves). Its
        // original flat background then rendered as an opaque box,
        // multiply-composited onto the photo — invisible when that
        // box happened to be white (white * anything = unchanged)
        // but a visible dark smear on any other product color.
        // Disabling the button for that one short window removes
        // the race instead of just telling the customer to wait.
        title={removingBackground ? "Removing the logo's background — one moment…" : "Preview"}
        className="h-8 w-8 rounded-full flex items-center justify-center transition-colors hover:enabled:bg-[var(--pc-ink-50)] disabled:opacity-40 disabled:cursor-not-allowed"
        style={{ color: "var(--pc-ink-600)" }}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      </button>
      {active3DGlbUrl && (
        <button
          type="button"
          onClick={open3DViewer}
          aria-label="Ver en 3D"
          title="Ver en 3D"
          className="h-8 w-8 rounded-full flex items-center justify-center transition-colors hover:bg-[var(--pc-ink-50)]"
          style={{ color: "var(--pc-ink-600)" }}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z" />
            <path d="M4 7.5 12 12l8-4.5" />
            <path d="M12 12v9" />
          </svg>
        </button>
      )}
    </div>
  );

  return (
    <div className="mx-auto w-full max-w-[1600px] px-3 md:px-6 py-4 md:py-6 flex-1 flex flex-col min-h-0">
      {showCropModal && cropSourcePreview && (
        <LogoCropModal
          preview={cropSourcePreview}
          onCancel={() => setShowCropModal(false)}
          onConfirm={async (cropped) => {
            const blob = await dataUrlToBlob(cropped);
            setDesign((prev) => ({
              ...prev,
              logoPreview: cropped,
              // Keeps "Remove background" mode changes (handleRemoveWhiteModeChange)
              // reprocessing from this crop going forward instead of silently
              // reverting to the pre-crop original the next time the mode changes.
              logoOriginalPreview: cropped,
              // A PDF/.ai upload's paint mask is pixel-aligned to the
              // UNCROPPED render — cropping shifts/resizes everything it
              // described, so it no longer lines up with anything. Dropping
              // it here just falls back to plain color comparison for this
              // logo going forward (removeLogoBackgroundByMode already
              // guards on a size mismatch too, but the crop can land on a
              // size that still happens to match by coincidence).
              logoPaintMask: null,
              logoFile: new File([blob], prev.logoFile?.name ?? "logo.png", { type: blob.type || "image/png" }),
              elemRotationOffset: cropBakedRotation
                ? { ...prev.elemRotationOffset, logo: 0 }
                : prev.elemRotationOffset,
            }));
            setShowCropModal(false);
          }}
        />
      )}

      {showRecoveryModal && (
        <RecoveryModal
          versions={recoveryVersions}
          zones={product.zones}
          images={product.images}
          variants={product.variants}
          techniques={product.techniques}
          onContinue={handleContinueVersion}
          onStartNew={handleStartNewVersion}
          onClose={handleCloseRecoveryModal}
          onDelete={handleDeleteRecoveryVersion}
        />
      )}

      {showPreviewModal && (
        <PreviewModal photos={previewPhotos} aiRenders={previewAiRenders} onClose={() => setShowPreviewModal(false)} />
      )}

      {show3DViewer && active3DGlbUrl && (
        <div role="dialog" aria-modal="true" aria-label="3D view" className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-3xl h-[80vh] rounded-2xl bg-white overflow-hidden flex flex-col shadow-xl">
            <div className="flex items-center justify-between px-5 py-3 border-b border-line">
              <p className="text-sm font-medium">Drag to rotate</p>
              <div className="flex items-center gap-3">
                {!loading3D && (
                  <>
                    <button type="button" onClick={open3DViewer} className="text-xs text-muted hover:text-dark">
                      Refresh
                    </button>
                    <button
                      type="button"
                      onClick={createShare3D}
                      disabled={sharing3D}
                      className="text-xs text-muted hover:text-dark disabled:opacity-50"
                    >
                      {sharing3D ? "Creating link…" : "Share"}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setShow3DViewer(false);
                    setShare3DUrl(null);
                    setError3DShare(null);
                  }}
                  aria-label="Close"
                  className="h-9 w-9 flex items-center justify-center text-muted hover:text-dark text-lg"
                >
                  ×
                </button>
              </div>
            </div>
            {(share3DUrl || error3DShare) && (
              <div className="flex items-center gap-3 px-5 py-3 border-b border-line bg-cream">
                {error3DShare ? (
                  <p className="text-xs text-red-600">{error3DShare}</p>
                ) : (
                  <>
                    {share3DQrSvg && (
                      <div
                        className="h-14 w-14 shrink-0 bg-white rounded border border-line p-1"
                        dangerouslySetInnerHTML={{ __html: share3DQrSvg }}
                      />
                    )}
                    <div className="flex-1 min-w-0">
                      <p className="text-xs text-muted mb-1">Share this 3D view — scan the QR or send the link</p>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          readOnly
                          value={share3DUrl ?? ""}
                          onFocus={(e) => e.currentTarget.select()}
                          className="flex-1 min-w-0 text-xs px-2 py-1.5 rounded border border-line bg-white truncate"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            if (share3DUrl) navigator.clipboard?.writeText(share3DUrl).catch(() => {});
                          }}
                          className="text-xs px-2.5 py-1.5 rounded border border-line bg-white hover:bg-cream shrink-0"
                        >
                          Copy
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}
            <div className="flex-1 relative bg-white">
              {error3D && (
                <div className="absolute top-2 left-1/2 -translate-x-1/2 z-10 text-xs px-3 py-1.5 rounded-full bg-black/70 text-white">
                  {error3D}
                </div>
              )}
              {loading3D ? (
                <div className="flex items-center justify-center h-full text-sm text-muted">Building your design in 3D…</div>
              ) : (
                <Product3DViewer
                  glbUrl={active3DGlbUrl}
                  activeMeshName={active3DMeshName}
                  otherMeshNames={other3DMeshNames}
                  zoneTextures={zoneTextures3D}
                />
              )}
            </div>
          </div>
        </div>
      )}

      {showDraftsModal && (
        <RecoveryModal
          versions={draftsVersions}
          zones={product.zones}
          images={product.images}
          variants={product.variants}
          techniques={product.techniques}
          onContinue={handleContinueFromDrafts}
          onStartNew={handleStartNewFromDrafts}
          onClose={() => setShowDraftsModal(false)}
          onDelete={handleDeleteDraft}
          title="My Drafts"
          continueLabel="Open"
          startNewLabel="New design"
        />
      )}

      {showSaveDraftModal && (
        <SaveDraftModal saving={savingDraft} onCancel={() => setShowSaveDraftModal(false)} onConfirm={handleSaveDraft} />
      )}

      {product.personalizable ? (
        <div
          ref={editorFrameRef}
          className="flex flex-col overflow-hidden flex-1 min-h-0"
          style={{
            background: "var(--pc-ink-50)",
            borderRadius: 20,
            border: `1px solid var(--pc-border-subtle)`,
            boxShadow: "var(--pc-shadow-sm)",
            // `flex-1` (flex: 1 1 0%) makes the className's flex-basis win
            // over a plain `height` style for sizing along the main axis —
            // `flex: none` overrides all three longhands so the measured
            // height actually takes effect instead of being silently
            // discarded by the flex algorithm.
            ...(editorFrameHeight != null ? { flex: "none", height: editorFrameHeight } : {}),
          }}
        >
          {/* "NECESITO QUE EL NOMBRE DEL ARTICULO BAJE, QUE LAS
              HERRAMIENTAS... BAJEN Y QUE ESE RENGLÓN DESAPAREZCA PARA QUE
              EL PRODUCTO QUEDE MAS GRANDE" — on desktop's design step, this
              row no longer exists at all: nameBlock and headerActions below
              render instead at the top of the left and right columns (see
              the desktop grid further down), and the canvas gets 100% of
              what used to be this bar's height. Mobile (no side columns to
              move them into) and the Confirmation step (no side columns at
              all) keep this bar as the only place those live. */}
          <header
            className={`flex items-center justify-between gap-3 shrink-0 px-4 py-2 ${step === "design" ? "md:hidden" : ""}`}
            style={{ background: "rgba(255,255,255,0.8)", backdropFilter: "blur(20px)", WebkitBackdropFilter: "blur(20px)", borderBottom: "1px solid var(--pc-ink-100)" }}
          >
            {nameBlock}
            {headerActions}
          </header>

          {outlineError && (
            <div className="px-4 py-2 text-xs text-center" style={{ background: "var(--pc-danger)", color: "#fff" }} role="alert">
              {outlineError}
            </div>
          )}

          {step === "design" && (
            <>
              {/* Desktop editor body — iOS redesign layout: rail+panel on
                  the left, stage+bottom row on the right (see
                  design_handoff_product_customizer/README.md). The view
                  tiles, print-area zone picker and price/CTA that used to
                  live in a right-hand "Views" aside now sit in a row
                  under the stage, with the Next button moved out of the
                  page footer to sit there too. */}
              <div className="hidden md:grid grid-cols-[380px_1fr_200px] gap-3 p-3 flex-1 min-h-[560px]">
                <div className="flex flex-col gap-2 min-h-0">
                  <div className="px-1 shrink-0">{nameBlock}</div>
                  <div className="flex gap-3 min-h-0 flex-1">
                    <ToolRail availableTools={availableTools} activeTool={activeTool} onSelectTool={(t) => (t === "layers" || t === "technique" ? setActiveTool(t) : selectElem(t as ElemKey))} />
                    <div
                      className="flex-1 min-w-0 flex flex-col overflow-hidden bg-white"
                      style={{ borderRadius: 20, border: "1px solid var(--pc-border-subtle)", boxShadow: "var(--pc-shadow-sm)" }}
                    >
                      <div className="flex-1 min-h-0 overflow-y-auto p-5">{renderToolPanelContent()}</div>
                    </div>
                  </div>
                </div>

                {/* The product photo now fills this whole column's height —
                    "necesito que el producto quede lo mas grande posible y
                    que todas las tools esten al costado". Everything that
                    used to sit in a row below the canvas (views, print area,
                    zoom/guides/grid, price, Next) moved into the side rail
                    to the right instead of eating into the canvas's height. */}
                <div
                  className="min-h-0 relative flex overflow-hidden bg-white"
                  style={{ borderRadius: 20, border: "1px solid var(--pc-border-subtle)", boxShadow: "var(--pc-shadow-sm)" }}
                >
                  {renderCanvas(false)}
                </div>

                <div className="flex flex-col gap-3 min-h-0 overflow-y-auto">
                  <div className="pb-2" style={{ borderBottom: "1px solid var(--pc-border-subtle)" }}>
                    {headerActions}
                  </div>

                  <div className="flex flex-col gap-2">
                    <span className="text-[10px] font-semibold uppercase tracking-wide" style={{ color: "var(--pc-ink-500)" }}>
                      Views
                    </span>
                    <div className="flex flex-col gap-2">
                      {product.images.map((img, i) => (
                        <button
                          key={img.id}
                          onClick={() => setActiveImage(i)}
                          className="w-full h-16 shrink-0 flex items-center gap-2 text-xs px-2 py-1.5 box-border bg-white"
                          style={{
                            borderRadius: 16,
                            boxShadow: "var(--pc-shadow-xs)",
                            border: `2px solid ${i === activeImage ? "var(--color-terracotta)" : "transparent"}`,
                            color: "var(--pc-ink-700)",
                          }}
                        >
                          <span className="relative h-full aspect-square shrink-0 block">
                            <Image src={variant?.image_url ?? img.url} alt="" fill className="object-contain rounded-[10px]" />
                          </span>
                          <span className="truncate">{i === 0 ? "Front" : `View ${i + 1}`}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {product.zones.length > 1 && (
                    <div className="flex flex-col gap-1">
                      <span className="text-[10px] font-semibold uppercase tracking-wide" style={{ color: "var(--pc-ink-500)" }}>
                        Print area
                      </span>
                      <div className="flex flex-col gap-1">
                        {product.zones.map((z, i) => {
                          const isPrimary = i === 0;
                          const isActive = z.id === activeZoneId;
                          const isIncluded = isPrimary || selectedExtraZoneIds.has(z.id);
                          return (
                            <button
                              key={z.id}
                              type="button"
                              onClick={() => (isPrimary ? switchActiveZone(z.id) : toggleExtraZone(z.id))}
                              className="px-2 py-1 rounded-lg text-[11px] border text-left"
                              style={{
                                borderColor: isActive ? "var(--pc-ink-950)" : isIncluded ? "var(--pc-ink-400)" : "var(--pc-ink-200)",
                                background: isActive ? "var(--pc-ink-100)" : "transparent",
                              }}
                            >
                              {z.label}
                              {!isPrimary && (
                                <span style={{ color: "var(--pc-ink-500)" }} className="ml-1">
                                  {isIncluded ? "✓" : z.extra_price > 0 ? `+${formatUSD(z.extra_price)}` : "+"}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {activeElem &&
                    (() => {
                      const toolbar = renderContextualToolbarFor(activeElem, "vertical");
                      if (!toolbar) return null;
                      return (
                        <div className="flex flex-col gap-2 pt-2" style={{ borderTop: "1px solid var(--pc-border-subtle)" }}>
                          <span className="text-[10px] font-semibold uppercase tracking-wide" style={{ color: "var(--pc-ink-500)" }}>
                            {TOOL_LABELS[activeElem]}
                          </span>
                          {toolbar}
                        </div>
                      );
                    })()}

                  <CanvasControls
                    orientation="vertical"
                    zoomPct={zoomPct}
                    onZoomChange={setZoomManual}
                    onFit={() => setZoomManual(fitZoomPct())}
                    guidesOn={guidesOn}
                    onToggleGuides={() => setGuidesOn((g) => !g)}
                    gridOn={gridOn}
                    onToggleGrid={() => setGridOn((g) => !g)}
                    onReset={() => {
                      setDesign((prev) => ({
                        ...prev,
                        positions: computeDefaultPositions(zone),
                        elemScale: DEFAULT_SCALES,
                        elemRotationOffset: DEFAULT_ROTATIONS,
                      }));
                    }}
                  />

                  <div className="mt-auto flex flex-col items-stretch gap-2">
                    <div className="flex flex-col leading-tight">
                      <span className="font-serif text-[17px]" style={{ color: "var(--pc-ink-950)" }}>
                        {formatUSD(unitPriceWithTechnique)}{" "}
                        <span className="font-sans text-[13px]" style={{ color: "var(--pc-ink-500)" }}>
                          / unit
                        </span>
                      </span>
                      <span className="text-xs" style={{ color: "var(--pc-ink-500)" }}>
                        {quantity} units{technique ? ` · ${technique.technique}` : ""}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => goToStep("confirmation")}
                      disabled={removingBackground}
                      title={removingBackground ? "Removing the logo's background — one moment…" : undefined}
                      className="w-full h-[46px] rounded-full text-sm font-medium bg-terracotta text-cream-light hover:enabled:bg-terracotta-dark transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      Next: Confirmation
                    </button>
                  </div>
                </div>
              </div>

              {/* Mobile editor body (EDIT-02) */}
              <div className="flex md:hidden flex-col">
                <div style={{ height: "50vh" }} className="flex flex-col">
                  {renderCanvas()}
                </div>
                {activeTool && (
                  <div className="border-t border-line max-h-[45vh] overflow-y-auto p-5">{renderToolPanelContent()}</div>
                )}
                <ToolRail orientation="horizontal" availableTools={availableTools} activeTool={activeTool} onSelectTool={(t) => (t === "layers" || t === "technique" ? setActiveTool(t) : selectElem(t as ElemKey))} />
              </div>

              {/* Desktop's Next button moved into the bottom row above,
                  next to the price — this footer is mobile-only now. */}
              <div className="p-4 border-t border-line flex justify-end md:hidden">
                <button
                  type="button"
                  onClick={() => goToStep("confirmation")}
                  disabled={removingBackground}
                  title={removingBackground ? "Removing the logo's background — one moment…" : undefined}
                  className="px-6 py-3 rounded-full bg-terracotta text-cream-light text-sm font-medium hover:enabled:bg-terracotta-dark transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Next: Confirmation
                </button>
              </div>
            </>
          )}

          {step === "confirmation" && (
            <div className="flex flex-col md:flex-row gap-6 p-4 md:p-6">
              {/* Read-only preview only — no editable canvas, no tool
                  rail, nothing logo-related to touch here. "Dejar solo el
                  preview, nada mas. No poder editar nada del logo en esa
                  pantalla." */}
              <div className="md:w-1/2 lg:w-3/5 h-[50vh] md:h-[70vh] flex flex-col">
                <ConfirmationPreview photos={confirmationPreviewPhotos} aiRenders={previewAiRenders} />
              </div>
              <div className="md:w-1/2 lg:w-2/5">
                <ConfirmationStep
                  productName={product.name}
                  productDescription={product.description ?? ""}
                  unitPrice={unitPriceWithTechnique}
                  minOrder={product.minOrder}
                  productionTime={productionTime}
                  selectedVariantLabel={product.variants.length > 1 ? variant?.label : null}
                  quantity={quantity}
                  quantityInput={quantityInput}
                  onChangeQuantityInput={setQuantityInput}
                  onCommitQuantityInput={commitQuantityInput}
                  quantityBelowMinimum={quantityBelowMinimum}
                  quantityErrorId={quantityErrorId}
                  quickQuantities={quickQuantities}
                  popularQty={popularQty}
                  onSelectQuantity={updateQuantity}
                  allowSample={product.allowSample}
                  sampleFee={SAMPLE_FEE}
                  total={total}
                  issues={validationIssues}
                  onFixInDesign={fixInDesign}
                  checklist={{ confirmed: checklistCurrent.confirmed }}
                  onToggleChecklistItem={toggleChecklistItem}
                  technique={technique?.technique ?? null}
                  addingToCart={addingToCart}
                  justAdded={justAdded}
                  addingSample={addingSample}
                  sampleAdded={sampleAdded}
                  onAddToCart={handleAddToCart}
                  onAddSample={handleAddSample}
                />
                {isMerchandise && (
                  <div className="mt-6">
                    <QuoteRequestForm productId={product.id} productName={product.name} plannerId={product.plannerId} defaultQuantity={quantity} />
                  </div>
                )}
                <button onClick={() => router.push(`/store/${product.plannerSlug}/cart`)} className="text-sm text-muted mt-4 hover:text-terracotta">
                  View cart →
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="relative aspect-[4/5] max-w-xl mx-auto rounded-2xl overflow-hidden bg-cream mb-4">
          {displayImage && <Image src={displayImage} alt={product.name} fill className="object-cover" priority />}
        </div>
      )}

      {product.images.length > 1 && !product.personalizable && (
        <div className="flex gap-3 mt-4 justify-center">
          {product.images.map((img, i) => (
            <button key={img.id} onClick={() => setActiveImage(i)} className={`relative h-16 w-16 rounded-lg overflow-hidden border ${i === activeImage ? "border-dark" : "border-line"}`}>
              <Image src={variant?.image_url ?? img.url} alt="" fill className="object-cover" />
            </button>
          ))}
        </div>
      )}

      {/* FLOW-08: kept on the product page, not inside the Design step's
          full-editor surface. */}
      {(!product.personalizable || step !== "design") && (
        <RelatedProductsRail
          products={relatedProducts}
          base={`/store/${product.plannerSlug}`}
          names={design.names}
          date={design.date}
          monogram={design.monogram}
          logoDataUrl={design.logoPreview}
          frame={design.frame}
          textFont={design.textFont}
          elemScale={design.elemScale}
          positions={design.positions}
          elemRotationOffset={design.elemRotationOffset}
          quantity={quantity}
        />
      )}
    </div>
  );

  // Renders whichever tool panel is currently active — a plain function
  // (not extracted to a separate component) so it can freely close over all
  // the design/setDesign/product state above without threading two dozen
  // props through.
  function renderToolPanelContent() {
    if (activeTool === "technique") {
      return (
        <TechniqueToolPanel
          techniques={product.techniques}
          techniqueId={techniqueId}
          onChangeTechnique={setTechniqueId}
          inkColorSlot={inkColorSlot}
        />
      );
    }
    if (activeTool === "layers") {
      return (
        <LayersPanel
          design={design}
          activeElem={activeElem}
          onSelect={(k) => selectElem(k)}
          onReorder={(order) => setDesign((prev) => ({ ...prev, elemOrder: order }))}
          onToggleLock={toggleLock}
          onToggleHide={toggleHide}
        />
      );
    }
    if (activeTool === "names") {
      return (
        <TextToolPanel
          title="Text"
          text={design.names}
          onChangeText={(v) => setDesign((prev) => ({ ...prev, names: v }))}
          textEditable
          font={design.textFont}
          onChangeFont={(id) => setDesign((prev) => ({ ...prev, textFont: id }))}
          sizeCm={nameSizeCm}
          onStepSize={(dir) => stepElemScale("names", dir)}
          style={design.namesStyle}
          onChangeStyle={(style) => setDesign((prev) => ({ ...prev, namesStyle: style }))}
          allowedColors={singleAllowedColor}
          maxChars={zone?.max_chars_per_line ?? 24}
          maxLines={zone?.max_lines ?? 2}
        />
      );
    }
    if (activeTool === "date") {
      return (
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="date-tool-input" className="text-xs uppercase tracking-wide text-muted">
              Date
            </label>
            <input
              id="date-tool-input"
              type="date"
              value={design.date}
              onChange={(e) => setDesign((prev) => ({ ...prev, date: e.target.value }))}
              className="w-full rounded-lg border border-line px-4 py-3 focus:outline-none focus:border-dark"
            />
            <p className="text-xs text-muted">Always printed as {formattedDate || "MM·DD·YYYY"}, regardless of how it&apos;s entered.</p>
          </div>
          {design.date && (
            <TextToolPanel
              title="Date style"
              text={formattedDate}
              textEditable={false}
              font={design.textFont}
              onChangeFont={(id) => setDesign((prev) => ({ ...prev, textFont: id }))}
              sizeCm={dateSizeCm}
              onStepSize={(dir) => stepElemScale("date", dir)}
              style={design.dateStyle}
              onChangeStyle={(style) => setDesign((prev) => ({ ...prev, dateStyle: style }))}
              allowedColors={singleAllowedColor}
            />
          )}
        </div>
      );
    }
    if (activeTool === "monogram") {
      return (
        <IconElementPanel
          title="Monogram"
          options={MONOGRAM_OPTIONS}
          selectedId={design.monogram}
          onSelect={(id) => {
            setDesign((prev) => ({ ...prev, monogram: id }));
            if (id) selectElem("monogram");
          }}
          renderIcon={(id, color) => <svg viewBox="0 0 24 24" width={18} height={18} dangerouslySetInnerHTML={{ __html: monogramSvgInner(id, color) }} />}
          color={design.monogramColor}
          onChangeColor={(hex) => setDesign((prev) => ({ ...prev, monogramColor: hex }))}
          allowedColors={singleAllowedColor}
        />
      );
    }
    if (activeTool === "frame") {
      return (
        <IconElementPanel
          title="Frame"
          options={FRAME_TEMPLATES}
          selectedId={design.frame}
          onSelect={(id) => {
            setDesign((prev) => ({ ...prev, frame: id }));
            if (id) selectElem("frame");
          }}
          renderIcon={(id, color) => <svg viewBox="0 0 200 90" width={52} height={23} dangerouslySetInnerHTML={{ __html: frameSvgInner(id, color) }} />}
          color={design.frameColor}
          onChangeColor={(hex) => setDesign((prev) => ({ ...prev, frameColor: hex }))}
          allowedColors={singleAllowedColor}
        />
      );
    }
    if (activeTool === "logo") {
      return (
        <LogoToolPanel
          preview={design.logoPreview}
          onUpload={handleLogoUpload}
          onReplace={handleLogoReplace}
          onRemove={clearLogo}
          onCrop={openCropModal}
          cropPreparing={cropPreparing}
          removeWhiteMode={design.logoRemoveWhiteMode}
          onChangeRemoveWhiteMode={handleRemoveWhiteModeChange}
          removeWhiteModePreviews={removeWhiteModePreviews}
          isLowRes={logoIsLowRes}
          sizeLabel={sizeLabelWH(logoWidthPx, logoWidthPx)}
          detectedColors={detectedColors}
          processing={removingBackground}
          selectedInkColor={canChooseInkColor ? design.inkColor : null}
          onSelectInkColor={canChooseInkColor ? (hex) => setDesign((prev) => ({ ...prev, inkColor: hex, colorTextInput: hex })) : undefined}
          selectedPantoneHexes={canChooseInkColor ? undefined : design.selectedPantones ?? []}
          onTogglePantone={
            canChooseInkColor
              ? undefined
              : (hex) =>
                  setDesign((prev) => {
                    const current = prev.selectedPantones ?? [];
                    // Compare by matched Pantone code, not raw hex — the
                    // panel now groups detected colors by their shared
                    // Pantone match (#30's "unificar el % de pantone"), so
                    // two different source hexes that both resolve to the
                    // same code must toggle as one entry, not two.
                    const code = nearestPantone(hex)?.code;
                    const exists = code ? current.some((h) => nearestPantone(h)?.code === code) : current.includes(hex);
                    return {
                      ...prev,
                      selectedPantones: exists
                        ? current.filter((h) => (code ? nearestPantone(h)?.code !== code : h !== hex))
                        : [...current, hex],
                    };
                  })
          }
        />
      );
    }
    if (activeTool === "qr") {
      return (
        <QrToolPanel
          url={design.qrUrl}
          onChangeUrl={(url) => {
            setDesign((prev) => ({ ...prev, qrUrl: url }));
            if (url) selectElem("qr");
          }}
          color={effectiveQrColor}
          onChangeColor={(hex) => setDesign((prev) => ({ ...prev, qrColor: hex }))}
        />
      );
    }
    return <p className="text-sm text-muted">Pick a tool from the rail to start editing.</p>;
  }
}

// FLOW-06's "fix in the design" badge — a brief on-canvas marker for the
// element a Review alert pointed at.
function ElementBadge() {
  return (
    <span
      aria-hidden="true"
      className="absolute -top-2.5 -right-2.5 z-30 h-6 w-6 rounded-full bg-terracotta text-cream-light text-xs font-bold flex items-center justify-center border-2 border-white pointer-events-none animate-pulse"
    >
      !
    </span>
  );
}

// Renders text as either plain stacked lines (curve 0 — the original,
// simplest case) or, for a non-zero curve slider, one small SVG per line
// with the text following a quadratic-bezier arc (EDIT-07's curve slider).
function TextLines({
  text,
  fontPx,
  curve,
  lineHeight,
}: {
  text: string;
  fontPx: number;
  curve: number;
  lineHeight: number;
}) {
  const lines = text.split("\n");
  if (curve === 0) {
    return (
      <>
        {lines.map((line, i) => (
          <span key={i} className="relative whitespace-nowrap">
            {line}
          </span>
        ))}
      </>
    );
  }
  const lineHeightPx = fontPx * lineHeight;
  return (
    <>
      {lines.map((line, i) => {
        const width = estimateTextWidth(line, fontPx) * 1.15;
        const height = lineHeightPx * 1.6;
        const pathId = `curve-path-${i}-${fontPx.toFixed(0)}`;
        return (
          <svg key={i} width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="overflow-visible">
            <path id={pathId} d={curveTextPath(curve, width, height)} fill="none" stroke="none" />
            <text fontSize={fontPx} fill="currentColor" style={{ fontFamily: "inherit", fontWeight: "inherit" }}>
              <textPath href={`#${pathId}`} startOffset="50%" textAnchor="middle">
                {line}
              </textPath>
            </text>
          </svg>
        );
      })}
    </>
  );
}

// Direct-manipulation resize/rotate handles shared by every element type: a
// handle at each corner scales uniformly from the center, the handle above
// rotates, both tracked from the element's own on-screen center so they
// work regardless of current rotation. Only rendered while that element is
// selected, so the photo stays clean otherwise.
function AdjustHandles({
  onResizeStart,
  onRotateStart,
  notice,
  expandBy,
}: {
  onResizeStart: (e: React.PointerEvent) => void;
  onRotateStart: (e: React.PointerEvent) => void;
  notice?: string;
  // BUG-04: a decorative frame draws further out than the text element it's
  // wrapped around — without this, the dashed selection outline and handles
  // would trace only the plain text's box.
  expandBy?: { x: number; y: number };
}) {
  const expandX = expandBy?.x ?? 0;
  const expandY = expandBy?.y ?? 0;
  // Was h-5 w-5 (20px), then bumped to h-7 w-7 (28px) for easier grabbing —
  // "achicar a la mitad el tamaño de los tiradores (los 4 círculos rojos)"
  // called that too big on mobile, covering the element itself. Halved
  // back down to 14px (h-3.5 w-3.5); the centering offset (half the handle
  // size) is updated to match, so each handle still centers exactly on its
  // corner.
  const corner =
    "absolute h-3.5 w-3.5 flex items-center justify-center rounded-full bg-white border-2 border-terracotta text-terracotta-dark cursor-nwse-resize touch-none pointer-events-auto";
  const cornerOffset = 7 + expandX;
  const cornerOffsetY = 7 + expandY;
  const rotateOffset = 36 + expandY;
  return (
    <>
      <div className="absolute rounded-sm border border-dashed border-terracotta pointer-events-none" style={{ inset: `${-expandY}px ${-expandX}px` }} />
      <div onPointerDown={onResizeStart} className={corner} style={{ left: -cornerOffset, top: -cornerOffsetY }} aria-label="Resize">
        <svg viewBox="0 0 16 16" width="6" height="6" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 13 L13 3" />
          <path d="M8.5 3 H13 V7.5" />
          <path d="M7.5 13 H3 V8.5" />
        </svg>
      </div>
      <div onPointerDown={onResizeStart} className={corner} style={{ right: -cornerOffset, top: -cornerOffsetY }} aria-label="Resize">
        <svg viewBox="0 0 16 16" width="6" height="6" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 13 L13 3" />
          <path d="M8.5 3 H13 V7.5" />
          <path d="M7.5 13 H3 V8.5" />
        </svg>
      </div>
      <div onPointerDown={onResizeStart} className={corner} style={{ left: -cornerOffset, bottom: -cornerOffsetY }} aria-label="Resize">
        <svg viewBox="0 0 16 16" width="6" height="6" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 13 L13 3" />
          <path d="M8.5 3 H13 V7.5" />
          <path d="M7.5 13 H3 V8.5" />
        </svg>
      </div>
      <div onPointerDown={onResizeStart} className={corner} style={{ right: -cornerOffset, bottom: -cornerOffsetY }} aria-label="Resize">
        <svg viewBox="0 0 16 16" width="6" height="6" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 13 L13 3" />
          <path d="M8.5 3 H13 V7.5" />
          <path d="M7.5 13 H3 V8.5" />
        </svg>
      </div>
      {/* Below the box, not above (Canva's own placement) — the floating
          contextual toolbar is now pinned to the top of the canvas, so a
          rotate handle above the element sat right underneath it. */}
      <div
        onPointerDown={onRotateStart}
        aria-label="Rotate"
        className="absolute left-1/2 h-5 w-5 -translate-x-1/2 flex items-center justify-center rounded-full bg-white border-2 border-terracotta text-terracotta-dark cursor-grab touch-none pointer-events-auto"
        style={{ bottom: -rotateOffset }}
      >
        <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M13 8a5 5 0 1 1-1.7-3.75" />
          <path d="M13 2.2v3.6H9.4" />
        </svg>
      </div>
      {notice && (
        <span role="status" className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-dark text-cream-light text-[11px] px-2.5 py-1 pointer-events-none" style={{ bottom: -rotateOffset - 32 }}>
          {notice}
        </span>
      )}
    </>
  );
}
