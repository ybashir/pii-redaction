import { DefaultPatterns, RedactionToken } from "./constants.js";

const TOP_META_IGNORE_PATTERN = /\b(homework|problem|exam|midterm|final|section|cs\d+|due|gradescope|instructions?|scanned)\b/i;
const NAME_WORD_PATTERN = /^[A-Za-z][A-Za-z'`.-]*$/;
const PAGE_PREFIX_PATTERN = /^\s*\[?\s*page\s*\d+\s*\]?\s*/i;
const NAME_CONTINUATION_PATTERN = /^[A-Za-z]{1,6}$/;
const NAME_TOKEN_IGNORE_PATTERN =
  /^(homework|homewk|hmwk|problem|exam|midterm|final|section|assignment|solution|solutions|page|name|student|hw|white|paper|report|notes|lecture|example|question|questions|answer|answers)$/i;

function replaceAllWithToken(input, regex, findings, label) {
  return input.replace(regex, (match) => {
    findings.push({ label, value: match });
    return RedactionToken;
  });
}

function replaceLabeledLineWithToken(input, regex, findings, label) {
  return input.replace(regex, (match, prefix, value) => {
    const trimmed = (value || "").trim();
    if (!trimmed) return match;
    findings.push({ label, value: trimmed });
    return `${prefix}${RedactionToken}`;
  });
}

function isLikelyStandaloneName(line) {
  const raw = String(line || "").replace(PAGE_PREFIX_PATTERN, "").trim();
  if (!raw || raw.length > 30) return false;
  if (TOP_META_IGNORE_PATTERN.test(raw)) return false;
  const specialCount = (raw.match(/[^A-Za-z\s'`.-]/g) || []).length;
  if (specialCount > 1) return false;

  const normalized = raw.replace(/^[^A-Za-z]+/, "").replace(/[:;,]+/g, " ");
  const digitCount = (normalized.match(/\d/g) || []).length;
  if (digitCount > 1) return false;

  const words = normalized
    .split(/\s+/)
    .map((w) => w.replace(/[^A-Za-z'`.-]/g, ""))
    .filter(Boolean);

  if (words.length < 2 || words.length > 3) return false;
  const valid = words.filter(
    (w) => NAME_WORD_PATTERN.test(w) && w.length >= 2 && !NAME_TOKEN_IGNORE_PATTERN.test(w)
  );
  if (valid.length !== words.length) return false;
  const longWords = valid.filter((w) => w.length >= 3);
  const shortWords = valid.filter((w) => w.length <= 2);
  if (longWords.length < 1) return false;
  if (shortWords.length > 1) return false;
  return true;
}

function redactTopStandaloneNameLines(input, findings) {
  const lines = String(input || "").split("\n");
  const scanLimit = Math.min(lines.length, 3);

  for (let i = 0; i < scanLimit; i += 1) {
    const line = lines[i];
    if (!isLikelyStandaloneName(line)) continue;
    findings.push({ label: "nameLine", value: line.trim() });
    lines[i] = RedactionToken;
    if (i + 1 < scanLimit) {
      const maybeContinuation = String(lines[i + 1] || "").trim();
      if (NAME_CONTINUATION_PATTERN.test(maybeContinuation) && !TOP_META_IGNORE_PATTERN.test(maybeContinuation)) {
        findings.push({ label: "nameLine", value: maybeContinuation });
        lines[i + 1] = RedactionToken;
      }
    }
  }

  return lines.join("\n");
}

export function redactText(text, rosterMatchers = { names: [], emails: [], ids: [] }) {
  const findings = [];
  let redacted = text;

  // Handle OCR-noisy identity lines before atomic token matching.
  redacted = replaceLabeledLineWithToken(
    redacted,
    /((?:^|\n)\s*(?:name|student\s*name)\b\s*[:.;-]?\s*)([^\n]+)/gi,
    findings,
    "nameLine"
  );
  redacted = replaceLabeledLineWithToken(
    redacted,
    /((?:^|\n)\s*(?:uid|uin|u[\W_]*i(?:[\W_]*d|[\W_]*n)?|student\s*id|id)\b\s*[:#.;-]?\s*)([^\n]+)/gi,
    findings,
    "idLine"
  );
  redacted = replaceLabeledLineWithToken(
    redacted,
    /((?:^|\n)\s*(?:net[\W_]*i[\W_]*d|net[\W_]*d|uic\s*net[\W_]*i?\s*d|ruid)\b\s*[:#.;-]?\s*)([^\n]+)/gi,
    findings,
    "idLine"
  );
  redacted = replaceLabeledLineWithToken(
    redacted,
    /((?:^|\n)\s*(?:signature|signed\s*by)\b\s*[:#.;-]?\s*)([^\n]+)/gi,
    findings,
    "signatureLine"
  );
  redacted = redactTopStandaloneNameLines(redacted, findings);

  redacted = replaceAllWithToken(redacted, DefaultPatterns.email, findings, "email");
  redacted = replaceAllWithToken(redacted, DefaultPatterns.uin, findings, "uin");
  redacted = replaceAllWithToken(redacted, DefaultPatterns.genericId, findings, "genericId");

  for (const re of rosterMatchers.names || []) {
    redacted = replaceAllWithToken(redacted, re, findings, "rosterName");
  }

  for (const re of rosterMatchers.emails || []) {
    redacted = replaceAllWithToken(redacted, re, findings, "rosterEmail");
  }

  for (const re of rosterMatchers.ids || []) {
    redacted = replaceAllWithToken(redacted, re, findings, "rosterId");
  }

  return { redacted, findings };
}
