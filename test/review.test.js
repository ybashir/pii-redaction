import test from "node:test";
import assert from "node:assert/strict";
import { scoreResult, buildReviewQueue } from "../src/review.js";

test("scoreResult marks no findings as low confidence", () => {
  const score = scoreResult({ findings: [] });
  assert.equal(score.risk, "low");
  assert.equal(score.confidence <= 0.2, true);
});

test("scoreResult marks generic only as medium/high risk", () => {
  const score = scoreResult({ findings: [{ label: "genericId" }] });
  assert.equal(score.confidence < 0.75, true);
});

test("buildReviewQueue prioritizes required reviews", () => {
  const queue = buildReviewQueue([
    { fileName: "a", findings: [], findingCount: 0 },
    { fileName: "b", findings: [{ label: "genericId" }], findingCount: 1 },
  ]);

  assert.equal(queue[0].mustReview, true);
  assert.equal(queue[0].fileName, "b");
});
