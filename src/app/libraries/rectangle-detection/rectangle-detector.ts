/** Rectangle detection via Probabilistic Hough Transform + edge density scoring. */
import type { DetectedRectangle, DetectionOptions, RectangleCorners, Point } from './types';
import { canny } from './canny';

export type { DetectedRectangle, DetectionOptions, RectangleCorners, Point } from './types';

interface LineSegment { a: Point; b: Point }

// --- Temporal hysteresis state ---
let lastDetectedCorners: RectangleCorners | null = null;
let lastDetectedScore = 0;
let framesWithoutDetection = 0;
const HYSTERESIS_FACTOR = 0.7;
const MAX_FRAMES_PERSIST = 8;

// --- Xorshift32 PRNG ---
let xorState = 2463534242;
function xorshift32(): number {
  xorState ^= xorState << 13;
  xorState ^= xorState >>> 17;
  xorState ^= xorState << 5;
  return (xorState >>> 0) / 4294967296;
}

const DEFAULTS: Required<DetectionOptions> = {
  minimumSize: 0.05,
  minimumAspectRatio: 0.3,
  maximumAspectRatio: 1.0,
  quadratureTolerance: 30,
  maximumObservations: 1,
};

export function detectRectangles(
  image: ImageData,
  options?: DetectionOptions,
): DetectedRectangle[] {
  const opts = { ...DEFAULTS, ...options };
  const { width, height } = image;
  const frameArea = width * height;
  const minArea = frameArea * opts.minimumSize;

  const grayscale = toGrayscaleFast(image);
  const edges = canny(grayscale, width, height, 50, 200);

  const threshold = Math.max(width, height) / 6;
  const lines = pht(edges, width, height, threshold, 20, 2, 15);
  if (lines.length < 2) return applyHysteresis(null, 0);

  const intersections = getIntersections(lines, width, height);
  if (intersections.length < 2) return applyHysteresis(null, 0);

  const quads = getQuadrilaterals(intersections, width, height);

  let bestCandidate: DetectedRectangle | null = null;
  let bestScore = 0;

  for (const pts of quads) {
    const corners = sortCorners(pts);
    const area = quadAreaFast(corners);
    if (area < minArea || area > frameArea * 0.90) continue;

    const w = dist(corners.topLeft, corners.topRight);
    const h = dist(corners.topLeft, corners.bottomLeft);
    if (w === 0 || h === 0) continue;
    const ar = w > h ? h / w : w / h;
    if (ar < opts.minimumAspectRatio || ar > opts.maximumAspectRatio) continue;

    const score = scoreCandidate(corners, edges, grayscale, width, height, frameArea);
    if (score > bestScore) { bestScore = score; bestCandidate = { corners, area }; }
  }

  return applyHysteresis(bestCandidate, bestScore);
}

// --- Temporal hysteresis ---

function applyHysteresis(candidate: DetectedRectangle | null, score: number): DetectedRectangle[] {
  if (candidate && score > 0) {
    if (!lastDetectedCorners || score >= lastDetectedScore * HYSTERESIS_FACTOR) {
      lastDetectedCorners = candidate.corners;
      lastDetectedScore = score;
      framesWithoutDetection = 0;
    } else {
      candidate = { corners: lastDetectedCorners, area: quadAreaFast(lastDetectedCorners) };
      framesWithoutDetection = 0;
    }
  } else {
    framesWithoutDetection++;
    if (lastDetectedCorners && framesWithoutDetection <= MAX_FRAMES_PERSIST) {
      candidate = { corners: lastDetectedCorners, area: quadAreaFast(lastDetectedCorners) };
    } else {
      lastDetectedCorners = null;
      lastDetectedScore = 0;
    }
  }
  return candidate ? [candidate] : [];
}

// --- Candidate scoring ---

function scoreCandidate(
  corners: RectangleCorners, edges: Uint8ClampedArray,
  grayscale: Uint8ClampedArray, width: number, height: number, frameArea: number,
): number {
  const sides: [Point, Point][] = [
    [corners.topLeft, corners.topRight], [corners.topRight, corners.bottomRight],
    [corners.bottomRight, corners.bottomLeft], [corners.bottomLeft, corners.topLeft],
  ];

  // Edge density per side (early exit if any side is too weak)
  let minD = 1, sumD = 0;
  for (const [p0, p1] of sides) {
    const d = edgeDensity(p0, p1, edges, width, height);
    if (d < 0.15) return 0;
    if (d < minD) minD = d;
    sumD += d;
  }
  const edgeScore = minD * 0.6 + (sumD / 4) * 0.4;

  // Opposite sides proportion
  const tl = dist(corners.topLeft, corners.topRight);
  const bl = dist(corners.bottomLeft, corners.bottomRight);
  const ll = dist(corners.topLeft, corners.bottomLeft);
  const rl = dist(corners.topRight, corners.bottomRight);
  const prop = (Math.min(tl, bl) / Math.max(tl, bl)) * (Math.min(ll, rl) / Math.max(ll, rl));

  // Interior/exterior contrast
  const contrast = measureContrast(corners, grayscale, width, height);

  const areaNorm = quadAreaFast(corners) / frameArea;
  return edgeScore * prop * (1 + contrast * 0.5) * (1 + areaNorm * 0.2);
}

function edgeDensity(p0: Point, p1: Point, edges: Uint8ClampedArray, w: number, h: number): number {
  const len = dist(p0, p1);
  const numSamples = Math.max(5, Math.floor(len / 3));
  const dx = (p1.x - p0.x) / numSamples;
  const dy = (p1.y - p0.y) / numSamples;
  let hits = 0;

  for (let i = 0; i <= numSamples; i++) {
    const x = (p0.x + dx * i) | 0;
    const y = (p0.y + dy * i) | 0;
    if (x < 2 || x >= w - 2 || y < 2 || y >= h - 2) continue;
    if (edges[y * w + x] ||
        edges[(y - 1) * w + x] || edges[(y + 1) * w + x] ||
        edges[y * w + x - 1] || edges[y * w + x + 1] ||
        edges[(y - 1) * w + x - 1] || edges[(y - 1) * w + x + 1] ||
        edges[(y + 1) * w + x - 1] || edges[(y + 1) * w + x + 1]) {
      hits++;
    }
  }
  return hits / (numSamples + 1);
}

function measureContrast(corners: RectangleCorners, gray: Uint8ClampedArray, w: number, h: number): number {
  const cx = (corners.topLeft.x + corners.topRight.x + corners.bottomLeft.x + corners.bottomRight.x) / 4;
  const cy = (corners.topLeft.y + corners.topRight.y + corners.bottomLeft.y + corners.bottomRight.y) / 4;
  const pts = [corners.topLeft, corners.topRight, corners.bottomRight, corners.bottomLeft];

  let intSum = 0, intN = 0;
  for (const p of pts) {
    const sx = (cx + (p.x - cx) * 0.3) | 0;
    const sy = (cy + (p.y - cy) * 0.3) | 0;
    if (sx >= 0 && sx < w && sy >= 0 && sy < h) { intSum += gray[sy * w + sx]; intN++; }
  }

  let extSum = 0, extN = 0;
  for (let i = 0; i < 4; i++) {
    const mid = { x: (pts[i].x + pts[(i + 1) % 4].x) / 2, y: (pts[i].y + pts[(i + 1) % 4].y) / 2 };
    const sx = (cx + (mid.x - cx) * 1.3) | 0;
    const sy = (cy + (mid.y - cy) * 1.3) | 0;
    if (sx >= 0 && sx < w && sy >= 0 && sy < h) { extSum += gray[sy * w + sx]; extN++; }
  }

  if (intN === 0 || extN === 0) return 0;
  return Math.min(1, Math.abs(intSum / intN - extSum / extN) / 128);
}

// --- Probabilistic Hough Transform ---

function pht(
  image: Uint8ClampedArray, colCount: number, rowCount: number,
  threshold: number, minLineLength: number, maxLineGap: number, maxLines: number,
): LineSegment[] {
  const lines: LineSegment[] = [];
  const numAngleCells = 180;
  const theta = Math.PI / 180;
  const numrho = ((colCount + rowCount) * 2 + 1) | 0;
  const rhoOffset = (numrho - 1) >> 1;

  const accum = new Int32Array(numAngleCells * numrho);
  const mask = new Uint8Array(colCount * rowCount);
  const nonZero: number[] = [];

  const cosT = new Float64Array(numAngleCells);
  const sinT = new Float64Array(numAngleCells);
  for (let i = 0; i < numAngleCells; i++) {
    cosT[i] = Math.cos(i * theta);
    sinT[i] = Math.sin(i * theta);
  }

  for (let y = 0; y < rowCount; y++) {
    for (let x = 0; x < colCount; x++) {
      const idx = y * colCount + x;
      if (image[idx] === 255) { nonZero.push(idx); mask[idx] = 1; }
    }
  }

  // Fisher-Yates shuffle
  for (let i = nonZero.length - 1; i > 0; i--) {
    const j = (xorshift32() * (i + 1)) | 0;
    const tmp = nonZero[i]; nonZero[i] = nonZero[j]; nonZero[j] = tmp;
  }

  for (let index = nonZero.length - 1; index >= 0; index--) {
    const flatIdx = nonZero[index];
    if (!mask[flatIdx]) continue;
    const col = flatIdx % colCount;
    const row = (flatIdx / colCount) | 0;

    let maxVal = threshold - 1;
    let maxT = 0;

    for (let t = 0; t < numAngleCells; t++) {
      const r = ((col * cosT[t] + row * sinT[t]) + 0.5) | 0;
      const aIdx = t * numrho + r + rhoOffset;
      accum[aIdx]++;
      if (accum[aIdx] > maxVal) { maxVal = accum[aIdx]; maxT = t; }
    }

    if (maxVal < threshold) continue;

    const lineEnds: [number, number][] = [[col, row], [col, row]];
    const shift = 16;
    const a = -sinT[maxT];
    const b = cosT[maxT];
    let x0 = col, y0 = row;
    let dx0: number, dy0: number, isWX: boolean;

    if (Math.abs(a) > Math.abs(b)) {
      isWX = true; dx0 = a > 0 ? 1 : -1;
      dy0 = ((b * (1 << shift)) / Math.abs(a) + 0.5) | 0;
      y0 = (y0 << shift) + (1 << (shift - 1));
    } else {
      isWX = false; dy0 = b > 0 ? 1 : -1;
      dx0 = ((a * (1 << shift)) / Math.abs(b) + 0.5) | 0;
      x0 = (x0 << shift) + (1 << (shift - 1));
    }

    for (let k = 0; k < 2; k++) {
      let gap = 0, x = x0, y = y0, dx = dx0, dy = dy0;
      if (k) { dx = -dx; dy = -dy; }
      for (; ; x += dx, y += dy) {
        const j1 = isWX ? x : x >> shift;
        const i1 = isWX ? y >> shift : y;
        if (j1 < 0 || j1 >= colCount || i1 < 0 || i1 >= rowCount) break;
        if (mask[i1 * colCount + j1]) { gap = 0; lineEnds[k] = [j1, i1]; }
        else if (++gap > maxLineGap) break;
      }
    }

    const good = Math.abs(lineEnds[1][0] - lineEnds[0][0]) >= minLineLength ||
                 Math.abs(lineEnds[1][1] - lineEnds[0][1]) >= minLineLength;

    for (let k = 0; k < 2; k++) {
      let x = x0, y = y0, dx = dx0, dy = dy0;
      if (k) { dx = -dx; dy = -dy; }
      for (; ; x += dx, y += dy) {
        const j1 = isWX ? x : x >> shift;
        const i1 = isWX ? y >> shift : y;
        if (j1 < 0 || j1 >= colCount || i1 < 0 || i1 >= rowCount) break;
        const mIdx = i1 * colCount + j1;
        if (mask[mIdx]) {
          if (good) {
            for (let t = 0; t < numAngleCells; t++) {
              const r = ((j1 * cosT[t] + i1 * sinT[t]) + 0.5) | 0;
              accum[t * numrho + r + rhoOffset]--;
            }
          }
          mask[mIdx] = 0;
        }
        if (i1 === lineEnds[k][1] && j1 === lineEnds[k][0]) break;
      }
    }

    if (good) {
      lines.push({ a: { x: lineEnds[0][0], y: lineEnds[0][1] }, b: { x: lineEnds[1][0], y: lineEnds[1][1] } });
      if (lines.length >= maxLines) return lines;
    }
  }
  return lines;
}

// --- Quadrilateral assembly ---

function getIntersections(lines: LineSegment[], w: number, h: number): [LineSegment, LineSegment][] {
  const out: [LineSegment, LineSegment][] = [];
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const p = lineIntersect(lines[i], lines[j]);
      if (p && p.x >= 0 && p.x <= w && p.y >= 0 && p.y <= h) out.push([lines[i], lines[j]]);
    }
  }
  return out;
}

function getQuadrilaterals(corners: [LineSegment, LineSegment][], w: number, h: number): Point[][] {
  const quads: Point[][] = [];
  for (let i = 0; i < corners.length; i++) {
    for (let j = i + 1; j < corners.length; j++) {
      const [r1, r2] = corners[i], [r3, r4] = corners[j];
      const pA = lineIntersect(r1, r2), pB = lineIntersect(r3, r4);
      const pC = lineIntersect(r1, r3) || lineIntersect(r1, r4);
      const pD = lineIntersect(r2, r4) || lineIntersect(r2, r3);
      if (!pA || !pB || !pC || !pD) continue;
      if (!ib(pA, w, h) || !ib(pB, w, h) || !ib(pC, w, h) || !ib(pD, w, h)) continue;

      const A = cAngle(pC, pD, pA), B = cAngle(pC, pD, pB);
      const C = cAngle(pA, pB, pC), D = cAngle(pA, pB, pD);
      if (A > 120 || B > 120 || C > 120 || D > 120 || A < 60 || B < 60 || C < 60 || D < 60) continue;

      const total = A + B + C + D;
      if (total > 359 && total < 361) quads.push([pA, pB, pC, pD]);
    }
  }
  return quads;
}

// --- Geometry utilities ---

function lineIntersect(a: LineSegment, b: LineSegment): Point | null {
  const d = (b.b.y - b.a.y) * (a.b.x - a.a.x) - (b.b.x - b.a.x) * (a.b.y - a.a.y);
  if (d === 0) return null;
  const ua = ((b.b.x - b.a.x) * (a.a.y - b.a.y) - (b.b.y - b.a.y) * (a.a.x - b.a.x)) / d;
  return { x: a.a.x + ua * (a.b.x - a.a.x), y: a.a.y + ua * (a.b.y - a.a.y) };
}

function cAngle(p0: Point, p1: Point, c: Point): number {
  const a2 = (c.x - p0.x) ** 2 + (c.y - p0.y) ** 2;
  const b2 = (c.x - p1.x) ** 2 + (c.y - p1.y) ** 2;
  const c2 = (p1.x - p0.x) ** 2 + (p1.y - p0.y) ** 2;
  const cos = (a2 + b2 - c2) / (2 * Math.sqrt(a2 * b2));
  return Math.acos(Math.max(-1, Math.min(1, cos))) * 57.2957795;
}

function sortCorners(points: Point[]): RectangleCorners {
  let l = Infinity, r = -Infinity, t = Infinity, b = -Infinity;
  for (const p of points) { if (p.x < l) l = p.x; if (p.x > r) r = p.x; if (p.y < t) t = p.y; if (p.y > b) b = p.y; }
  return {
    topLeft: closest(points, l, t), topRight: closest(points, r, t),
    bottomLeft: closest(points, l, b), bottomRight: closest(points, r, b),
  };
}

function closest(pts: Point[], tx: number, ty: number): Point {
  let best = pts[0], bd = (pts[0].x - tx) ** 2 + (pts[0].y - ty) ** 2;
  for (let i = 1; i < pts.length; i++) {
    const d = (pts[i].x - tx) ** 2 + (pts[i].y - ty) ** 2;
    if (d < bd) { bd = d; best = pts[i]; }
  }
  return best;
}

function dist(a: Point, b: Point): number { return Math.hypot(a.x - b.x, a.y - b.y); }

function quadAreaFast(c: RectangleCorners): number {
  return Math.abs(
    (c.topLeft.x * c.topRight.y - c.topRight.x * c.topLeft.y) +
    (c.topRight.x * c.bottomRight.y - c.bottomRight.x * c.topRight.y) +
    (c.bottomRight.x * c.bottomLeft.y - c.bottomLeft.x * c.bottomRight.y) +
    (c.bottomLeft.x * c.topLeft.y - c.topLeft.x * c.bottomLeft.y)
  ) / 2;
}

function ib(p: Point, w: number, h: number): boolean { return p.x >= 0 && p.x <= w && p.y >= 0 && p.y <= h; }

function toGrayscaleFast(image: ImageData): Uint8ClampedArray {
  const { width, height, data } = image;
  const out = new Uint8ClampedArray(width * height);
  let s = 0, d = 0;
  const len = width * height;
  for (let i = 0; i < len; i++) {
    out[d++] = (data[s] * 77 + data[s + 1] * 150 + data[s + 2] * 29) >> 8;
    s += 4;
  }
  return out;
}
