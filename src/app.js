import { runLocalRedaction } from "./pipeline.js";
import { parseRosterFile } from "./roster.js";

const modeEl = document.getElementById("uploadMode");
const visualMethodEl = document.getElementById("visualMethod");
const submissionsEl = document.getElementById("submissions");
const rosterEl = document.getElementById("roster");
const manualReviewEl = document.getElementById("manualReview");
const runBtn = document.getElementById("runBtn");
const bypassBtn = document.getElementById("bypassBtn");
const logEl = document.getElementById("log");
const reviewSummaryEl = document.getElementById("reviewSummary");
const reviewListEl = document.getElementById("reviewList");
const originalTextEl = document.getElementById("originalText");
const redactedTextEl = document.getElementById("redactedText");
const previewPageEl = document.getElementById("previewPage");
const previewStatusEl = document.getElementById("previewStatus");
const originalPreviewEl = document.getElementById("originalPreview");
const redactedPreviewEl = document.getElementById("redactedPreview");

let latestReport = null;
let selectedVisualPages = [];

function log(message) {
  logEl.textContent = `${message}\n${logEl.textContent}`.trim();
}

function formatSummary(report) {
  return [
    `Mode: ${report.mode}`,
    `Visual Method: ${report.visualMethod}`,
    `Processed Files: ${report.processedFiles}`,
    `Total Findings: ${report.totalFindings}`,
    `Visual Redactions: ${report.totalVisualRedactions}`,
    `Review Required: ${report.reviewRequiredCount}`,
  ].join("\n");
}

function renderSelectedPage(index) {
  const page = selectedVisualPages[index];
  if (!page) return;

  originalPreviewEl.src = page.layoutDebugDataUrl || page.originalDataUrl;
  redactedPreviewEl.src = page.redactedDataUrl;
  const base = `Page ${page.pageNumber}: ${page.redactionBoxCount} visual redaction boxes.`;
  const hasLayoutDiagnostics = page.layoutDetectionCount != null;
  const layoutCount = Number(page.layoutDetectionCount) || 0;
  const layoutRedactionCount = Number(page.layoutRedactionBoxCount) || 0;
  const piiCount = Number(page.piiDetectionCount) || 0;
  const layoutError = String(page.layoutError || "").trim();
  const layoutModelId = String(page.layoutModelId || "").trim();
  const layoutFallbackUsed = Boolean(page.layoutFallbackUsed);
  const debugDetections =
    layoutCount > 0
      ? (Array.isArray(page.layoutDetections) ? page.layoutDetections : [])
      : (Array.isArray(page.piiDetections) ? page.piiDetections : []);
  const details = Array.isArray(debugDetections)
    ? debugDetections
        .slice(0, 8)
        .map((d) => {
          const box = d?.box || {};
          const score = Number(d?.score || 0);
          return `${String(d?.label || d?.type || "unknown")}(${score.toFixed(2)}): [${Math.round(box.x0 || 0)}, ${Math.round(box.y0 || 0)}, ${Math.round(box.x1 || 0)}, ${Math.round(box.y1 || 0)}]`;
        })
        .join(" | ")
    : "";

  if (hasLayoutDiagnostics) {
    const modelSuffix = layoutModelId ? ` Model: ${layoutModelId}.` : "";
    const errorSuffix = layoutError ? ` Layout error: ${layoutError}.` : "";
    const fallbackSuffix = layoutFallbackUsed ? " Fallback: OCR heuristics used for visual redaction." : "";
    if (layoutCount > 0 || layoutRedactionCount > 0) {
      previewStatusEl.textContent = `${base} Layout detected ${layoutCount} regions; ${layoutRedactionCount} passed layout redaction filter.${modelSuffix}${errorSuffix}${fallbackSuffix} ${details}`;
      return;
    }
    previewStatusEl.textContent = `${base} PII detector found ${piiCount} candidates.${errorSuffix} ${details}`.trim();
    return;
  }

  previewStatusEl.textContent = base;
}

function renderVisualPreview(result) {
  selectedVisualPages = Array.isArray(result.visualPages) ? result.visualPages : [];
  previewPageEl.innerHTML = "";

  if (selectedVisualPages.length === 0) {
    previewPageEl.disabled = true;
    originalPreviewEl.removeAttribute("src");
    redactedPreviewEl.removeAttribute("src");
    previewStatusEl.textContent = "No visual preview available for this file type.";
    return;
  }

  for (let i = 0; i < selectedVisualPages.length; i += 1) {
    const page = selectedVisualPages[i];
    const option = document.createElement("option");
    option.value = String(i);
    option.textContent = `Page ${page.pageNumber}`;
    previewPageEl.appendChild(option);
  }

  previewPageEl.disabled = false;
  previewPageEl.value = "0";
  renderSelectedPage(0);
}

function selectResult(result) {
  originalTextEl.textContent = result.original;
  redactedTextEl.textContent = result.redacted;
  renderVisualPreview(result);
}

function riskClass(risk) {
  if (risk === "high") return "risk-high";
  if (risk === "medium") return "risk-medium";
  return "risk-low";
}

function renderReviewQueue(report) {
  reviewListEl.innerHTML = "";

  if (!report || report.results.length === 0) {
    reviewSummaryEl.textContent = "No files processed.";
    return;
  }

  reviewSummaryEl.textContent = `${report.reviewRequiredCount} of ${report.processedFiles} files require review.`;

  for (const result of report.results) {
    const row = document.createElement("button");
    row.className = `review-item ${riskClass(result.risk)}`;
    row.type = "button";
    row.textContent = `${result.fileName} | risk: ${result.risk} | confidence: ${result.confidence.toFixed(2)} | findings: ${result.findingCount} | visual: ${result.visualRedactionCount}`;
    row.addEventListener("click", () => selectResult(result));
    reviewListEl.appendChild(row);
  }
}

previewPageEl.addEventListener("change", () => {
  const index = Number(previewPageEl.value);
  if (!Number.isFinite(index)) return;
  renderSelectedPage(index);
});

runBtn.addEventListener("click", async () => {
  const files = Array.from(submissionsEl.files || []);
  if (files.length === 0) {
    log("Select at least one submission file.");
    return;
  }

  runBtn.disabled = true;
  log("Starting local redaction run...");

  try {
    const rosterFile = rosterEl.files && rosterEl.files[0] ? rosterEl.files[0] : null;
    const roster = await parseRosterFile(rosterFile);

    const report = await runLocalRedaction({
      mode: modeEl.value,
      visualMethod: visualMethodEl?.value || "hybrid",
      files,
      roster,
      requireManualReview: manualReviewEl.checked,
    });

    latestReport = report;
    log(formatSummary(report));
    renderReviewQueue(report);

    const first = report.results[0];
    if (first) {
      selectResult(first);
    }
  } catch (err) {
    log(`Run failed: ${err.message}`);
  } finally {
    runBtn.disabled = false;
  }
});

bypassBtn.addEventListener("click", () => {
  if (!latestReport) {
    log("No run report available. Execute redaction first.");
    return;
  }

  log("User bypass accepted: proceeding despite review queue.");
});
