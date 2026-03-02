import { createWorker as createTesseractWorker } from "tesseract.js";
import {
  detectLayoutRegions,
  getActiveLayoutModelId,
  getLastLayoutError,
  layoutRegionsToRedactionBoxes,
} from "./layout.js";
import { detectPiiRedaction } from "./pii-redaction.js";

const PDFJS_CDN = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs";
const PDFJS_WORKER_CDN = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs";
const SCRIBE_BROWSER_PATH = "/node_modules/scribe.js-ocr/scribe.js";
const PDF_SCALE = 1.75;
const MAX_PDF_PAGES = 8;

const LABEL_TOKENS = new Set([
  "name",
  "studentname",
  "uid",
  "uin",
  "ui",
  "id",
  "studentid",
  "studentuid",
  "netid",
  "uicnetid",
  "ruid",
]);
const ID_CARD_LINE_PATTERN = /\b(id\s*card|bruin\s*card|driver'?s?\s*license|passport)\b/i;
const SIGNATURE_LINE_PATTERN = /\b(signature|signed|sign\s+here)\b/i;
const TOP_META_IGNORE_PATTERN = /\b(homework|problem|exam|midterm|final|section|cs\d+|due|gradescope|instructions?)\b/i;
const NAME_LINE_ALLOWED_PATTERN = /^[a-z][a-z'`.-]*$/i;
const NAME_TOKEN_IGNORE_PATTERN =
  /^(homework|homewk|hmwk|problem|exam|midterm|final|section|assignment|solution|solutions|page|name|student|hw|white|paper|report|notes|lecture|example|question|questions|answer|answers)$/i;

let tesseractWorkerPromise = null;
let scribeModulePromise = null;
let pdfjsPromise = null;
const OcrEngine = {
  TESSERACT: "tesseract",
  SCRIBE: "scribe",
};
const VisualMethod = {
  OCR_ONLY: "ocr-only",
  LAYOUT_ONLY: "layout-only",
  HYBRID: "hybrid",
};

function normalizeVisualMethod(value) {
  if (
    value === VisualMethod.OCR_ONLY ||
    value === VisualMethod.LAYOUT_ONLY ||
    value === VisualMethod.HYBRID
  ) {
    return value;
  }
  return VisualMethod.HYBRID;
}

function normalizeOcrEngine(value) {
  if (value === OcrEngine.SCRIBE || value === OcrEngine.TESSERACT) {
    return value;
  }
  return OcrEngine.TESSERACT;
}

function isLikelyText(file) {
  const filename = file.name.toLowerCase();
  return (
    file.type.startsWith("text/") ||
    filename.endsWith(".txt") ||
    filename.endsWith(".csv") ||
    filename.endsWith(".md")
  );
}

function isLikelyImage(file) {
  const filename = file.name.toLowerCase();
  return (
    file.type.startsWith("image/") ||
    filename.endsWith(".png") ||
    filename.endsWith(".jpg") ||
    filename.endsWith(".jpeg") ||
    filename.endsWith(".webp")
  );
}

function isLikelyPdf(file) {
  return file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
}

function normalizeToken(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function getWordBox(word) {
  const box = word?.bbox || word;
  if (!box) return null;

  const x0 = Number(box.x0);
  const y0 = Number(box.y0);
  const x1 = Number(box.x1);
  const y1 = Number(box.y1);

  if (![x0, y0, x1, y1].every(Number.isFinite)) return null;
  if (x1 <= x0 || y1 <= y0) return null;

  return { x0, y0, x1, y1 };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function getSignatureStartX(anchorBox, lineBox, width, pad = 4) {
  const fromAnchor = Math.round((anchorBox?.x1 ?? lineBox.x1) + pad);
  const fromLine = Math.round(lineBox.x0 + Math.max(14, width * 0.03));
  return Math.min(fromAnchor, fromLine);
}

function expandedLabelValueBox(lineBox, width, height, { nameLike = false } = {}) {
  const lineW = Math.max(1, lineBox.x1 - lineBox.x0);
  const lineH = Math.max(1, lineBox.y1 - lineBox.y0);
  const valueStartOffset = nameLike
    ? Math.max(36, Math.round(lineW * 0.2))
    : Math.max(30, Math.round(lineW * 0.18));
  const x0 = clamp(Math.round(lineBox.x0 + valueStartOffset), 0, Math.max(0, width - 2));
  const x1Target = nameLike ? Math.round(width * 0.64) : Math.round(width * 0.7);
  const x1 = clamp(
    Math.max(Math.round(lineBox.x1 + lineW * 0.35), x1Target),
    x0 + 24,
    width
  );
  const y0 = clamp(Math.round(lineBox.y0 - lineH * 0.35), 0, Math.max(0, height - 2));
  const y1 = clamp(Math.round(lineBox.y1 + lineH * 0.45), y0 + 10, height);
  return { x0, y0, x1, y1 };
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

    const sameLine = Math.abs((last.y0 + last.y1) / 2 - (box.y0 + box.y1) / 2) <= 18;
    const touches = box.x0 <= last.x1 + 14;

    if (sameLine && touches) {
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

function isLikelyIdToken(token) {
  const value = String(token || "");
  if (!value) return false;
  if (!/\d/.test(value)) return false;
  return /^[a-z0-9_.-]{4,20}$/.test(value);
}

function isLikelyNetIdFragment(text, token) {
  const raw = String(text || "").trim();
  const normalized = String(token || "");
  if (!raw && !normalized) return false;
  if (normalized.length < 3) return false;
  if (/^(netid|netd|uic|edu|name|student|id)$/i.test(normalized)) return false;
  if (/\d/.test(normalized)) return true;
  if (/@/.test(raw)) return true;
  return /^[a-z][a-z0-9_.-]{2,19}$/i.test(normalized);
}

function looksLikeTopNameLine(text, box, width, height) {
  if (!text || !box || width <= 0 || height <= 0) return false;
  if (box.y1 > height * 0.18) return false;

  const line = String(text || "").trim();
  if (!line || line.length > 30) return false;
  if (TOP_META_IGNORE_PATTERN.test(line)) return false;
  if (/[=<>()[\]{}\\/]/.test(line)) return false;
  if (/\b(max|min|flow|capacity|edge|vertex|proof|lemma)\b/i.test(line)) return false;

  const digitCount = (line.match(/\d/g) || []).length;
  if (digitCount > 1) return false;

  const words = line
    .replace(/[:;,]/g, " ")
    .split(/\s+/)
    .map((word) => word.replace(/[^a-zA-Z'`.-]/g, ""))
    .filter(Boolean);
  if (words.length < 2 || words.length > 4) return false;

  const likelyNameWords = words.filter((word) => NAME_LINE_ALLOWED_PATTERN.test(word) && word.length >= 2);
  if (likelyNameWords.length < 2 || likelyNameWords.length > 3) return false;

  const longWords = likelyNameWords.filter((word) => word.length >= 4);
  if (longWords.length < 2) return false;

  if ((box.x1 - box.x0) > width * 0.45) return false;
  if ((box.y1 - box.y0) > height * 0.06) return false;

  return true;
}

function boxFromWordEntries(entries, width, height, padXRatio = 0.04, padYRatio = 0.18) {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  let x0 = Number.POSITIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let x1 = 0;
  let y1 = 0;

  for (const entry of entries) {
    const box = entry?.box;
    if (!box) continue;
    x0 = Math.min(x0, box.x0);
    y0 = Math.min(y0, box.y0);
    x1 = Math.max(x1, box.x1);
    y1 = Math.max(y1, box.y1);
  }

  if (!Number.isFinite(x0) || !Number.isFinite(y0) || x1 <= x0 || y1 <= y0) return null;

  const w = x1 - x0;
  const h = y1 - y0;
  const padX = Math.max(3, Math.round(w * padXRatio));
  const padY = Math.max(2, Math.round(h * padYRatio));
  return {
    x0: clamp(Math.round(x0 - padX), 0, width),
    y0: clamp(Math.round(y0 - padY), 0, height),
    x1: clamp(Math.round(x1 + padX), 0, width),
    y1: clamp(Math.round(y1 + padY), 0, height),
  };
}

function topNameBoxFromWords(words, width, height) {
  const eligible = (words || []).filter((word) => {
    const raw = String(word?.text || "").trim();
    if (!raw || /\d/.test(raw)) return false;

    const cleaned = raw.replace(/[^a-zA-Z'`.-]/g, "");
    if (!cleaned || cleaned.length < 2) return false;
    if (!NAME_LINE_ALLOWED_PATTERN.test(cleaned)) return false;
    if (NAME_TOKEN_IGNORE_PATTERN.test(cleaned)) return false;
    return Boolean(word?.box);
  });

  if (eligible.length < 2 || eligible.length > 3) return null;

  const tailCount = Math.min(2, eligible.length);
  const tail = eligible.slice(-tailCount);
  const box = boxFromWordEntries(tail, width, height, 0.02, 0.1);
  if (!box) return null;
  if ((box.x1 - box.x0) > width * 0.32) return null;
  return box;
}

function detectSignatureInkBoxes(canvas, words = [], lines = []) {
  const preparedWords = (words || [])
    .map((word) => ({
      token: normalizeToken(word?.text),
      box: getWordBox(word),
    }))
    .filter((entry) => entry.box);

  const signatureLines = (lines || [])
    .map((line) => ({
      text: String(line?.text || ""),
      box: getWordBox(line),
    }))
    .filter((entry) => entry.box && SIGNATURE_LINE_PATTERN.test(entry.text.toLowerCase()));

  if (!signatureLines.length) return [];

  const ctx = canvas.getContext("2d");
  if (!ctx) return [];

  const boxes = [];
  for (const entry of signatureLines) {
    const lineBox = entry.box;
    const lineHeight = Math.max(10, lineBox.y1 - lineBox.y0);
    const labelBox =
      preparedWords.find((word) => {
        if (!word.token?.startsWith("signature")) return false;
        const overlapY =
          Math.min(lineBox.y1, word.box.y1) - Math.max(lineBox.y0, word.box.y0);
        return overlapY > 0 && overlapY >= Math.min(lineHeight, word.box.y1 - word.box.y0) * 0.4;
      })?.box || lineBox;

    const roiX0 = clamp(getSignatureStartX(labelBox, lineBox, canvas.width, 4), 0, canvas.width - 2);
    const roiX1 = clamp(Math.round(canvas.width * 0.88), roiX0 + 10, canvas.width);
    const roiY0 = clamp(Math.round(lineBox.y0 - lineHeight * 2.2), 0, canvas.height - 2);
    const roiY1 = clamp(Math.round(lineBox.y1 + lineHeight * 3.8), roiY0 + 10, canvas.height);

    const roiW = roiX1 - roiX0;
    const roiH = roiY1 - roiY0;
    if (roiW < 16 || roiH < 12) continue;

    const image = ctx.getImageData(roiX0, roiY0, roiW, roiH);
    const { data } = image;
    const rowCounts = new Array(roiH).fill(0);
    const colCounts = new Array(roiW).fill(0);
    const darkMask = new Uint8Array(roiW * roiH);

    for (let y = 0; y < roiH; y += 1) {
      for (let x = 0; x < roiW; x += 1) {
        const idx = (y * roiW + x) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const a = data[idx + 3];
        const dark = a > 0 && r < 190 && g < 190 && b < 190;
        if (!dark) continue;
        rowCounts[y] += 1;
        colCounts[x] += 1;
        darkMask[y * roiW + x] = 1;
      }
    }

    const heavyRowThreshold = Math.round(roiW * 0.8);
    const eligibleRows = new Array(roiH).fill(false);
    for (let y = 0; y < roiH; y += 1) {
      eligibleRows[y] = rowCounts[y] > 1 && rowCounts[y] < heavyRowThreshold;
    }

    let minX = roiW;
    let maxX = -1;
    let minY = roiH;
    let maxY = -1;
    for (let y = 0; y < roiH; y += 1) {
      if (!eligibleRows[y]) continue;
      for (let x = 0; x < roiW; x += 1) {
        if (!darkMask[y * roiW + x]) continue;
        if (colCounts[x] < 1) continue;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }

    if (maxX < minX || maxY < minY) continue;

    const spanX = maxX - minX + 1;
    const spanY = maxY - minY + 1;
    if (spanX < 18 || spanY < 8) continue;

    boxes.push({
      x0: clamp(roiX0 + minX - 3, 0, canvas.width),
      y0: clamp(roiY0 + minY - 3, 0, canvas.height),
      x1: clamp(roiX0 + maxX + 4, 0, canvas.width),
      y1: clamp(roiY0 + maxY + 4, 0, canvas.height),
    });
  }

  return boxes;
}

function collectSensitiveBoxes(words, lines = [], options = {}) {
  const width = Number(options.width) || 0;
  const height = Number(options.height) || 0;
  const pageNumber = Number(options.pageNumber) || 0;

  const prepared = words
    .map((word, idx) => {
      const box = getWordBox(word);
      if (!box) return null;

      const lineKey =
        word.line_num != null
          ? `${word.block_num || 0}-${word.par_num || 0}-${word.line_num}`
          : `${Math.round(box.y0 / 18)}`;

      return {
        idx,
        text: String(word.text || ""),
        token: normalizeToken(word.text),
        lineKey,
        box,
      };
    })
    .filter(Boolean);

  const lineBuckets = new Map();
  for (const word of prepared) {
    if (!lineBuckets.has(word.lineKey)) lineBuckets.set(word.lineKey, []);
    lineBuckets.get(word.lineKey).push(word);
  }
  const signatureLabelWords = prepared.filter((word) => word.token?.startsWith("signature"));
  const bucketEntries = [...lineBuckets.values()].map((wordsInLine) => {
    const sorted = [...wordsInLine].sort((a, b) => a.box.x0 - b.box.x0);
    const lineBox = sorted.reduce(
      (acc, word) => ({
        x0: Math.min(acc.x0, word.box.x0),
        y0: Math.min(acc.y0, word.box.y0),
        x1: Math.max(acc.x1, word.box.x1),
        y1: Math.max(acc.y1, word.box.y1),
      }),
      { x0: Number.POSITIVE_INFINITY, y0: Number.POSITIVE_INFINITY, x1: 0, y1: 0 }
    );
    return { words: sorted, lineBox };
  });
  const lineEntries = (lines || [])
    .map((line) => ({
      text: String(line?.text || ""),
      box: getWordBox(line),
    }))
    .filter((entry) => entry.box);

  const boxes = [];

  for (const wordsInLine of lineBuckets.values()) {
    wordsInLine.sort((a, b) => a.box.x0 - b.box.x0);

    for (let i = 0; i < wordsInLine.length; i += 1) {
      const current = wordsInLine[i];
      const token = current.token;

      if (!token) continue;

      if (/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(String(current.text || "").trim())) {
        boxes.push(current.box);
      }

      const next = wordsInLine[i + 1];
      const isStudentIdLabel =
        token === "student" && next && (next.token === "id" || next.token === "uid" || next.token === "name");
      const isNetIdLabel =
        token === "netid" ||
        token === "netd" ||
        token.startsWith("net") ||
        token === "uicnetid" ||
        token === "ruid" ||
        (token === "uic" && next && next.token.startsWith("net"));
      const isSignatureLabel = token.startsWith("signature");
      const isSimpleLabel = LABEL_TOKENS.has(token);
      const isIdLabel =
        token === "uid" ||
        token === "uin" ||
        token === "ui" ||
        token === "id" ||
        token === "studentid" ||
        token === "studentuid" ||
        token === "ruid" ||
        isStudentIdLabel ||
        isNetIdLabel;

      if (!isSimpleLabel && !isStudentIdLabel && !isNetIdLabel && !isSignatureLabel) {
        continue;
      }

      const start = (isStudentIdLabel || isNetIdLabel) ? i + 2 : i + 1;
      const maxWords = (isStudentIdLabel || isNetIdLabel) ? 6 : isSignatureLabel ? 8 : 4;

      for (let j = start; j < wordsInLine.length && j < start + maxWords; j += 1) {
        const candidate = wordsInLine[j];
        if (!candidate.token) continue;
        if (isNetIdLabel) {
          if (!isLikelyNetIdFragment(candidate.text, candidate.token)) continue;
        } else if (isIdLabel && !isLikelyIdToken(candidate.token)) {
          continue;
        }
        boxes.push(candidate.box);
      }

      if (isSignatureLabel && width > 0 && height > 0) {
        const lineHeight = Math.max(10, current.box.y1 - current.box.y0);
        const sigFieldX0 = clamp(getSignatureStartX(current.box, current.box, width, 4), 0, width - 2);
        const sigFieldX1 = clamp(
          Math.round(sigFieldX0 + width * 0.38),
          sigFieldX0 + 40,
          Math.round(width * 0.9)
        );
        const sigFieldY0 = clamp(Math.round(current.box.y0 - lineHeight * 2.0), 0, height - 2);
        const sigFieldY1 = clamp(Math.round(current.box.y1 + lineHeight * 2.2), sigFieldY0 + 12, height);
        boxes.push({
          x0: sigFieldX0,
          y0: sigFieldY0,
          x1: sigFieldX1,
          y1: sigFieldY1,
        });
        boxes.push({
          x0: clamp(Math.round(current.box.x0 + lineHeight * 0.4), 0, width - 2),
          y0: sigFieldY0,
          x1: clamp(Math.round(sigFieldX0 + lineHeight * 2.2), sigFieldX0 + 12, width),
          y1: sigFieldY1,
        });
      }
    }
  }

  for (const entry of lineEntries) {
    const lineText = String(entry.text || "").trim().toLowerCase();
    const lineBox = entry.box;

    const isNameLikeLabelLine = /^(name|student\s*name|student)\b/.test(lineText);
    const isIdLikeLabelLine =
      /^(uid|uin|ui|id|student\s*(id|uid)|netid|netd|uic\s*neti?d|ruid)\b/.test(lineText);
    const isLabelLine = isNameLikeLabelLine || isIdLikeLabelLine;
    const isSignatureLine = SIGNATURE_LINE_PATTERN.test(lineText);
    const isIdCardLine = ID_CARD_LINE_PATTERN.test(lineText);

    if (isLabelLine) {
      boxes.push({ ...lineBox });
      if (width > 0 && height > 0) {
        boxes.push(expandedLabelValueBox(lineBox, width, height, { nameLike: isNameLikeLabelLine }));
      }
    }

    if (isSignatureLine && width > 0 && height > 0) {
      const lineHeight = Math.max(10, lineBox.y1 - lineBox.y0);
      const signatureAnchor =
        signatureLabelWords.find((word) => {
          const overlapY =
            Math.min(lineBox.y1, word.box.y1) - Math.max(lineBox.y0, word.box.y0);
          return overlapY > 0 && overlapY >= Math.min(lineHeight, word.box.y1 - word.box.y0) * 0.4;
        })?.box || lineBox;
      const sigFieldX0 = clamp(getSignatureStartX(signatureAnchor, lineBox, width, 4), 0, width - 2);
      const sigFieldX1 = clamp(
        Math.round(sigFieldX0 + width * 0.42),
        sigFieldX0 + 40,
        Math.round(width * 0.9)
      );
      const sigFieldY0 = clamp(Math.round(lineBox.y0 - lineHeight * 2.2), 0, height - 2);
      const sigFieldY1 = clamp(Math.round(lineBox.y1 + lineHeight * 2.6), sigFieldY0 + 12, height);

      boxes.push({
        x0: sigFieldX0,
        y0: sigFieldY0,
        x1: sigFieldX1,
        y1: sigFieldY1,
      });
      boxes.push({
        x0: clamp(Math.round(lineBox.x0 + lineHeight * 0.4), 0, width - 2),
        y0: sigFieldY0,
        x1: clamp(Math.round(sigFieldX0 + lineHeight * 2.2), sigFieldX0 + 12, width),
        y1: sigFieldY1,
      });
    }

    if (isIdCardLine && width > 0 && height > 0) {
      const cx = (lineBox.x0 + lineBox.x1) / 2;
      const cy = (lineBox.y0 + lineBox.y1) / 2;
      const cardWidth = Math.max(Math.round(width * 0.5), 260);
      const cardHeight = Math.max(Math.round(height * 0.28), 180);
      const x0 = clamp(Math.round(cx - cardWidth * 0.45), 0, Math.max(0, width - cardWidth));
      const y0 = clamp(Math.round(cy - cardHeight * 0.45), 0, Math.max(0, height - cardHeight));

      boxes.push({
        x0,
        y0,
        x1: clamp(x0 + cardWidth, x0 + 20, width),
        y1: clamp(y0 + cardHeight, y0 + 20, height),
      });
    }
  }

  if (pageNumber === 1 && width > 0 && height > 0) {
    // Keep unlabeled name-line fallback conservative: choose only one strongest top-line candidate.
    const topNameCandidates = [];
    for (const bucket of bucketEntries) {
      const lineText = bucket.words.map((word) => String(word.text || "")).join(" ").trim();
      if (!looksLikeTopNameLine(lineText, bucket.lineBox, width, height)) continue;
      const candidateBox = topNameBoxFromWords(bucket.words, width, height);
      if (!candidateBox) continue;
      const score =
        (candidateBox.x1 - candidateBox.x0) +
        Math.max(0, Math.round(height * 0.2 - candidateBox.y0));
      topNameCandidates.push({ box: candidateBox, score });
    }
    if (topNameCandidates.length > 0) {
      topNameCandidates.sort((a, b) => b.score - a.score);
      const best = topNameCandidates[0].box;
      boxes.push({ ...best });
    }
  }

  const pageText = String(lineEntries.map((line) => line?.text || "").join(" ")).toLowerCase();
  const likelyIdCardPage = pageNumber === 1 && ID_CARD_LINE_PATTERN.test(pageText);

  if (likelyIdCardPage && width > 0 && height > 0) {
    boxes.push({
      x0: Math.round(width * 0.05),
      y0: Math.round(height * 0.07),
      x1: Math.round(width * 0.9),
      y1: Math.round(height * 0.48),
    });
  }

  return mergeNearbyBoxes(boxes);
}

function drawRedactions(baseCanvas, boxes) {
  const canvas = document.createElement("canvas");
  canvas.width = baseCanvas.width;
  canvas.height = baseCanvas.height;

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Could not build redaction canvas context.");
  }

  ctx.drawImage(baseCanvas, 0, 0);
  ctx.fillStyle = "#000";

  for (const box of boxes) {
    const width = Math.max(1, box.x1 - box.x0);
    const height = Math.max(1, box.y1 - box.y0);
    ctx.fillRect(box.x0, box.y0, width, height);
  }

  return canvas;
}

function drawLayoutDebugOverlay(baseCanvas, detections = [], redactionBoxes = []) {
  const canvas = document.createElement("canvas");
  canvas.width = baseCanvas.width;
  canvas.height = baseCanvas.height;

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return baseCanvas;
  }

  ctx.drawImage(baseCanvas, 0, 0);

  // Raw layout detections (orange outline)
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#ff8c00";
  for (const detection of detections) {
    const box = detection?.box;
    if (!box) continue;
    const w = Math.max(1, Number(box.x1) - Number(box.x0));
    const h = Math.max(1, Number(box.y1) - Number(box.y0));
    if (!Number.isFinite(w) || !Number.isFinite(h)) continue;
    ctx.strokeRect(Number(box.x0), Number(box.y0), w, h);
  }

  // Layout redaction candidates after filtering (green thicker outline)
  ctx.lineWidth = 3;
  ctx.strokeStyle = "#00a651";
  for (const box of redactionBoxes) {
    const w = Math.max(1, Number(box.x1) - Number(box.x0));
    const h = Math.max(1, Number(box.y1) - Number(box.y0));
    if (!Number.isFinite(w) || !Number.isFinite(h)) continue;
    ctx.strokeRect(Number(box.x0), Number(box.y0), w, h);
  }

  return canvas;
}

function fallbackBoxesFromText(text, width, height) {
  const normalized = String(text || "").toLowerCase();
  const likelyHeaderPII =
    /\bname\b/.test(normalized) ||
    /\buid\b/.test(normalized) ||
    /\buin\b/.test(normalized) ||
    /\bstudent\s*uid\b/.test(normalized) ||
    /\bstudent\s*id\b/.test(normalized) ||
    /\bui\b/.test(normalized);

  if (!likelyHeaderPII) return [];

  const boxHeight = Math.max(24, Math.round(height * 0.03));
  const boxes = [
    { x0: Math.round(width * 0.08), y0: Math.round(height * 0.14), x1: Math.round(width * 0.55), y1: Math.round(height * 0.14) + boxHeight },
    { x0: Math.round(width * 0.08), y0: Math.round(height * 0.18), x1: Math.round(width * 0.62), y1: Math.round(height * 0.18) + boxHeight },
  ];

  if (SIGNATURE_LINE_PATTERN.test(normalized)) {
    boxes.push({
      x0: Math.round(width * 0.32),
      y0: Math.round(height * 0.62),
      x1: Math.round(width * 0.86),
      y1: Math.round(height * 0.7),
    });
  }

  if (ID_CARD_LINE_PATTERN.test(normalized)) {
    boxes.push({
      x0: Math.round(width * 0.05),
      y0: Math.round(height * 0.08),
      x1: Math.round(width * 0.9),
      y1: Math.round(height * 0.48),
    });
  }

  return mergeNearbyBoxes(boxes);
}

function detectIdCardImageBox(canvas) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const width = canvas.width;
  const height = canvas.height;
  const image = ctx.getImageData(0, 0, width, height);
  const { data } = image;

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let colorfulCount = 0;

  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const a = data[idx + 3];
      if (a < 10) continue;

      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const spread = max - min;
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      const isColorful = spread > 24 && luma < 245;
      if (!isColorful) continue;

      colorfulCount += 1;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }

  if (colorfulCount < 90 || maxX < minX || maxY < minY) return null;

  const rawW = maxX - minX + 1;
  const rawH = maxY - minY + 1;
  if (rawW < 40 || rawH < 24) return null;

  return {
    x0: clamp(minX - 10, 0, width),
    y0: clamp(minY - 10, 0, height),
    x1: clamp(maxX + 12, 0, width),
    y1: clamp(maxY + 12, 0, height),
  };
}

function fallbackBoxesForImageOnlyPage(pageNumber, text, canvas) {
  if (pageNumber !== 1) return [];

  const cardBox = detectIdCardImageBox(canvas);
  if (cardBox) return [cardBox];

  if (String(text || "").trim().length > 20) return [];
  return [];
}

async function canvasToBlob(canvas, type = "image/png") {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("Failed to convert canvas to blob."));
        return;
      }
      resolve(blob);
    }, type);
  });
}

async function getTesseractWorker() {
  if (!tesseractWorkerPromise) {
    tesseractWorkerPromise = (async () => {
      if (typeof createTesseractWorker !== "function") {
        throw new Error("Installed tesseract.js package did not expose createWorker.");
      }

      return createTesseractWorker("eng");
    })();
  }

  return tesseractWorkerPromise;
}

async function getScribeModule() {
  if (!scribeModulePromise) {
    scribeModulePromise = (async () => {
      let imported;
      try {
        imported = await import(/* @vite-ignore */ SCRIBE_BROWSER_PATH);
      } catch (error) {
        throw new Error(
          "Scribe.js OCR is not installed. Run `npm install scribe.js-ocr`, then retry."
        );
      }
      const scribe = imported?.default || imported;
      if (!scribe || typeof scribe.extractText !== "function") {
        throw new Error("Installed scribe.js-ocr package did not expose extractText.");
      }
      return scribe;
    })();
  }

  return scribeModulePromise;
}

async function getPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
    const pdfjs = await import(/* @vite-ignore */ PDFJS_CDN);
      pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_CDN;
      return pdfjs;
    })();
  }

  return pdfjsPromise;
}

function copyBox(box) {
  if (!box) return box;
  const x0 = Number(box.x0);
  const y0 = Number(box.y0);
  const x1 = Number(box.x1);
  const y1 = Number(box.y1);
  if (![x0, y0, x1, y1].every(Number.isFinite)) return box;
  return { ...box, x0, y0, x1, y1 };
}

function scaleBox(box, scaleX, scaleY) {
  if (!box) return box;
  return {
    ...box,
    x0: Math.round(Number(box.x0) * scaleX),
    y0: Math.round(Number(box.y0) * scaleY),
    x1: Math.round(Number(box.x1) * scaleX),
    y1: Math.round(Number(box.y1) * scaleY),
  };
}

function remapOcrOutputToCanvas(output, scaleX, scaleY) {
  const mapEntry = (entry) => {
    if (!entry) return entry;
    const bbox = copyBox(entry.bbox);
    return bbox ? { ...entry, bbox: scaleBox(bbox, scaleX, scaleY) } : { ...entry };
  };

  return {
    text: output?.text || "",
    words: Array.isArray(output?.words) ? output.words.map(mapEntry) : [],
    lines: Array.isArray(output?.lines) ? output.lines.map(mapEntry) : [],
  };
}

function scoreOcrOutput(output) {
  const words = Array.isArray(output?.words) ? output.words : [];
  const text = String(output?.text || "");
  const usefulWords = words.filter((word) => {
    const raw = String(word?.text || "").trim();
    if (raw.length < 2 || raw.length > 32) return false;
    if (/[_=~]{3,}/.test(raw)) return false;
    return /[A-Za-z0-9]/.test(raw);
  });
  const alphaNumChars = (text.match(/[A-Za-z0-9]/g) || []).length;
  const symbolNoise = (text.match(/[^A-Za-z0-9\s.,:;'"@()/-]/g) || []).length;
  const longWords = usefulWords.filter((word) => String(word?.text || "").trim().length >= 4).length;
  const labeledHits = (text.match(/\b(name|student|uid|uin|id|email|signature|signed)\b/gi) || []).length;

  return (
    usefulWords.length * 10 +
    longWords * 6 +
    alphaNumChars -
    symbolNoise * 2 +
    labeledHits * 18
  );
}

function createOcrVariantCanvas(sourceCanvas, mode = "contrast") {
  const srcWidth = Number(sourceCanvas?.width) || 0;
  const srcHeight = Number(sourceCanvas?.height) || 0;
  if (srcWidth <= 0 || srcHeight <= 0) return null;

  const maxDimension = Math.max(srcWidth, srcHeight);
  const scale = maxDimension < 1400 ? 2 : maxDimension < 2200 ? 1.5 : 1;
  const width = Math.max(1, Math.round(srcWidth * scale));
  const height = Math.max(1, Math.round(srcHeight * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
  if (!ctx) return null;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(sourceCanvas, 0, 0, width, height);

  const imageData = ctx.getImageData(0, 0, width, height);
  const { data } = imageData;
  const histogram = new Uint32Array(256);

  for (let i = 0; i < data.length; i += 4) {
    const gray = Math.round(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114);
    histogram[gray] += 1;
  }

  const totalPixels = width * height;
  const lowTarget = Math.round(totalPixels * 0.02);
  const highTarget = Math.round(totalPixels * 0.98);
  let low = 0;
  let high = 255;
  let running = 0;

  for (let i = 0; i < 256; i += 1) {
    running += histogram[i];
    if (running >= lowTarget) {
      low = i;
      break;
    }
  }

  running = 0;
  for (let i = 0; i < 256; i += 1) {
    running += histogram[i];
    if (running >= highTarget) {
      high = i;
      break;
    }
  }

  if (high <= low) {
    low = 0;
    high = 255;
  }

  let darkSum = 0;
  let darkCount = 0;
  for (let i = 0; i < 128; i += 1) {
    darkSum += histogram[i] * i;
    darkCount += histogram[i];
  }
  const darkMean = darkCount > 0 ? darkSum / darkCount : 92;
  const threshold = clamp(Math.round((low + high) / 2 - 18 + (96 - darkMean) * 0.2), 90, 190);

  for (let i = 0; i < data.length; i += 4) {
    const gray = Math.round(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114);
    let normalized = Math.round(((gray - low) / Math.max(1, high - low)) * 255);
    normalized = clamp(normalized, 0, 255);

    if (mode === "binary") {
      normalized = normalized < threshold ? 0 : 255;
    } else {
      if (normalized < threshold) {
        normalized = Math.max(0, Math.round(normalized * 0.45));
      } else {
        normalized = Math.min(255, Math.round(220 + (normalized - threshold) * 0.35));
      }
    }

    data[i] = normalized;
    data[i + 1] = normalized;
    data[i + 2] = normalized;
    data[i + 3] = 255;
  }

  ctx.putImageData(imageData, 0, 0);
  return {
    canvas,
    scaleX: srcWidth / width,
    scaleY: srcHeight / height,
  };
}

async function recognizeFromBlob(blob) {
  const worker = await getTesseractWorker();
  const output = await worker.recognize(blob);
  return {
    text: output?.data?.text || "",
    words: output?.data?.words || [],
    lines: output?.data?.lines || [],
  };
}

function normalizeScribeEntries(entries) {
  if (!Array.isArray(entries)) return [];
  return entries
    .map((entry) => {
      const bbox = entry?.bbox || entry?.box || entry?.rect || null;
      const x0 = Number(bbox?.x0 ?? bbox?.left ?? bbox?.x ?? bbox?.x1 ?? NaN);
      const y0 = Number(bbox?.y0 ?? bbox?.top ?? bbox?.y ?? bbox?.y1 ?? NaN);
      const derivedX1 =
        bbox?.x1 ??
        bbox?.right ??
        (Number.isFinite(x0) && Number.isFinite(Number(bbox?.width)) ? x0 + Number(bbox.width) : NaN);
      const derivedY1 =
        bbox?.y1 ??
        bbox?.bottom ??
        (Number.isFinite(y0) && Number.isFinite(Number(bbox?.height)) ? y0 + Number(bbox.height) : NaN);
      const x1 = Number(derivedX1);
      const y1 = Number(derivedY1);
      const text = String(entry?.text ?? entry?.value ?? entry?.word ?? "").trim();
      if (!text) return null;
      if (![x0, y0, x1, y1].every(Number.isFinite) || x1 <= x0 || y1 <= y0) {
        return { text };
      }
      return {
        text,
        bbox: { x0, y0, x1, y1 },
        line_num: entry?.line_num ?? entry?.lineNum ?? null,
        par_num: entry?.par_num ?? entry?.parNum ?? null,
        block_num: entry?.block_num ?? entry?.blockNum ?? null,
      };
    })
    .filter(Boolean);
}

function parseHocrTitleBox(title) {
  const match = String(title || "").match(/\bbbox\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/i);
  if (!match) return null;
  const x0 = Number(match[1]);
  const y0 = Number(match[2]);
  const x1 = Number(match[3]);
  const y1 = Number(match[4]);
  if (![x0, y0, x1, y1].every(Number.isFinite) || x1 <= x0 || y1 <= y0) return null;
  return { x0, y0, x1, y1 };
}

function parseScribeHocr(hocrString) {
  const raw = String(hocrString || "").trim();
  if (!raw) {
    return { text: "", words: [], lines: [] };
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(raw, "text/html");
  const lineNodes = [...doc.querySelectorAll(".ocr_line")];
  const wordNodes = [...doc.querySelectorAll(".ocrx_word")];

  const lines = lineNodes
    .map((node, index) => {
      const bbox = parseHocrTitleBox(node.getAttribute("title"));
      const text = String(node.textContent || "").replace(/\s+/g, " ").trim();
      if (!bbox || !text) return null;
      return {
        text,
        bbox,
        line_num: index + 1,
        par_num: 1,
        block_num: 1,
      };
    })
    .filter(Boolean);

  const words = wordNodes
    .map((node) => {
      const bbox = parseHocrTitleBox(node.getAttribute("title"));
      const text = String(node.textContent || "").replace(/\s+/g, " ").trim();
      if (!bbox || !text) return null;
      const lineNode = node.closest(".ocr_line");
      const lineIndex = lineNode ? lineNodes.indexOf(lineNode) : -1;
      return {
        text,
        bbox,
        line_num: lineIndex >= 0 ? lineIndex + 1 : null,
        par_num: 1,
        block_num: 1,
      };
    })
    .filter(Boolean);

  const text = String(doc.body?.textContent || "").replace(/\s+/g, " ").trim();
  return { text, words, lines };
}

async function recognizeFromBlobWithScribe(blob, fileName = "page.png") {
  const scribe = await getScribeModule();
  const file = new File([blob], fileName, { type: blob.type || "image/png" });
  await scribe.init({ ocr: true, font: true });
  await scribe.importFiles([file]);
  await scribe.recognize({ langs: ["eng"] });

  const [text, hocr] = await Promise.all([
    scribe.exportData("txt"),
    scribe.exportData("hocr"),
  ]);

  const parsed = parseScribeHocr(hocr);

  // Clear document state between variant runs so each pass starts cleanly.
  await scribe.clear();

  return {
    text: String(text || parsed.text || "").trim(),
    words: parsed.words,
    lines: parsed.lines,
  };
}

async function recognizeBestFromCanvas(canvas, options = {}) {
  const ocrEngine = normalizeOcrEngine(options.ocrEngine);
  const sourceName = String(options.fileName || "page.png");
  const variants = [{ kind: "original", canvas, scaleX: 1, scaleY: 1 }];
  const contrastVariant = createOcrVariantCanvas(canvas, "contrast");
  if (contrastVariant) variants.push({ kind: "contrast", ...contrastVariant });
  const binaryVariant = createOcrVariantCanvas(canvas, "binary");
  if (binaryVariant) variants.push({ kind: "binary", ...binaryVariant });

  let best = null;

  for (const variant of variants) {
    const blob = await canvasToBlob(variant.canvas);
    const rawOutput =
      ocrEngine === OcrEngine.SCRIBE
        ? await recognizeFromBlobWithScribe(blob, sourceName.replace(/\.[^.]+$/, `-${variant.kind}.png`))
        : await recognizeFromBlob(blob);
    const output =
      variant.scaleX === 1 && variant.scaleY === 1
        ? rawOutput
        : remapOcrOutputToCanvas(rawOutput, variant.scaleX, variant.scaleY);
    const score = scoreOcrOutput(output);

    if (!best || score > best.score) {
      best = { score, kind: variant.kind, output };
    }
  }

  return best?.output || { text: "", words: [], lines: [] };
}

async function buildVisualPageFromCanvas(canvas, pageNumber, options = {}) {
  const visualMethod = normalizeVisualMethod(options.visualMethod);
  const useOcrBoxes = visualMethod !== VisualMethod.LAYOUT_ONLY;
  const useLayoutBoxes = visualMethod !== VisualMethod.OCR_ONLY;
  const ocr = await recognizeBestFromCanvas(canvas, options);
  let redactionBoxes = [];
  let piiDetections = [];
  let layoutDetections = [];
  let layoutRedactionBoxes = [];
  let layoutError = "";
  let layoutModelId = "";
  let layoutFallbackUsed = false;

  if (useOcrBoxes) {
    const pii = detectPiiRedaction(canvas, ocr, { pageNumber });
    redactionBoxes = pii.boxes;
    piiDetections = pii.detections;
  }

  if (useLayoutBoxes) {
    layoutDetections = await detectLayoutRegions(canvas, { pageNumber });
    layoutModelId = getActiveLayoutModelId();
    layoutError = getLastLayoutError();
    layoutRedactionBoxes = layoutRegionsToRedactionBoxes(layoutDetections, {
      pageNumber,
      width: canvas.width,
      height: canvas.height,
    });
    if (layoutRedactionBoxes.length > 0) {
      redactionBoxes = mergeNearbyBoxes([...redactionBoxes, ...layoutRedactionBoxes]);
    }

    // Layout-only should remain pure layout-only. Hybrid already merges in OCR PII boxes above.
  }

  if (useOcrBoxes && redactionBoxes.length === 0) {
    const fallbackIdCard = fallbackBoxesForImageOnlyPage(pageNumber, ocr.text, canvas);
    if (fallbackIdCard.length > 0) {
      redactionBoxes = mergeNearbyBoxes([...redactionBoxes, ...fallbackIdCard]);
      piiDetections = [
        ...piiDetections,
        ...fallbackIdCard.map((box) => ({ type: "imageIdCard", box })),
      ];
    }
  }
  const redactedCanvas = drawRedactions(canvas, redactionBoxes);
  const debugDetections = layoutDetections.length > 0 ? layoutDetections : piiDetections;
  const debugBoxes = layoutRedactionBoxes.length > 0 ? layoutRedactionBoxes : redactionBoxes;
  const layoutDebugCanvas = drawLayoutDebugOverlay(canvas, debugDetections, debugBoxes);

  return {
    pageNumber,
    width: canvas.width,
    height: canvas.height,
    text: ocr.text.trim(),
    originalDataUrl: canvas.toDataURL("image/png"),
    layoutDebugDataUrl: layoutDebugCanvas.toDataURL("image/png"),
    redactedDataUrl: redactedCanvas.toDataURL("image/png"),
    redactionBoxes: redactionBoxes.map((box) => ({
      x0: Number(box.x0),
      y0: Number(box.y0),
      x1: Number(box.x1),
      y1: Number(box.y1),
    })),
    redactionBoxCount: redactionBoxes.length,
    layoutDetectionCount: layoutDetections.length,
    layoutRedactionBoxCount: layoutRedactionBoxes.length,
    piiDetectionCount: piiDetections.length,
    layoutError,
    layoutModelId,
    layoutFallbackUsed,
    layoutDetections,
    piiDetections,
  };
}

async function imageToDocument(file, options = {}) {
  options.onProgress?.({
    value: 0,
    completedPages: 0,
    totalPages: 1,
    label: "Preparing image",
  });
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;

  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) {
    throw new Error("Could not initialize image rendering context.");
  }

  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();

  const page = await buildVisualPageFromCanvas(canvas, 1, options);

  options.onProgress?.({
    value: 1,
    completedPages: 1,
    totalPages: 1,
    label: "Image complete",
  });

  return {
    text: `[Page 1] ${page.text}`,
    visualPages: [page],
  };
}

async function pdfToDocument(file, options = {}) {
  const pdfjs = await getPdfJs();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjs.getDocument({ data: bytes });
  const doc = await loadingTask.promise;

  const pages = [];
  const pagesToProcess = Math.min(doc.numPages, MAX_PDF_PAGES);
  options.onProgress?.({
    value: 0,
    completedPages: 0,
    totalPages: pagesToProcess,
    label: "Preparing pages",
  });

  for (let pageNumber = 1; pageNumber <= pagesToProcess; pageNumber += 1) {
    const page = await doc.getPage(pageNumber);
    const viewport = page.getViewport({ scale: PDF_SCALE });
    const canvas = document.createElement("canvas");
    canvas.width = viewport.width;
    canvas.height = viewport.height;

    const context = canvas.getContext("2d", { alpha: false });
    if (!context) {
      throw new Error("Could not initialize PDF rendering context.");
    }

    await page.render({ canvasContext: context, viewport }).promise;

    pages.push(await buildVisualPageFromCanvas(canvas, pageNumber, options));
    options.onProgress?.({
      value: pageNumber / pagesToProcess,
      completedPages: pageNumber,
      totalPages: pagesToProcess,
      label: `Processed page ${pageNumber} of ${pagesToProcess}`,
    });
  }

  return {
    text: pages.map((p) => `[Page ${p.pageNumber}] ${p.text}`).join("\n\n"),
    visualPages: pages,
  };
}

export async function extractDocumentFromFile(file, options = {}) {
  try {
    if (isLikelyText(file)) {
      return {
        sourceKind: "text",
        text: await file.text(),
        visualPages: [],
      };
    }

    if (isLikelyImage(file)) {
      const extracted = await imageToDocument(file, options);
      return {
        sourceKind: "image",
        ...extracted,
      };
    }

    if (isLikelyPdf(file)) {
      const extracted = await pdfToDocument(file, options);
      return {
        sourceKind: "pdf",
        ...extracted,
      };
    }

    return {
      sourceKind: "unknown",
      text: `[OCR_PENDING] ${file.name}: Unsupported file type for OCR route.`,
      visualPages: [],
    };
  } catch (err) {
    return {
      sourceKind: "unknown",
      text: `[OCR_FALLBACK] ${file.name}: ${err.message}`,
      visualPages: [],
    };
  }
}
