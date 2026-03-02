# Client-Side PII Redaction Plan (FERPA-Compliant)

## 1. Objective
Build a highly accurate, fully client-side PII redaction workflow for handwritten student submissions so professors can safely upload work without sending unredacted PII to Grady servers.

## 2. Non-Negotiable Constraints
- No unredacted PII may ever reach Grady servers.
- Redaction must run in-browser for uploads like ZIPs and multi-page PDFs.
- Input structure is inconsistent (missing names, extra pages, varied layouts, prompt tables with names, etc.).
- If redaction quality is poor, professors may lose trust in the grading product.
- Business strategy depends on privacy-first professor adoption before institutional “school official” status.

## 2.1 Delivery Operating Model (Agent-Only)
- All analysis, implementation, testing, and documentation are executed by Codex agents and sub-agents.
- No human engineer dependencies are assumed in scope, sequencing, or timelines.
- Work is decomposed into parallelizable agent tasks with explicit handoff artifacts (tests, metrics, docs, and release notes).
- Human input is limited to product/legal sign-off where required; execution remains agent-led.

## 3. Solution Strategy

### 3.1 Browser-Based OCR + Heuristics (Primary Path)
- Use a two-step detection flow:
  - OCR extraction.
  - Pattern matching (names, IDs, emails, etc.).
- Add character-position OCR + layout heuristics (e.g., likely name regions, patterns such as `name:` and `UIN`).
- Tune page-aware aggressiveness to reduce over-redaction on later pages.
- Optimize toward recall: false positives are acceptable if they prevent missed PII.

### 3.2 Optional Roster-Assisted Redaction (Local Only)
- Allow instructors to optionally upload roster data (names, emails, IDs) that remains fully in-browser.
- Use roster to:
  - Increase detection accuracy.
  - Reduce compute by narrowing candidate matches.
  - Map anonymized tokens back to student identities in UI while keeping real names off server.

### 3.3 Input-Structure-Aware Processing
Support three upload modes:
- ZIP with one file/folder per student (infer names from filenames, OCR, or teacher-entered labels).
- Single multi-page PDF (OCR + heuristics to segment and identify submissions).
- Gradescope export ZIPs (predictable structure for easier extraction).

### 3.4 Review UX and Trust Controls
- Provide split-screen review (original vs redacted).
- Add optional manual-review gate (e.g., `Manually review redactions before proceeding`) and keep it off by default.
- Provide explicit risk-acceptance bypass (`I already redacted / proceed anyway`).

### 3.5 Architecture and Runtime Design
- Keep heavy OCR fully in-browser (no backend raw-PII processing).
- Use web workers to avoid blocking UI, with clear expectation that tab must remain open.
- Deprioritize browser extension path unless a concrete technical advantage emerges.

### 3.6 Compliance + Business Positioning
- Maintain strict FERPA stance: no unredacted PII transmitted.
- Use privacy-safe self-service flow to drive grassroots professor adoption.
- After traction, pursue institutional contracting that may simplify legal/technical workflow.

## 4. Execution Plan

### Phase 1: OCR/ML Enablement
- Assign a dedicated OCR lead agent and supporting sub-agents for experimentation, benchmarking, and integration.
- Baseline current OCR precision/recall and runtime for representative uploads.
- Improve browser OCR model selection and preprocessing for handwriting and scanned text.

### Phase 2: Technical Hardening
- Optimize OCR for:
  - Large ZIPs.
  - Multi-page PDFs.
  - Lower-end devices (worker strategy + memory controls).
- Build/refine heuristics and scoring for high true-positive detection with manageable false positives.
- Add page-aware logic to avoid late-page over-redaction.

### Phase 3: Roster Enhancement (Optional Feature)
- Implement local-only roster import and parsing.
- Integrate roster-guided matching into redaction pipeline.
- Ensure roster never leaves browser storage/runtime.

### Phase 4: Product UX
- Build split-screen redaction review UI.
- Add optional manual-review checkpoint.
- Add “already redacted / proceed anyway” bypass with clear user consent language.
- Ensure robust handling across all three upload modes:
  - Per-student ZIPs.
  - Single combined PDFs.
  - Gradescope export ZIPs.

### Phase 5: Legal/Policy Validation
- Prepare compliance-ready evidence package for legal/privacy sign-off (generated and maintained by agents).
- Clarify and document:
  - FERPA boundaries for self-service redaction flow.
  - Edge cases for local roster use.

## 5. Immediate Next Actions
1. Stand up agent task graph for OCR, heuristics, UX, and compliance workstreams (start immediately).
2. Run a performance and quality benchmark on current browser OCR pipeline.
3. Prioritize implementation backlog in this order:
   - OCR/runtime optimization.
   - Heuristic/scoring improvements.
   - Optional local roster enhancement.
   - Review UX + bypass controls.
4. Draft FERPA compliance notes for product/system decisions and known edge cases.

## 6. Success Criteria
- Zero server receipt of unredacted PII.
- High detection recall on student identifiers (minimal missed PII).
- Acceptable processing time on large files and lower-end machines.
- Strong instructor trust measured via review completion and continued usage.
