import test from "node:test";
import assert from "node:assert/strict";
import { redactText } from "../src/heuristics.js";

test("redacts basic pii patterns", () => {
  const input = "Name: Alex Doe Email: alex@example.edu UIN: 12345678";
  const out = redactText(input);

  assert.match(out.redacted, /\[REDACTED\]/);
  assert.equal(out.redacted.includes("alex@example.edu"), false);
  assert.equal(out.redacted.includes("12345678"), false);
  assert.equal(out.findings.length >= 1, true);
});

test("redacts roster entries", () => {
  const input = "Student Jane Roe submitted work.";
  const rosterMatchers = {
    names: [/\bJane Roe\b/g],
    emails: [],
    ids: [],
  };

  const out = redactText(input, rosterMatchers);
  assert.equal(out.redacted.includes("Jane Roe"), false);
  assert.equal(out.findings.some((f) => f.label === "rosterName"), true);
});

test("redacts OCR-noisy name and id lines", () => {
  const input = "Name: oder Pe\nui. HOG 79299¢\nother text";
  const out = redactText(input);

  assert.equal(out.redacted.includes("oder Pe"), false);
  assert.equal(out.redacted.includes("HOG 79299¢"), false);
  assert.equal(out.findings.some((f) => f.label === "nameLine"), true);
  assert.equal(out.findings.some((f) => f.label === "idLine"), true);
});

test("redacts netid-style labeled lines", () => {
  const input = "UIC NetD: abc123@uic.edu\nother text";
  const out = redactText(input);

  assert.equal(out.redacted.includes("abc123@uic.edu"), false);
  assert.equal(out.findings.some((f) => f.label === "idLine"), true);
});

test("redacts uid-style labeled lines", () => {
  const input = "UID: [ol A XX Xe]\nother text";
  const out = redactText(input);

  assert.equal(out.redacted.includes("[ol A XX Xe]"), false);
  assert.equal(out.findings.some((f) => f.label === "idLine"), true);
});

test("redacts top standalone name-like OCR lines", () => {
  const input = "Aresha Syed\nHomework 4\nCS301";
  const out = redactText(input);

  assert.equal(out.redacted.includes("Aresha Syed"), false);
  assert.equal(out.findings.some((f) => f.label === "nameLine"), true);
});

test("redacts top standalone names with extracted page prefix", () => {
  const input = "[Page 1] Aresha Syed\nHomework 4\nCS301";
  const out = redactText(input);

  assert.equal(out.redacted.includes("Aresha Syed"), false);
  assert.equal(out.findings.some((f) => f.label === "nameLine"), true);
});

test("redacts OCR-noisy top standalone names with page prefix", () => {
  const input = "[Page 1] . Alex Accor\ness\nother text";
  const out = redactText(input);

  assert.equal(out.redacted.includes("Alex Accor"), false);
  assert.equal(out.redacted.includes("\ness\n"), false);
  assert.equal(out.findings.some((f) => f.label === "nameLine"), true);
});

test("redacts signature lines", () => {
  const input = "Signature: Carter Bell\nmore text";
  const out = redactText(input);

  assert.equal(out.redacted.includes("Carter Bell"), false);
  assert.equal(out.findings.some((f) => f.label === "signatureLine"), true);
});
