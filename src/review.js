const LABEL_WEIGHTS = {
  email: 0.95,
  uin: 0.95,
  genericId: 0.7,
  rosterName: 0.9,
  rosterEmail: 0.95,
  rosterId: 0.92,
  nameLine: 0.88,
  idLine: 0.9,
  name: 0.9,
  id: 0.92,
  signature: 0.86,
  idCard: 0.78,
  topHandwriting: 0.62,
};

function clamp(num, min, max) {
  return Math.min(max, Math.max(min, num));
}

export function scoreResult(result) {
  const findings = result.findings || [];
  if (findings.length === 0) {
    return {
      confidence: 0.15,
      risk: "low",
      reasons: ["no-findings"],
    };
  }

  let total = 0;
  const reasons = [];

  for (const finding of findings) {
    const weight = LABEL_WEIGHTS[finding.label] || 0.5;
    total += weight;
    reasons.push(finding.label);
  }

  const avg = clamp(total / findings.length, 0, 1);
  const densityPenalty = findings.length > 25 ? 0.12 : findings.length > 12 ? 0.06 : 0;
  const confidence = clamp(avg - densityPenalty, 0, 1);

  let risk = "low";
  if (confidence < 0.55) risk = "high";
  else if (confidence < 0.75) risk = "medium";

  return {
    confidence,
    risk,
    reasons,
  };
}

export function buildReviewQueue(results, opts = {}) {
  const requireManualReview = Boolean(opts.requireManualReview);

  return results
    .map((result) => {
      const score = scoreResult(result);
      const mustReview = requireManualReview || score.risk !== "low";

      return {
        ...result,
        confidence: score.confidence,
        risk: score.risk,
        reviewReasons: score.reasons,
        mustReview,
      };
    })
    .sort((a, b) => {
      if (a.mustReview !== b.mustReview) return a.mustReview ? -1 : 1;
      return a.confidence - b.confidence;
    });
}
