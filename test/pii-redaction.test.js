import test from "node:test";
import assert from "node:assert/strict";
import { detectPiiRedaction } from "../src/pii-redaction.js";

function buildCanvas(width = 1445, height = 2000) {
  return {
    width,
    height,
    getContext() {
      return null;
    },
  };
}

function word(text, x0, y0, x1, y1, line_num) {
  return {
    text,
    bbox: { x0, y0, x1, y1 },
    block_num: 1,
    par_num: 1,
    line_num,
  };
}

test("expands labeled name boxes beyond partial OCR tokens", () => {
  const canvas = buildCanvas();
  const words = [
    word("Student", 620, 402, 710, 434, 1),
    word("Name:", 720, 402, 880, 434, 1),
    word("Maria", 935, 402, 1000, 434, 1),
    word("Pelaez", 1005, 402, 1065, 434, 1),
    word("Student", 620, 475, 710, 508, 2),
    word("ID:", 720, 475, 790, 508, 2),
    word("RUID", 811, 475, 870, 508, 2),
    word("204007246", 875, 475, 999, 508, 2),
  ];

  const result = detectPiiRedaction(canvas, { words }, { pageNumber: 1 });
  const nameDetection = result.detections.find((d) => d.type === "name");

  assert.ok(nameDetection);
  assert.equal(nameDetection.box.x0 < 935, true);
  assert.equal(nameDetection.box.x1 > 1069, true);
});

test("prefers OCR top-name fallback over title-like top handwriting", () => {
  const canvas = buildCanvas(1548, 2010);
  const words = [
    word("Adiiya", 110, 28, 190, 54, 1),
    word("Saisiva", 206, 29, 292, 54, 1),
    word("CS", 620, 168, 660, 206, 2),
    word("151:", 668, 168, 732, 206, 2),
    word("Homework", 744, 168, 872, 206, 2),
    word("3", 902, 168, 912, 206, 2),
  ];

  const result = detectPiiRedaction(canvas, { words }, { pageNumber: 1 });
  const topNameDetection = result.detections.find((d) => d.type === "topStandaloneName");

  assert.ok(topNameDetection);
  assert.equal(topNameDetection.box.x1 < 400, true);
  assert.equal(result.detections.some((d) => d.type === "topHandwriting"), false);
});

test("extends top standalone name boxes to include short left-aligned header lines below", () => {
  const canvas = buildCanvas(1200, 1800);
  const words = [
    word("Alex", 190, 150, 255, 180, 1),
    word("AccoAo", 270, 150, 365, 180, 1),
    word("US", 194, 184, 224, 212, 2),
    word("151", 236, 184, 278, 212, 2),
    word("4/12/23", 195, 218, 296, 246, 3),
    word("Homework", 510, 300, 680, 332, 4),
    word("6", 700, 300, 716, 332, 4),
  ];

  const result = detectPiiRedaction(canvas, { words }, { pageNumber: 1 });
  const topNameDetection = result.detections.find((d) => d.type === "topStandaloneName");

  assert.ok(topNameDetection);
  assert.equal(topNameDetection.box.y1 >= 246, true);
  assert.equal(topNameDetection.box.x1 < 420, true);
});

test("uses the full post-label span for mixed netid and uin lines", () => {
  const canvas = buildCanvas(1445, 2000);
  const words = [
    word("Name:", 470, 372, 560, 421, 1),
    word("Arsan", 590, 372, 690, 421, 1),
    word("Ahmed", 700, 372, 820, 421, 1),
    word("UIC", 470, 444, 520, 488, 2),
    word("NetID:", 530, 444, 670, 488, 2),
    word("_($BLLAUAR/", 690, 444, 778, 488, 2),
    word("someone28", 790, 444, 925, 488, 2),
    word("@uic.edu", 935, 444, 1085, 488, 2),
    word("UIN:", 470, 518, 540, 548, 3),
    word("663563415", 700, 518, 1080, 548, 3),
  ];

  const result = detectPiiRedaction(canvas, { words }, { pageNumber: 1 });
  const idDetections = result.detections.filter((d) => d.type === "id");

  assert.equal(idDetections.length >= 2, true);
  assert.equal(idDetections.some((d) => d.box.x0 <= 694 && d.box.x1 >= 1080), true);
  assert.equal(idDetections.some((d) => d.box.x0 <= 704 && d.box.x1 >= 1080), true);
});

test("keeps estimated id boxes when OCR only finds a tiny tail fragment", () => {
  const canvas = buildCanvas(620, 900);
  const words = [
    word("UID:", 72, 236, 126, 258, 1),
    word("[", 136, 236, 140, 258, 1),
    word("ol", 142, 236, 160, 258, 1),
  ];

  const result = detectPiiRedaction(canvas, { words }, { pageNumber: 1 });
  const idDetection = result.detections.find((d) => d.type === "id");

  assert.ok(idDetection);
  assert.equal(idDetection.box.x0 <= 136, true);
  assert.equal(idDetection.box.x1 > 220, true);
});

test("ignores bare id tokens in the middle of handwritten equation lines", () => {
  const canvas = buildCanvas(1600, 2200);
  const words = [
    word("Tt5", 1090, 1600, 1160, 1638, 1),
    word("=", 1172, 1600, 1190, 1638, 1),
    word("Pt5", 1202, 1600, 1272, 1638, 1),
    word("id", 1288, 1600, 1320, 1638, 1),
    word("0.487", 1332, 1600, 1405, 1638, 1),
    word("605", 1418, 1600, 1468, 1638, 1),
  ];

  const result = detectPiiRedaction(canvas, { words }, { pageNumber: 5 });

  assert.equal(result.detections.some((d) => d.type === "id"), false);
  assert.equal(result.boxes.length, 0);
});
