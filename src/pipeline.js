import { UploadMode } from "./constants.js";
import { extractDocumentFromFile } from "./ocr.js";
import { buildRosterMatchers } from "./roster.js";
import { redactText } from "./heuristics.js";
import { expandFilesForProcessing } from "./zip.js";
import { buildReviewQueue } from "./review.js";

function inferStudentKey(fileName) {
  return fileName
    .replace(/\.[^.]+$/, "")
    .replace(/[_-]+/g, " ")
    .trim();
}

function routeByMode(files, mode) {
  switch (mode) {
    case UploadMode.ZIP_PER_STUDENT:
      return files.map((file) => ({
        studentKey: inferStudentKey(file.name.split("/")[0] || file.name),
        file,
      }));
    case UploadMode.SINGLE_MULTIPAGE_PDF:
      return files.map((file, idx) => ({
        studentKey: `document-${idx + 1}`,
        file,
      }));
    case UploadMode.GRADESCOPE_ZIP:
      return files.map((file) => ({
        studentKey: file.name.split("/")[0] || inferStudentKey(file.name),
        file,
      }));
    default:
      throw new Error(`Unsupported upload mode: ${mode}`);
  }
}

function mapVisualDetectionToFinding(detection, pageNumber) {
  const type = String(detection?.type || detection?.label || "").trim();
  if (!type) return null;
  const label =
    type === "numericId"
      ? "genericId"
      : type === "signatureLabel"
        ? "signature"
        : type === "imageIdCard"
          ? "idCard"
          : type;
  return {
    label,
    pageNumber,
    value: type,
    source: "visual",
  };
}

function collectVisualFindings(visualPages) {
  return (visualPages || []).flatMap((page) =>
    ((page?.piiDetections && page.piiDetections.length > 0)
      ? page.piiDetections
      : (page?.layoutDetections || []))
      .map((detection) => mapVisualDetectionToFinding(detection, page?.pageNumber || 1))
      .filter(Boolean)
  );
}

export async function runLocalRedaction({
  mode,
  visualMethod = "hybrid",
  ocrEngine = "tesseract",
  files,
  roster,
  requireManualReview = false,
  onProgress,
}) {
  const expanded = await expandFilesForProcessing(files);
  const routed = routeByMode(expanded, mode);
  const rosterMatchers = buildRosterMatchers(roster || []);
  const results = [];
  const totalFiles = Math.max(routed.length, 1);

  onProgress?.({
    value: 0,
    label: routed.length > 0 ? "Preparing files..." : "No files selected.",
  });

  for (const [index, entry] of routed.entries()) {
    const extracted = await extractDocumentFromFile(entry.file, {
      visualMethod,
      ocrEngine,
      onProgress(fileProgress = {}) {
        const rawValue = Number(fileProgress.value);
        const innerValue = Number.isFinite(rawValue) ? Math.min(1, Math.max(0, rawValue)) : 0;
        onProgress?.({
          value: Math.min(1, Math.max(0, (index + innerValue) / totalFiles)),
          label: `${entry.file.name}: ${fileProgress.label || "Processing..."}`,
        });
      },
    });
    const original = extracted.text || "";
    const visualPages = extracted.visualPages || [];
    const sourceKind = extracted.sourceKind || "unknown";

    const { redacted: textRedacted, findings: textFindings } = redactText(original, rosterMatchers);
    const visualRedactionCount = visualPages.reduce((sum, p) => sum + (p.redactionBoxCount || 0), 0);
    const visualFindings = collectVisualFindings(visualPages);
    const isVisualDocument = sourceKind === "image" || sourceKind === "pdf";
    const findings = isVisualDocument ? (visualRedactionCount > 0 ? visualFindings : []) : textFindings;
    const findingCount = isVisualDocument ? visualRedactionCount : findings.length;
    const redacted = isVisualDocument && visualRedactionCount === 0 ? original : textRedacted;

    results.push({
      studentKey: entry.studentKey,
      fileName: entry.file.name,
      sourceKind,
      original,
      redacted,
      findings,
      findingCount,
      visualPages,
      visualRedactionCount,
    });

    onProgress?.({
      value: (index + 1) / totalFiles,
      label: `${entry.file.name}: Complete`,
    });
  }

  const reviewQueue = buildReviewQueue(results, { requireManualReview });

  onProgress?.({
    value: 1,
    label: "Complete",
  });

  return {
    mode,
    visualMethod,
    ocrEngine,
    processedFiles: reviewQueue.length,
    totalFindings: reviewQueue.reduce((sum, r) => sum + r.findingCount, 0),
    totalVisualRedactions: reviewQueue.reduce((sum, r) => sum + (r.visualRedactionCount || 0), 0),
    reviewRequiredCount: reviewQueue.filter((r) => r.mustReview).length,
    results: reviewQueue,
  };
}
