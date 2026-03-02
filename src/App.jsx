import { startTransition, useEffect, useRef, useState } from "react";
import { runLocalRedaction } from "./pipeline.js";
import { UploadMode } from "./constants.js";

function inferMode(files) {
  if (files.some((file) => file.name.toLowerCase().endsWith(".zip"))) {
    return UploadMode.GRADESCOPE_ZIP;
  }
  return UploadMode.SINGLE_MULTIPAGE_PDF;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function normalizeBox(box, width, height) {
  if (width <= 0 || height <= 0) return null;
  const x0 = clamp(Math.round(Number(box?.x0) || 0), 0, width);
  const y0 = clamp(Math.round(Number(box?.y0) || 0), 0, height);
  const x1 = clamp(Math.round(Number(box?.x1) || 0), 0, width);
  const y1 = clamp(Math.round(Number(box?.y1) || 0), 0, height);
  if (x1 <= x0 || y1 <= y0) return null;
  return { x0, y0, x1, y1 };
}

function boxStyle(box, width, height) {
  return {
    left: `${(box.x0 / width) * 100}%`,
    top: `${(box.y0 / height) * 100}%`,
    width: `${((box.x1 - box.x0) / width) * 100}%`,
    height: `${((box.y1 - box.y0) / height) * 100}%`,
  };
}

function previewSummary(page, redactionCount) {
  if (!page) return "No preview available.";
  const count = Number.isFinite(redactionCount) ? redactionCount : Number(page.redactionBoxCount) || 0;
  const candidates = Number(page.piiDetectionCount || page.layoutDetectionCount) || 0;
  if (candidates > 0) {
    return `Page ${page.pageNumber}: ${count} redactions from ${candidates} detections.`;
  }
  return `Page ${page.pageNumber}: ${count} visual redactions.`;
}

function EditableRedactionPreview({
  page,
  boxes,
  selectedBoxIndex,
  onSelectBox,
  onChangeBoxes,
}) {
  const overlayRef = useRef(null);
  const [dragState, setDragState] = useState(null);
  const [draftBox, setDraftBox] = useState(null);
  const width = Number(page?.width) || 0;
  const height = Number(page?.height) || 0;

  useEffect(() => {
    if (!dragState || width <= 0 || height <= 0) return undefined;

    function toPoint(event) {
      const rect = overlayRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return null;
      return {
        x: clamp(((event.clientX - rect.left) / rect.width) * width, 0, width),
        y: clamp(((event.clientY - rect.top) / rect.height) * height, 0, height),
      };
    }

    function handlePointerMove(event) {
      const point = toPoint(event);
      if (!point) return;

      if (dragState.mode === "draw") {
        setDraftBox(
          normalizeBox(
            {
              x0: Math.min(dragState.start.x, point.x),
              y0: Math.min(dragState.start.y, point.y),
              x1: Math.max(dragState.start.x, point.x),
              y1: Math.max(dragState.start.y, point.y),
            },
            width,
            height
          )
        );
        return;
      }

      const sourceBox = boxes[dragState.index];
      if (!sourceBox) return;

      if (dragState.mode === "move") {
        const dx = point.x - dragState.start.x;
        const dy = point.y - dragState.start.y;
        const boxWidth = dragState.origin.x1 - dragState.origin.x0;
        const boxHeight = dragState.origin.y1 - dragState.origin.y0;
        const nextX0 = clamp(dragState.origin.x0 + dx, 0, width - boxWidth);
        const nextY0 = clamp(dragState.origin.y0 + dy, 0, height - boxHeight);
        onChangeBoxes(
          boxes.map((box, index) =>
            index === dragState.index
              ? {
                  x0: nextX0,
                  y0: nextY0,
                  x1: nextX0 + boxWidth,
                  y1: nextY0 + boxHeight,
                }
              : box
          )
        );
        return;
      }

      if (dragState.mode === "resize") {
        const minSize = 12;
        const nextRaw = { ...dragState.origin };
        if (dragState.handle.includes("w")) {
          nextRaw.x0 = Math.min(point.x, dragState.origin.x1 - minSize);
        }
        if (dragState.handle.includes("e")) {
          nextRaw.x1 = Math.max(point.x, dragState.origin.x0 + minSize);
        }
        if (dragState.handle.includes("n")) {
          nextRaw.y0 = Math.min(point.y, dragState.origin.y1 - minSize);
        }
        if (dragState.handle.includes("s")) {
          nextRaw.y1 = Math.max(point.y, dragState.origin.y0 + minSize);
        }
        const nextBox = normalizeBox(
          nextRaw,
          width,
          height
        );
        if (!nextBox) return;
        onChangeBoxes(boxes.map((box, index) => (index === dragState.index ? nextBox : box)));
      }
    }

    function handlePointerUp() {
      if (dragState.mode === "draw" && draftBox) {
        onChangeBoxes([...boxes, draftBox]);
        onSelectBox(boxes.length);
      }
      setDragState(null);
      setDraftBox(null);
    }

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };
  }, [boxes, draftBox, dragState, height, onChangeBoxes, onSelectBox, width]);

  if (!page || width <= 0 || height <= 0) {
    return <span className="text-sm text-slate-500">No preview</span>;
  }

  function handleBackgroundPointerDown(event) {
    if (event.target !== event.currentTarget) return;
    const rect = overlayRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const start = {
      x: clamp(((event.clientX - rect.left) / rect.width) * width, 0, width),
      y: clamp(((event.clientY - rect.top) / rect.height) * height, 0, height),
    };
    onSelectBox(-1);
    setDraftBox({
      x0: start.x,
      y0: start.y,
      x1: start.x,
      y1: start.y,
    });
    setDragState({ mode: "draw", start });
  }

  return (
    <div
      className="w-full overflow-hidden rounded-xl"
      style={{
        position: "relative",
        aspectRatio: `${width} / ${height}`,
      }}
    >
      <img
        className="h-full w-full object-fill"
        src={page.originalDataUrl}
        alt="Redacted page preview"
        draggable="false"
        style={{
          position: "absolute",
          inset: "0",
          width: "100%",
          height: "100%",
        }}
      />

      <div
        ref={overlayRef}
        className="cursor-crosshair"
        style={{
          position: "absolute",
          inset: "0",
          width: "100%",
          height: "100%",
        }}
        onPointerDown={handleBackgroundPointerDown}
      >
        {boxes.map((box, index) => (
          <div
            key={`box-${index}-${box.x0}-${box.y0}-${box.x1}-${box.y1}`}
            style={{
              ...boxStyle(box, width, height),
              position: "absolute",
              background: "#000",
              borderStyle: "solid",
              borderWidth: selectedBoxIndex === index ? "2px" : "0",
              borderColor: selectedBoxIndex === index ? "rgb(181 98 44)" : "#000",
            }}
            onClick={(event) => {
              event.stopPropagation();
              onSelectBox(index);
            }}
            onPointerDown={(event) => {
              event.stopPropagation();
              const rect = overlayRef.current?.getBoundingClientRect();
              if (!rect || rect.width <= 0 || rect.height <= 0) return;
              const point = {
                x: clamp(((event.clientX - rect.left) / rect.width) * width, 0, width),
                y: clamp(((event.clientY - rect.top) / rect.height) * height, 0, height),
              };
              onSelectBox(index);
              setDragState({
                mode: "move",
                index,
                start: point,
                origin: { ...box },
              });
            }}
          >
            {selectedBoxIndex === index
              ? ["nw", "ne", "sw", "se"].map((handle) => {
                  const handleStyle = {
                    position: "absolute",
                    width: "10px",
                    height: "10px",
                    background: "rgb(181 98 44)",
                    border: "2px solid white",
                    borderRadius: "2px",
                    zIndex: 2,
                    cursor:
                      handle === "nw"
                        ? "nwse-resize"
                        : handle === "ne"
                          ? "nesw-resize"
                          : handle === "sw"
                            ? "nesw-resize"
                            : "nwse-resize",
                  };

                  if (handle === "nw") {
                    handleStyle.left = "-5px";
                    handleStyle.top = "-5px";
                  } else if (handle === "ne") {
                    handleStyle.right = "-5px";
                    handleStyle.top = "-5px";
                  } else if (handle === "sw") {
                    handleStyle.left = "-5px";
                    handleStyle.bottom = "-5px";
                  } else {
                    handleStyle.right = "-5px";
                    handleStyle.bottom = "-5px";
                  }

                  return (
                    <div
                      key={handle}
                      style={handleStyle}
                      onPointerDown={(event) => {
                        event.stopPropagation();
                        onSelectBox(index);
                        setDragState({
                          mode: "resize",
                          handle,
                          index,
                          origin: { ...box },
                        });
                      }}
                    />
                  );
                })
              : null}
          </div>
        ))}

        {draftBox ? (
          <div
            style={{
              ...boxStyle(draftBox, width, height),
              position: "absolute",
              border: "2px dashed rgb(181 98 44)",
              background: "rgba(181, 98, 44, 0.2)",
            }}
          />
        ) : null}
      </div>
    </div>
  );
}

function StaticPagePreview({ page, src, alt }) {
  const width = Number(page?.width) || 0;
  const height = Number(page?.height) || 0;

  if (!page || !src || width <= 0 || height <= 0) {
    return <span className="text-sm text-slate-500">No preview</span>;
  }

  return (
    <div
      className="w-full overflow-hidden rounded-xl"
      style={{
        position: "relative",
        aspectRatio: `${width} / ${height}`,
      }}
    >
      <img
        className="h-full w-full object-fill"
        src={src}
        alt={alt}
        draggable="false"
        style={{
          position: "absolute",
          inset: "0",
          width: "100%",
          height: "100%",
        }}
      />
    </div>
  );
}

export default function App() {
  const [submissionFiles, setSubmissionFiles] = useState([]);
  const [ocrEngine, setOcrEngine] = useState("tesseract");
  const [report, setReport] = useState(null);
  const [selectedPageIndex, setSelectedPageIndex] = useState(0);
  const [showText, setShowText] = useState(false);
  const [editedBoxesByPage, setEditedBoxesByPage] = useState({});
  const [selectedBoxIndex, setSelectedBoxIndex] = useState(-1);
  const [progressValue, setProgressValue] = useState(0);
  const [progressLabel, setProgressLabel] = useState("");
  const [status, setStatus] = useState("Select files and run.");
  const [isRunning, setIsRunning] = useState(false);

  const results = report?.results || [];
  const selectedResult = results[0] || null;
  const visualPages = selectedResult?.visualPages || [];
  const selectedPage = visualPages[selectedPageIndex] || null;
  const pageKey = selectedResult && selectedPage ? `${selectedResult.fileName}:${selectedPage.pageNumber}` : "";
  const pageWidth = Number(selectedPage?.width) || 0;
  const pageHeight = Number(selectedPage?.height) || 0;
  const sourceBoxes = pageKey ? editedBoxesByPage[pageKey] || selectedPage?.redactionBoxes || [] : [];
  const currentBoxes = sourceBoxes
    .map((box) => normalizeBox(box, pageWidth, pageHeight))
    .filter(Boolean);

  useEffect(() => {
    setSelectedBoxIndex(-1);
  }, [pageKey]);

  function updateBoxes(nextBoxes) {
    if (!pageKey || !selectedPage) return;
    const normalized = nextBoxes
      .map((box) => normalizeBox(box, pageWidth, pageHeight))
      .filter(Boolean);
    setEditedBoxesByPage((current) => ({
      ...current,
      [pageKey]: normalized,
    }));
  }

  function handleFileSelection(event) {
    const nextFiles = Array.from(event.target.files || []);
    setSubmissionFiles(nextFiles);
    startTransition(() => {
      setReport(null);
      setSelectedPageIndex(0);
      setEditedBoxesByPage({});
      setSelectedBoxIndex(-1);
    });
    setShowText(false);
    setProgressValue(0);
    setProgressLabel("");
    setStatus(
      nextFiles.length > 0
        ? "Files selected. Run redaction to generate a preview."
        : "Select files and run."
    );
  }

  async function handleRun() {
    if (submissionFiles.length === 0) {
      setStatus("Select at least one file.");
      return;
    }

    setIsRunning(true);
    setProgressValue(0);
    setProgressLabel("Preparing files...");
    setStatus("Processing files...");

    try {
      const nextReport = await runLocalRedaction({
        mode: inferMode(submissionFiles),
        visualMethod: "hybrid",
        ocrEngine,
        files: submissionFiles,
        roster: [],
        requireManualReview: false,
        onProgress(progress = {}) {
          if (Number.isFinite(progress.value)) {
            setProgressValue(clamp(progress.value, 0, 1));
          }
          if (progress.label) {
            setProgressLabel(progress.label);
          }
        },
      });

      startTransition(() => {
        setReport(nextReport);
        setSelectedPageIndex(0);
        setEditedBoxesByPage({});
        setSelectedBoxIndex(-1);
      });

      setStatus(
        `${nextReport.processedFiles} file${nextReport.processedFiles === 1 ? "" : "s"}, ${nextReport.totalFindings} finding${nextReport.totalFindings === 1 ? "" : "s"}.`
      );
      setProgressValue(1);
      setProgressLabel("Complete");
    } catch (error) {
      setStatus(`Run failed: ${error.message}`);
      setProgressLabel("Run failed");
    } finally {
      setIsRunning(false);
    }
  }

  return (
    <div className="min-h-screen">
      <div className="mx-auto flex w-[min(100%,80vw)] max-w-none flex-col gap-6 px-4 py-6 sm:px-6 lg:px-8">
        <header className="field-shell p-6">
          <div className="space-y-3">
            <h1 className="font-display text-3xl font-semibold tracking-tight text-ink sm:text-4xl">
              Client-side PII redaction
            </h1>
            <p className="max-w-3xl text-sm leading-6 text-slate-600 sm:text-base">
              Upload files, run redaction, review the output. Files stay in the browser.
            </p>
            <p className="text-sm font-medium text-slate-500">{status}</p>
          </div>
        </header>

        <section className="field-shell p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="font-display text-xl font-semibold text-ink">Upload</h2>
              <p className="mt-1 text-sm text-slate-600">
                Choose files and run redaction in the browser.
              </p>
            </div>
            {report ? (
              <p className="text-sm font-medium text-slate-500">
                {report.processedFiles} file{report.processedFiles === 1 ? "" : "s"}, {report.totalFindings} finding
                {report.totalFindings === 1 ? "" : "s"}.
              </p>
            ) : null}
          </div>

          <div className="mt-5 grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(10rem,14rem)_auto] md:items-end">
            <label className="grid gap-2 text-sm font-medium text-slate-700">
              Select files
              <input
                className="field-control file:mr-4 file:rounded-lg file:border-0 file:bg-brand file:px-3 file:py-2 file:text-sm file:font-semibold file:text-white"
                type="file"
                multiple
                onChange={handleFileSelection}
              />
            </label>

            <label className="grid gap-2 text-sm font-medium text-slate-700">
              OCR engine
              <select
                className="field-control"
                value={ocrEngine}
                onChange={(event) => setOcrEngine(event.target.value)}
                disabled={isRunning}
              >
                <option value="tesseract">Tesseract.js</option>
                <option value="scribe">Scribe.js</option>
              </select>
            </label>

            <button
              className="relative overflow-hidden rounded-xl border border-brand bg-white px-5 py-3 text-sm font-semibold text-brand transition disabled:cursor-not-allowed disabled:opacity-70 md:min-w-40"
              type="button"
              onClick={handleRun}
              disabled={isRunning}
            >
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 left-0 bg-brand transition-all duration-300"
                style={{ width: `${Math.round(clamp(progressValue, 0, 1) * 100)}%` }}
              />
              <span className="relative z-10 text-white mix-blend-difference">
                {isRunning ? (progressLabel || "Running...") : progressValue >= 1 ? "Complete" : "Run"}
              </span>
            </button>
          </div>

          <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-xs text-slate-500">
            <span>
              {submissionFiles.length > 0
                ? `${submissionFiles.length} file${submissionFiles.length === 1 ? "" : "s"} selected`
                : "No files selected"}
            </span>
            <span>Using {ocrEngine === "scribe" ? "Scribe.js" : "Tesseract.js"} OCR</span>
          </div>

          {isRunning || progressValue > 0 ? (
            <div className="mt-4 space-y-2 border-t border-frame pt-4">
              <div className="h-2 overflow-hidden rounded-full bg-slate-200">
                <div
                  className="h-full rounded-full bg-brand transition-all duration-300"
                  style={{ width: `${Math.max(6, Math.round(progressValue * 100))}%` }}
                />
              </div>
              <p className="text-xs font-medium text-slate-500">
                {progressLabel || "Processing..."} ({Math.round(progressValue * 100)}%)
              </p>
            </div>
          ) : null}

        </section>

        <section className="flex flex-col gap-6">
          <div className="flex flex-col gap-6">
            <section className="field-shell p-5">
              <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                <div>
                  <h2 className="font-display text-xl font-semibold text-ink">Preview</h2>
                  <p className="mt-1 text-sm text-slate-600">
                    {selectedResult
                      ? visualPages.length > 0
                        ? previewSummary(selectedPage, currentBoxes.length)
                        : "No visual preview for this file."
                      : "Run the tool to load a preview."}
                  </p>
                </div>

                <div className="flex flex-wrap items-end gap-3">
                  {visualPages.length > 1 ? (
                    <label className="grid gap-2 text-sm font-medium text-slate-700 md:min-w-56">
                      <span>
                        Page {selectedPage?.pageNumber || visualPages[selectedPageIndex]?.pageNumber || selectedPageIndex + 1}
                      </span>
                      <input
                        className="h-2 w-full cursor-pointer appearance-none rounded-full bg-slate-200 accent-brand"
                        type="range"
                        min="0"
                        max={String(Math.max(0, visualPages.length - 1))}
                        step="1"
                        value={String(selectedPageIndex)}
                        onChange={(event) => setSelectedPageIndex(Number(event.target.value))}
                      />
                    </label>
                  ) : null}

                  {selectedPage ? (
                    <>
                      <button
                        className="rounded-xl border border-frame bg-white px-4 py-2 text-sm font-semibold text-ink transition hover:bg-mist"
                        type="button"
                        onClick={() => {
                          updateBoxes(selectedPage.redactionBoxes || []);
                          setSelectedBoxIndex(-1);
                        }}
                      >
                        Reset page
                      </button>
                    </>
                  ) : null}
                </div>
              </div>

              <div className="mt-5 grid gap-4 lg:grid-cols-2">
                <div className="rounded-3xl border border-frame bg-mist p-4">
                  <h3 className="text-sm font-semibold text-slate-600">Original page</h3>
                  <div className="mt-4 flex min-h-[18rem] items-center justify-center overflow-hidden rounded-2xl border border-frame bg-white p-3">
                    <StaticPagePreview
                      page={selectedPage}
                      src={selectedPage?.layoutDebugDataUrl || selectedPage?.originalDataUrl}
                      alt="Original page preview"
                    />
                  </div>
                </div>

                <div className="rounded-3xl border border-frame bg-mist p-4">
                  <h3 className="text-sm font-semibold text-slate-600">Redacted page</h3>
                  <div className="mt-4 flex min-h-[18rem] items-center justify-center overflow-hidden rounded-2xl border border-frame bg-white p-3">
                    <EditableRedactionPreview
                      page={selectedPage}
                      boxes={currentBoxes}
                      selectedBoxIndex={selectedBoxIndex}
                      onSelectBox={setSelectedBoxIndex}
                      onChangeBoxes={updateBoxes}
                    />
                  </div>
                  {selectedPage ? (
                    <p className="mt-3 text-xs text-slate-500">
                      Drag on empty space to create a new box. Click a box to select it, then drag its corner notches
                      to resize or drag the box itself to move it.
                    </p>
                  ) : null}
                </div>
              </div>
            </section>

            <section className="field-shell p-5">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="font-display text-xl font-semibold text-ink">Text</h2>
                  <p className="mt-1 text-sm text-slate-600">
                    Show the extracted original and redacted text when needed.
                  </p>
                </div>
                <button
                  className="rounded-xl border border-frame bg-white px-4 py-2 text-sm font-semibold text-ink transition hover:bg-mist"
                  type="button"
                  onClick={() => setShowText((value) => !value)}
                >
                  {showText ? "Hide text" : "Show text"}
                </button>
              </div>

              {showText ? (
                <div className="mt-5 grid gap-6 lg:grid-cols-2">
                  <section>
                    <h3 className="font-display text-lg font-semibold text-ink">Original</h3>
                    <pre className="mt-4 min-h-[18rem] overflow-auto rounded-2xl border border-frame bg-slate-950 px-4 py-4 text-xs leading-6 text-slate-100">
                      {selectedResult?.original || ""}
                    </pre>
                  </section>

                  <section>
                    <h3 className="font-display text-lg font-semibold text-ink">Redacted</h3>
                    <pre className="mt-4 min-h-[18rem] overflow-auto rounded-2xl border border-frame bg-slate-950 px-4 py-4 text-xs leading-6 text-emerald-100">
                      {selectedResult?.redacted || ""}
                    </pre>
                  </section>
                </div>
              ) : null}
            </section>

          </div>
        </section>
      </div>
    </div>
  );
}
