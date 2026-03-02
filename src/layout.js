const TRANSFORMERS_CDN = "https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2";
const LAYOUT_MODEL_IDS = [
  // Preferred by user request; may fail in transformers.js if architecture unsupported.
  "Oblix/yolov10m-doclaynet_ONNX_document-layout-analysis",
  // Compatible fallback for transformers.js object-detection pipeline.
  "cmarkea/detr-layout-detection",
  // Secondary fallback.
  "Xenova/detr-resnet-50",
];
const MIN_SCORE = 0.2;

const HEADER_LABELS = new Set(["page-header", "title", "section-header"]);
const GENERIC_TEXT_LABELS = new Set(["text", "list-item"]);

let detectorPromise = null;
let warnedLoadFailure = false;
let lastLayoutError = "";
let activeLayoutModelId = "";

export function getLastLayoutError() {
  return lastLayoutError;
}

export function getActiveLayoutModelId() {
  return activeLayoutModelId;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function toBox(raw, width, height) {
  if (!raw || width <= 0 || height <= 0) return null;

  let x0 = Number(raw.x0 ?? raw.xmin ?? raw.left ?? raw.x ?? 0);
  let y0 = Number(raw.y0 ?? raw.ymin ?? raw.top ?? raw.y ?? 0);
  let x1 = Number(raw.x1 ?? raw.xmax ?? raw.right ?? (x0 + Number(raw.width ?? 0)));
  let y1 = Number(raw.y1 ?? raw.ymax ?? raw.bottom ?? (y0 + Number(raw.height ?? 0)));

  if (![x0, y0, x1, y1].every(Number.isFinite)) return null;

  // Some detectors return normalized coordinates.
  if (Math.max(Math.abs(x0), Math.abs(y0), Math.abs(x1), Math.abs(y1)) <= 1.5) {
    x0 *= width;
    x1 *= width;
    y0 *= height;
    y1 *= height;
  }

  if (x1 < x0) [x0, x1] = [x1, x0];
  if (y1 < y0) [y0, y1] = [y1, y0];

  if (x1 <= x0 || y1 <= y0) return null;
  return { x0, y0, x1, y1 };
}

function shouldRedactLayoutRegion(label, box, pageNumber, width, height) {
  const normalized = String(label || "").toLowerCase();
  if (!normalized) return false;

  const topQuarter = box.y1 <= height * 0.35;
  const topHalf = box.y1 <= height * 0.5;
  const wideRegion = (box.x1 - box.x0) >= width * 0.3;

  if (HEADER_LABELS.has(normalized) && topHalf) return true;
  if (pageNumber === 1 && topQuarter && wideRegion && GENERIC_TEXT_LABELS.has(normalized)) return true;
  return false;
}

function padBox(box, width, height) {
  const w = box.x1 - box.x0;
  const h = box.y1 - box.y0;
  const padX = Math.max(6, Math.round(w * 0.06));
  const padY = Math.max(4, Math.round(h * 0.25));
  return {
    x0: clamp(Math.round(box.x0 - padX), 0, width),
    y0: clamp(Math.round(box.y0 - padY), 0, height),
    x1: clamp(Math.round(box.x1 + padX), 0, width),
    y1: clamp(Math.round(box.y1 + padY), 0, height),
  };
}

function mergeNearbyBoxes(input) {
  const boxes = [...input]
    .filter(Boolean)
    .map((box) => ({
      x0: Number(box.x0),
      y0: Number(box.y0),
      x1: Number(box.x1),
      y1: Number(box.y1),
    }))
    .filter((box) => [box.x0, box.y0, box.x1, box.y1].every(Number.isFinite))
    .filter((box) => box.x1 > box.x0 && box.y1 > box.y0)
    .sort((a, b) => (a.y0 - b.y0) || (a.x0 - b.x0));

  const merged = [];
  for (const box of boxes) {
    const last = merged[merged.length - 1];
    if (!last) {
      merged.push({ ...box });
      continue;
    }

    const sameLine = Math.abs((last.y0 + last.y1) / 2 - (box.y0 + box.y1) / 2) <= 20;
    const intersects = box.x0 <= last.x1 + 16 && box.y0 <= last.y1 + 10 && box.y1 >= last.y0 - 10;
    if (sameLine || intersects) {
      last.x0 = Math.min(last.x0, box.x0);
      last.y0 = Math.min(last.y0, box.y0);
      last.x1 = Math.max(last.x1, box.x1);
      last.y1 = Math.max(last.y1, box.y1);
      continue;
    }

    merged.push({ ...box });
  }

  return merged;
}

async function getLayoutDetector() {
  if (!detectorPromise) {
    detectorPromise = (async () => {
        const transformers = await import(/* @vite-ignore */ TRANSFORMERS_CDN);
      const pipeline = transformers.pipeline || transformers.default?.pipeline;
      if (typeof pipeline !== "function") {
        throw new Error("Transformers pipeline API was not found.");
      }

      let lastErr = null;
      for (const modelId of LAYOUT_MODEL_IDS) {
        try {
          const detector = await pipeline("object-detection", modelId, {
            revision: "main",
          });
          activeLayoutModelId = modelId;
          return detector;
        } catch (err) {
          lastErr = err;
        }
      }

      throw lastErr || new Error("No compatible layout model could be loaded.");
    })();
  }

  try {
    return await detectorPromise;
  } catch (err) {
    // Allow retry on next call if startup failed once.
    detectorPromise = null;
    activeLayoutModelId = "";
    throw err;
  }
}

export function layoutRegionsToRedactionBoxes(regions, { pageNumber = 1, width = 0, height = 0 } = {}) {
  if (!Array.isArray(regions) || regions.length === 0) return [];
  if (width <= 0 || height <= 0) return [];

  const boxes = [];
  for (const region of regions) {
    const label = String(region?.label || "");
    const box = toBox(region?.box, width, height);
    if (!box) continue;
    if (!shouldRedactLayoutRegion(label, box, pageNumber, width, height)) continue;
    boxes.push(padBox(box, width, height));
  }

  return mergeNearbyBoxes(boxes);
}

export async function detectLayoutRegions(canvas, { pageNumber = 1 } = {}) {
  if (!canvas) return [];
  if (pageNumber > 3) return [];

  const width = Number(canvas.width) || 0;
  const height = Number(canvas.height) || 0;
  if (width <= 0 || height <= 0) return [];

  try {
    lastLayoutError = "";
    const detector = await getLayoutDetector();
    const dataUrl = canvas.toDataURL("image/png");
    const predictions = await detector(dataUrl, { threshold: MIN_SCORE });

    if (!Array.isArray(predictions) || predictions.length === 0) {
      return [];
    }

    const regions = [];
    for (const pred of predictions) {
      const score = Number(pred?.score ?? pred?.confidence ?? 0);
      if (!Number.isFinite(score) || score < MIN_SCORE) continue;

      const label = String(pred?.label ?? pred?.class ?? "");
      const box = toBox(pred?.box ?? pred?.bbox ?? pred?.bounding_box, width, height);
      if (!box) continue;

      regions.push({
        label,
        score,
        box: {
          x0: Math.round(box.x0),
          y0: Math.round(box.y0),
          x1: Math.round(box.x1),
          y1: Math.round(box.y1),
        },
      });
    }

    return regions;
  } catch (err) {
    lastLayoutError = String(err?.message || err || "Unknown layout detection error");
    if (!warnedLoadFailure) {
      warnedLoadFailure = true;
      console.warn(`Layout model unavailable (${LAYOUT_MODEL_IDS.join(", ")}):`, err);
    }
    return [];
  }
}

export async function detectLayoutRedactionBoxes(canvas, { pageNumber = 1 } = {}) {
  const regions = await detectLayoutRegions(canvas, { pageNumber });
  return layoutRegionsToRedactionBoxes(regions, {
    pageNumber,
    width: Number(canvas?.width) || 0,
    height: Number(canvas?.height) || 0,
  });
}
