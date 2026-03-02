const LABEL_TOKEN_SET = new Set([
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
  "email",
  "mail",
]);

const META_TOKEN_SET = new Set([
  "homework",
  "homewk",
  "hmwk",
  "problem",
  "exam",
  "midterm",
  "final",
  "section",
  "assignment",
  "solution",
  "solutions",
  "page",
  "notes",
  "lecture",
  "question",
  "questions",
  "answer",
  "answers",
  "white",
  "paper",
  "report",
]);

const SIGNATURE_LINE_PATTERN = /\b(signature|signed|sign\s+here|signed\s*by)\b/i;
const ID_CARD_LINE_PATTERN = /\b(id\s*card|driver'?s?\s*license|passport|student\s*badge|school\s*id)\b/i;
const TOP_META_IGNORE_PATTERN = /\b(homework|problem|exam|midterm|final|due|gradescope|assignment|solution|section|cs\d+)\b/i;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function normalizeToken(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function getBox(entry) {
  const box = entry?.bbox || entry;
  if (!box) return null;
  const x0 = Number(box.x0);
  const y0 = Number(box.y0);
  const x1 = Number(box.x1);
  const y1 = Number(box.y1);
  if (![x0, y0, x1, y1].every(Number.isFinite)) return null;
  if (x1 <= x0 || y1 <= y0) return null;
  return { x0, y0, x1, y1 };
}

function expandBox(box, width, height, padX = 4, padY = 3) {
  return {
    x0: clamp(Math.round(box.x0 - padX), 0, width),
    y0: clamp(Math.round(box.y0 - padY), 0, height),
    x1: clamp(Math.round(box.x1 + padX), 0, width),
    y1: clamp(Math.round(box.y1 + padY), 0, height),
  };
}

function unionBoxes(entries, width, height, padX = 4, padY = 3) {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  let x0 = Number.POSITIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let x1 = 0;
  let y1 = 0;
  for (const entry of entries) {
    const box = entry?.box || entry;
    if (!box) continue;
    x0 = Math.min(x0, box.x0);
    y0 = Math.min(y0, box.y0);
    x1 = Math.max(x1, box.x1);
    y1 = Math.max(y1, box.y1);
  }
  if (!Number.isFinite(x0) || !Number.isFinite(y0) || x1 <= x0 || y1 <= y0) return null;
  return expandBox({ x0, y0, x1, y1 }, width, height, padX, padY);
}

function unionBoxPair(a, b, width, height, padX = 0, padY = 0) {
  if (a && b) {
    return unionBoxes([a, b], width, height, padX, padY);
  }
  return a || b || null;
}

function overlaps(a, b) {
  return a.x0 <= b.x1 && a.x1 >= b.x0 && a.y0 <= b.y1 && a.y1 >= b.y0;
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
    const sameBand = Math.abs((last.y0 + last.y1) / 2 - (box.y0 + box.y1) / 2) <= 20;
    const close = box.x0 <= last.x1 + 12;
    if ((sameBand && close) || overlaps(last, box)) {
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

function estimateLabeledValueBox(words, labelStart, labelWords, width, height, kind) {
  const labelEntries = words.slice(labelStart, labelStart + labelWords);
  const labelBox = unionBoxes(labelEntries, width, height, 1, 1);
  const lineBox = unionBoxes(words, width, height, 0, 0);
  if (!labelBox || !lineBox) return null;

  const lineWidth = Math.max(1, lineBox.x1 - lineBox.x0);
  const lineHeight = Math.max(1, lineBox.y1 - lineBox.y0);
  const valueStart = clamp(
    Math.max(
      Math.round(labelBox.x1 + Math.max(4, lineHeight * 0.3)),
      Math.round(lineBox.x0 + lineWidth * 0.16)
    ),
    0,
    Math.max(0, width - 2)
  );
  const targetWidth =
    kind === "name"
      ? Math.round(width * 0.26)
      : kind === "email"
        ? Math.round(width * 0.28)
        : Math.round(width * 0.24);
  const maxValueEnd =
    kind === "name"
      ? Math.round(Math.min(width * 0.88, Math.max(lineBox.x1 + lineWidth * 0.1, labelBox.x1 + width * 0.22)))
      : Math.round(width * 0.82);
  const valueEnd = clamp(
    Math.max(
      Math.round(lineBox.x1 + lineWidth * (kind === "name" ? 0.24 : 0.18)),
      valueStart + Math.max(30, targetWidth)
    ),
    valueStart + 20,
    maxValueEnd
  );
  const y0 = clamp(Math.round(lineBox.y0 - lineHeight * 0.35), 0, Math.max(0, height - 2));
  const y1 = clamp(Math.round(lineBox.y1 + lineHeight * 0.45), y0 + 10, height);

  if (valueEnd - valueStart < 18) return null;
  return { x0: valueStart, y0, x1: valueEnd, y1 };
}

function buildWordLines(words = []) {
  const prepared = words
    .map((word) => {
      const box = getBox(word);
      if (!box) return null;
      const lineKey =
        word.line_num != null
          ? `${word.block_num || 0}-${word.par_num || 0}-${word.line_num}`
          : `${Math.round(box.y0 / 18)}`;
      return {
        text: String(word.text || ""),
        token: normalizeToken(word.text),
        box,
        lineKey,
      };
    })
    .filter(Boolean);

  const byLine = new Map();
  for (const word of prepared) {
    if (!byLine.has(word.lineKey)) byLine.set(word.lineKey, []);
    byLine.get(word.lineKey).push(word);
  }

  return [...byLine.values()].map((lineWords) => {
    const wordsSorted = [...lineWords].sort((a, b) => a.box.x0 - b.box.x0);
    const lineBox = unionBoxes(wordsSorted, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, 0, 0);
    return {
      words: wordsSorted,
      text: wordsSorted.map((w) => w.text).join(" ").trim(),
      box: lineBox,
    };
  });
}

function isLikelyIdValue(text) {
  const raw = String(text || "").trim();
  if (!raw) return false;
  if (/^[A-Z0-9._-]{4,20}$/i.test(raw) && /\d/.test(raw)) return true;
  return /^\d{6,12}$/.test(raw);
}

function isLikelyEmail(text) {
  return /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(String(text || "").trim());
}

function isLikelyNameWord(word) {
  const raw = String(word?.text || "").trim();
  if (!raw) return false;
  const cleaned = raw.replace(/[^A-Za-z'`.-]/g, "");
  if (cleaned.length < 2) return false;
  if (!/^[A-Za-z][A-Za-z'`.-]*$/.test(cleaned)) return false;
  if (META_TOKEN_SET.has(cleaned.toLowerCase())) return false;
  return true;
}

function looksLikeTopStandaloneNameLine(line, width, height) {
  if (!line?.box || width <= 0 || height <= 0) return false;
  if (line.box.y1 > height * 0.12) return false;

  const text = String(line.text || "").trim();
  if (!text || text.length < 4 || text.length > 40) return false;
  if (TOP_META_IGNORE_PATTERN.test(text)) return false;
  if (/\d/.test(text)) return false;

  const words = line.words.filter((word) => isLikelyNameWord(word));
  if (words.length < 2 || words.length > 4) return false;

  const lineWidth = line.box.x1 - line.box.x0;
  const lineHeight = line.box.y1 - line.box.y0;
  if (lineWidth > width * 0.3) return false;
  if (lineHeight > height * 0.04) return false;

  return true;
}

function looksLikeTopHeaderCompanionLine(line, anchorLine, previousLine, width, height) {
  if (!line?.box || !anchorLine?.box || width <= 0 || height <= 0) return false;
  if (line.box.y1 > height * 0.18) return false;

  const text = String(line.text || "").trim();
  if (!text || text.length > 24) return false;
  if (TOP_META_IGNORE_PATTERN.test(text)) return false;

  const lineWidth = line.box.x1 - line.box.x0;
  const lineHeight = line.box.y1 - line.box.y0;
  if (lineWidth > width * 0.24) return false;
  if (lineHeight > height * 0.035) return false;

  const reference = previousLine?.box || anchorLine.box;
  const verticalGap = line.box.y0 - reference.y1;
  if (verticalGap < -4 || verticalGap > Math.max(28, (anchorLine.box.y1 - anchorLine.box.y0) * 1.9)) {
    return false;
  }

  const anchorLeft = anchorLine.box.x0;
  const anchorRight = anchorLine.box.x1;
  if (Math.abs(line.box.x0 - anchorLeft) > Math.max(22, width * 0.035)) return false;
  if (line.box.x1 > anchorRight + Math.max(36, width * 0.08)) return false;

  const tokens = text
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(Boolean);
  if (tokens.length < 1 || tokens.length > 4) return false;
  if (!/[A-Za-z0-9]/.test(text)) return false;

  return true;
}

function detectTopStandaloneNameBox(lines, width, height) {
  const candidates = (lines || [])
    .filter((line) => looksLikeTopStandaloneNameLine(line, width, height))
    .sort((a, b) => (a.box.y0 - b.box.y0) || (a.box.x0 - b.box.x0));

  if (!candidates.length) return null;

  const best = candidates[0];
  const clusterLines = [best];

  const nearbyLines = (lines || [])
    .filter((line) => line && line !== best && line.box?.y0 >= best.box.y0)
    .sort((a, b) => (a.box.y0 - b.box.y0) || (a.box.x0 - b.box.x0));

  for (const line of nearbyLines) {
    const previous = clusterLines[clusterLines.length - 1];
    if (!looksLikeTopHeaderCompanionLine(line, best, previous, width, height)) continue;
    clusterLines.push(line);
    if (clusterLines.length >= 3) break;
  }

  const clusterWords = clusterLines.flatMap((line) => line.words || []);
  return unionBoxes(clusterWords, width, height, 6, 5);
}

function collectValueWordsFromLine(words, startIndex, kind) {
  const values = [];
  for (let i = startIndex; i < words.length; i += 1) {
    const word = words[i];
    const raw = String(word.text || "").trim();
    if (!raw) continue;
    if (kind === "email") {
      if (isLikelyEmail(raw)) {
        values.push(word);
      }
      continue;
    }
    if (kind === "id") {
      if (isLikelyIdValue(raw)) {
        values.push(word);
        continue;
      }
      if (values.length > 0) break;
      continue;
    }
    if (kind === "name") {
      if (isLikelyNameWord(word)) {
        values.push(word);
        if (values.length >= 4) break;
        continue;
      }
      if (values.length > 0) break;
    }
  }
  return values;
}

function isMeaningfulTailWord(word) {
  const raw = String(word?.text || "").trim();
  if (!raw) return false;
  return /[A-Za-z0-9@]/.test(raw);
}

function collectTailWordsFromLine(words, startIndex) {
  return words.slice(startIndex).filter((word) => isMeaningfulTailWord(word));
}

function isLeadingBareLabelToken(index) {
  return index === 0;
}

function detectLabeledTextBoxes(lines, width, height) {
  const boxes = [];
  const detections = [];

  for (const line of lines) {
    const text = line.text.toLowerCase();
    const words = line.words;
    if (!words.length) continue;

    for (let i = 0; i < words.length; i += 1) {
      const token = words[i].token;
      const next = words[i + 1]?.token || "";
      let kind = "";
      let labelWords = 1;

      if (token === "student" && next === "name") {
        kind = "name";
        labelWords = 2;
      } else if (token === "student" && (next === "id" || next === "uid")) {
        kind = "id";
        labelWords = 2;
      } else if (token === "name") {
        kind = "name";
      } else if (token === "email" || token === "mail") {
        kind = "email";
      } else if (token === "uid" || token === "uin" || token === "studentid" || token === "studentuid" || token === "ruid") {
        kind = "id";
      } else if ((token === "ui" || token === "id") && isLeadingBareLabelToken(i)) {
        kind = "id";
      } else if (token === "netid" || token === "uicnetid" || token === "netd") {
        kind = "id";
      } else if (token === "signature" || token === "signed") {
        kind = "signature";
      } else if (LABEL_TOKEN_SET.has(token) && token !== "id" && token !== "ui") {
        kind = "id";
      }

      if (!kind) continue;

      if (kind === "signature") {
        detections.push({
          type: "signatureLabel",
          lineText: text,
          box: expandBox(line.box, width, height, 2, 2),
        });
        continue;
      }

      const values = collectValueWordsFromLine(words, i + labelWords, kind);
      const detectedValueBox = values.length > 0 ? unionBoxes(values, width, height, 4, 3) : null;
      const tailWords = collectTailWordsFromLine(words, i + labelWords);
      const tailValueBox = tailWords.length > 0 ? unionBoxes(tailWords, width, height, 4, 3) : null;
      const estimatedValueBox = estimateLabeledValueBox(words, i, labelWords, width, height, kind);
      let valueBox = null;
      if (kind === "name") {
        valueBox = unionBoxPair(detectedValueBox, estimatedValueBox, width, height, 0, 0);
      } else if (kind === "id" || kind === "email") {
        valueBox = unionBoxPair(tailValueBox, estimatedValueBox, width, height, 0, 0);
        valueBox = unionBoxPair(valueBox, detectedValueBox, width, height, 0, 0);
      } else {
        valueBox = detectedValueBox || tailValueBox || estimatedValueBox;
      }
      if (!valueBox) continue;
      boxes.push(valueBox);
      detections.push({
        type: kind,
        lineText: text,
        box: valueBox,
      });
      break;
    }
  }

  return { boxes, detections };
}

function detectTopHandwritingBox(canvas, width, height) {
  const ctx = canvas.getContext("2d");
  if (!ctx || width <= 0 || height <= 0) return null;

  const roiX0 = clamp(Math.round(width * 0.08), 0, Math.max(0, width - 2));
  const roiX1 = clamp(Math.round(width * 0.92), roiX0 + 10, width);
  const roiY0 = clamp(Math.round(height * 0.04), 0, Math.max(0, height - 2));
  const roiY1 = clamp(Math.round(height * 0.26), roiY0 + 10, height);
  const roiW = roiX1 - roiX0;
  const roiH = roiY1 - roiY0;
  if (roiW < 40 || roiH < 20) return null;

  const image = ctx.getImageData(roiX0, roiY0, roiW, roiH);
  const { data } = image;
  const rowCounts = new Array(roiH).fill(0);
  const darkMask = new Uint8Array(roiW * roiH);

  for (let y = 0; y < roiH; y += 1) {
    for (let x = 0; x < roiW; x += 1) {
      const idx = (y * roiW + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const a = data[idx + 3];
      if (a < 12) continue;
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      if (luma > 214) continue;
      darkMask[y * roiW + x] = 1;
      rowCounts[y] += 1;
    }
  }

  const minRowInk = Math.max(6, Math.round(roiW * 0.012));
  const maxRowInk = Math.max(minRowInk + 1, Math.round(roiW * 0.38));
  const segments = [];
  let start = -1;
  let gap = 0;

  for (let y = 0; y < roiH; y += 1) {
    const eligible = rowCounts[y] >= minRowInk && rowCounts[y] <= maxRowInk;
    if (eligible) {
      if (start === -1) start = y;
      gap = 0;
      continue;
    }
    if (start !== -1) {
      gap += 1;
      if (gap > 2) {
        segments.push({ y0: start, y1: y - gap });
        start = -1;
        gap = 0;
      }
    }
  }
  if (start !== -1) {
    segments.push({ y0: start, y1: roiH - 1 });
  }

  let best = null;
  for (const segment of segments) {
    const segH = segment.y1 - segment.y0 + 1;
    if (segH < 8 || segH > Math.max(42, Math.round(roiH * 0.34))) continue;

    const colCounts = new Array(roiW).fill(0);
    let darkCount = 0;
    for (let y = segment.y0; y <= segment.y1; y += 1) {
      for (let x = 0; x < roiW; x += 1) {
        if (!darkMask[y * roiW + x]) continue;
        colCounts[x] += 1;
        darkCount += 1;
      }
    }
    if (darkCount < 90) continue;

    const clusters = [];
    let clusterStart = -1;
    let clusterInk = 0;
    let gapCols = 0;
    for (let x = 0; x < roiW; x += 1) {
      const active = colCounts[x] >= 2;
      if (active) {
        if (clusterStart === -1) {
          clusterStart = x;
          clusterInk = 0;
        }
        clusterInk += colCounts[x];
        gapCols = 0;
        continue;
      }
      if (clusterStart !== -1) {
        gapCols += 1;
        if (gapCols > 8) {
          clusters.push({
            x0: clusterStart,
            x1: x - gapCols,
            ink: clusterInk,
          });
          clusterStart = -1;
          clusterInk = 0;
          gapCols = 0;
        }
      }
    }
    if (clusterStart !== -1) {
      clusters.push({
        x0: clusterStart,
        x1: roiW - 1,
        ink: clusterInk,
      });
    }
    if (clusters.length === 0) continue;

    const clusterCandidates = [];
    for (let i = 0; i < clusters.length; i += 1) {
      const cluster = clusters[i];
      const span = cluster.x1 - cluster.x0 + 1;
      if (span >= 24 && span <= Math.round(roiW * 0.42) && cluster.ink >= 40) {
        clusterCandidates.push({
          x0: cluster.x0,
          x1: cluster.x1,
          ink: cluster.ink,
        });
      }

      if (i + 1 >= clusters.length) continue;
      const next = clusters[i + 1];
      const gap = next.x0 - cluster.x1 - 1;
      if (gap < 4 || gap > 24) continue;
      const combinedSpan = next.x1 - cluster.x0 + 1;
      const combinedInk = cluster.ink + next.ink;
      if (combinedSpan < 48 || combinedSpan > Math.round(roiW * 0.5) || combinedInk < 70) continue;
      clusterCandidates.push({
        x0: cluster.x0,
        x1: next.x1,
        ink: combinedInk,
      });
    }
    if (clusterCandidates.length === 0) continue;

    clusterCandidates.sort((a, b) => {
      const aSpan = a.x1 - a.x0 + 1;
      const bSpan = b.x1 - b.x0 + 1;
      const aCenter = (a.x0 + a.x1) / 2;
      const bCenter = (b.x0 + b.x1) / 2;
      const aScore = a.ink + aCenter * 0.45 - Math.abs(aSpan - roiW * 0.22) * 0.6;
      const bScore = b.ink + bCenter * 0.45 - Math.abs(bSpan - roiW * 0.22) * 0.6;
      return bScore - aScore;
    });

    const chosen = clusterCandidates[0];
    const spanX = chosen.x1 - chosen.x0 + 1;

    let minLocalY = segH;
    let maxLocalY = -1;
    for (let y = 0; y < segH; y += 1) {
      let rowInk = 0;
      for (let x = chosen.x0; x <= chosen.x1; x += 1) {
        if (!darkMask[(segment.y0 + y) * roiW + x]) continue;
        rowInk += 1;
      }
      if (rowInk < 2) continue;
      minLocalY = Math.min(minLocalY, y);
      maxLocalY = Math.max(maxLocalY, y);
    }
    if (maxLocalY < minLocalY) continue;

    const tightY0 = segment.y0 + minLocalY;
    const tightY1 = segment.y0 + maxLocalY;
    const tightH = tightY1 - tightY0 + 1;
    if (tightH < 6 || tightH > Math.max(30, Math.round(roiH * 0.26))) continue;

    const centerRatio = ((chosen.x0 + chosen.x1) / 2) / Math.max(1, roiW);
    const leftBias = 1 - centerRatio;
    const score =
      chosen.ink +
      leftBias * 40 -
      segment.y0 * 5 -
      Math.abs(spanX - roiW * 0.22) * 0.5 -
      Math.abs(tightH - segH * 0.65) * 1.2;
    if (!best || score > best.score) {
      best = {
        score,
        box: {
          x0: clamp(roiX0 + chosen.x0 - 4, 0, width),
          y0: clamp(roiY0 + tightY0 - 3, 0, height),
          x1: clamp(roiX0 + chosen.x1 + 4, 0, width),
          y1: clamp(roiY0 + tightY1 + 4, 0, height),
        },
      };
    }
  }

  return best?.box || null;
}

function detectStructuredTextBoxes(words, width, height) {
  const boxes = [];
  const detections = [];

  for (const word of words) {
    const raw = String(word?.text || "").trim();
    const box = getBox(word);
    if (!raw || !box) continue;
    if (isLikelyEmail(raw)) {
      const expanded = expandBox(box, width, height, 3, 2);
      boxes.push(expanded);
      detections.push({ type: "email", box: expanded, text: raw });
      continue;
    }
    if (/^\d{8,12}$/.test(raw)) {
      const expanded = expandBox(box, width, height, 3, 2);
      boxes.push(expanded);
      detections.push({ type: "numericId", box: expanded, text: raw });
    }
  }

  return { boxes, detections };
}

function detectSignatureBoxes(canvas, lines, width, height) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return [];
  const boxes = [];

  for (const line of lines) {
    if (!SIGNATURE_LINE_PATTERN.test(line.text)) continue;
    const lineBox = line.box;
    if (!lineBox) continue;
    const lineHeight = Math.max(10, lineBox.y1 - lineBox.y0);
    const roiX0 = clamp(Math.round(lineBox.x1 + 4), 0, width - 2);
    const roiX1 = clamp(Math.round(width * 0.92), roiX0 + 10, width);
    const roiY0 = clamp(Math.round(lineBox.y0 - lineHeight * 2.0), 0, height - 2);
    const roiY1 = clamp(Math.round(lineBox.y1 + lineHeight * 3.4), roiY0 + 10, height);
    const roiW = roiX1 - roiX0;
    const roiH = roiY1 - roiY0;
    if (roiW < 20 || roiH < 12) continue;

    const image = ctx.getImageData(roiX0, roiY0, roiW, roiH);
    const { data } = image;
    let minX = roiW;
    let minY = roiH;
    let maxX = -1;
    let maxY = -1;

    for (let y = 0; y < roiH; y += 1) {
      for (let x = 0; x < roiW; x += 1) {
        const idx = (y * roiW + x) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const a = data[idx + 3];
        const dark = a > 0 && r < 200 && g < 200 && b < 200;
        if (!dark) continue;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    }

    if (maxX <= minX || maxY <= minY) continue;
    const spanX = maxX - minX + 1;
    const spanY = maxY - minY + 1;
    if (spanX < 18 || spanY < 6) continue;

    boxes.push({
      x0: clamp(roiX0 + minX - 3, 0, width),
      y0: clamp(roiY0 + minY - 3, 0, height),
      x1: clamp(roiX0 + maxX + 4, 0, width),
      y1: clamp(roiY0 + maxY + 4, 0, height),
    });
  }

  return boxes;
}

function detectIdCardRegions(lines, width, height) {
  const boxes = [];
  for (const line of lines) {
    if (!ID_CARD_LINE_PATTERN.test(line.text)) continue;
    const box = line.box;
    if (!box) continue;
    const cx = (box.x0 + box.x1) / 2;
    const cy = (box.y0 + box.y1) / 2;
    const cardWidth = Math.max(Math.round(width * 0.36), 180);
    const cardHeight = Math.max(Math.round(height * 0.18), 90);
    const x0 = clamp(Math.round(cx - cardWidth * 0.45), 0, Math.max(0, width - cardWidth));
    const y0 = clamp(Math.round(cy - cardHeight * 0.45), 0, Math.max(0, height - cardHeight));
    boxes.push({
      x0,
      y0,
      x1: clamp(x0 + cardWidth, x0 + 20, width),
      y1: clamp(y0 + cardHeight, y0 + 20, height),
    });
  }
  return boxes;
}

export function detectPiiRedaction(canvas, ocr, { pageNumber = 1 } = {}) {
  const width = Number(canvas?.width) || 0;
  const height = Number(canvas?.height) || 0;
  if (width <= 0 || height <= 0) {
    return { boxes: [], detections: [] };
  }

  const lines = buildWordLines(ocr?.words || []);
  const labeled = detectLabeledTextBoxes(lines, width, height);
  const structured = detectStructuredTextBoxes(ocr?.words || [], width, height);
  const signatures = detectSignatureBoxes(canvas, lines, width, height);
  const idCards = pageNumber === 1 ? detectIdCardRegions(lines, width, height) : [];
  const topStandaloneName =
    pageNumber === 1 && labeled.boxes.length === 0
      ? detectTopStandaloneNameBox(lines, width, height)
      : null;
  const needsTopFallback =
    pageNumber === 1 &&
    labeled.boxes.length === 0 &&
    structured.boxes.length === 0 &&
    signatures.length === 0 &&
    idCards.length === 0 &&
    !topStandaloneName;
  const topHandwriting = needsTopFallback ? detectTopHandwritingBox(canvas, width, height) : null;

  const boxes = mergeNearbyBoxes([
    ...labeled.boxes,
    ...structured.boxes,
    ...signatures,
    ...idCards,
    ...(topStandaloneName ? [topStandaloneName] : []),
    ...(topHandwriting ? [topHandwriting] : []),
  ]);

  return {
    boxes,
    detections: [
      ...labeled.detections,
      ...structured.detections,
      ...signatures.map((box) => ({ type: "signature", box })),
      ...idCards.map((box) => ({ type: "idCard", box })),
      ...(topStandaloneName ? [{ type: "topStandaloneName", box: topStandaloneName }] : []),
      ...(topHandwriting ? [{ type: "topHandwriting", box: topHandwriting }] : []),
    ],
  };
}
