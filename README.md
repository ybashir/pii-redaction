# Client-Side PII Redaction Prototype

Initial implementation scaffold for local-only FERPA-oriented redaction.

## What is implemented
- Browser UI for three upload modes:
  - ZIP (one file/folder per student)
  - Single multi-page PDF
  - Gradescope export ZIP
- Local-only roster ingest (CSV/TXT parsing in browser).
- Two-stage redaction pipeline:
  - OCR extraction (real route)
    - Text files: direct extraction
    - Images: in-browser OCR via `tesseract.js`
    - PDFs: in-browser rasterization via `pdf.js` + OCR per page
  - Heuristic redaction (emails, IDs, UIN patterns, optional roster-based matching)
- Local ZIP extraction support for common ZIP entries:
  - Stored (`method 0`) entries
  - Deflate (`method 8`) entries without data-descriptor flag
- Manual review queue with risk/confidence scoring.
- Side-by-side original vs redacted preview.
- Explicit bypass action (`I Already Redacted / Proceed Anyway`).
- Node tests for heuristic and review scoring behavior.

## Run
Open `index.html` in a browser.

## Test
```bash
npm test
```

## Notes
- OCR dependencies are loaded lazily from CDN in-browser (`tesseract.js` and `pdf.js`).
- No submission content is sent to a backend by this prototype.
- PDF OCR currently processes up to 8 pages per document in one run to keep browser resource usage bounded.
- ZIP support intentionally targets a conservative subset and may reject unsupported archive variants.
