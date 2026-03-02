export const UploadMode = {
  ZIP_PER_STUDENT: "zip-per-student",
  SINGLE_MULTIPAGE_PDF: "single-multipage-pdf",
  GRADESCOPE_ZIP: "gradescope-zip",
};

export const VisualRedactionMethod = {
  OCR_ONLY: "ocr-only",
  LAYOUT_ONLY: "layout-only",
  HYBRID: "hybrid",
};

export const RedactionToken = "[REDACTED]";

export const DefaultPatterns = {
  email: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
  uin: /\b(?:UIN|ID|Student\s*ID)\s*[:#-]?\s*\d{6,12}\b/gi,
  genericId: /\b\d{8,12}\b/g,
};
