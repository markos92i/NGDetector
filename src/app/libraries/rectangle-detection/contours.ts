/** Contour detection — Suzuki-Abe border following (RETR_LIST mode). */

export interface Contour {
  points: [number, number][];
  isHole: boolean;
}

export function findContours(F: Uint8ClampedArray | Int32Array, w: number, h: number): Contour[] {
  const data = new Int32Array(w * h);
  for (let i = 0; i < F.length; i++) data[i] = F[i] !== 0 ? 1 : 0;

  let nbd = 1;
  let lnbd = 1;
  const contours: Contour[] = [];

  for (let i = 0; i < h; i++) { data[i * w] = 0; data[i * w + w - 1] = 0; }
  for (let i = 0; i < w; i++) { data[i] = 0; data[(h - 1) * w + i] = 0; }

  for (let i = 1; i < h - 1; i++) {
    lnbd = 1;
    for (let j = 1; j < w - 1; j++) {
      if (data[i * w + j] === 0) continue;

      let i2: number, j2: number;
      let isHole: boolean;

      if (data[i * w + j] === 1 && data[i * w + (j - 1)] === 0) {
        nbd++; i2 = i; j2 = j - 1; isHole = false;
      } else if (data[i * w + j] >= 1 && data[i * w + j + 1] === 0) {
        nbd++; i2 = i; j2 = j + 1; isHole = true;
        if (data[i * w + j] > 1) lnbd = data[i * w + j];
      } else {
        if (data[i * w + j] !== 1) lnbd = Math.abs(data[i * w + j]);
        continue;
      }

      const contour: Contour = { points: [[j, i]], isHole };
      const i1j1 = cwNon0(data, w, i, j, i2, j2);

      if (i1j1 === null) {
        data[i * w + j] = -nbd;
        if (data[i * w + j] !== 1) lnbd = Math.abs(data[i * w + j]);
        contours.push(contour);
        continue;
      }

      const [i1, j1] = i1j1;
      i2 = i1; j2 = j1;
      let i3 = i, j3 = j;

      while (true) {
        const i4j4 = ccwNon0(data, w, i3, j3, i2, j2);
        if (i4j4 === null) break;
        const [i4, j4] = i4j4;

        contour.points.push([j4, i4]);

        if (data[i3 * w + j3 + 1] === 0) data[i3 * w + j3] = -nbd;
        else if (data[i3 * w + j3] === 1) data[i3 * w + j3] = nbd;

        if (i4 === i && j4 === j && i3 === i1 && j3 === j1) break;
        i2 = i3; j2 = j3; i3 = i4; j3 = j4;
      }

      if (data[i * w + j] !== 1) lnbd = Math.abs(data[i * w + j]);
      contours.push(contour);
    }
  }

  return contours;
}

/** Ramer-Douglas-Peucker for closed contours (iterative, matching OpenCV). */
export function approxPolyDP(contour: [number, number][], epsilon: number): [number, number][] {
  const count = contour.length;
  if (count <= 2) return [...contour];
  if (epsilon <= 0) return [...contour];

  const epsSq = epsilon * epsilon;
  let startIdx = 0, farthestIdx = 0;

  for (let iter = 0; iter < 3; iter++) {
    let maxDistSq = 0;
    for (let i = 1; i < count; i++) {
      const idx = (startIdx + i) % count;
      const dx = contour[idx][0] - contour[startIdx][0];
      const dy = contour[idx][1] - contour[startIdx][1];
      const distSq = dx * dx + dy * dy;
      if (distSq > maxDistSq) { maxDistSq = distSq; farthestIdx = idx; }
    }
    if (maxDistSq <= epsSq) return [contour[startIdx]];
    startIdx = farthestIdx;
  }

  let anchor1 = startIdx, anchor2 = 0, maxDistSq = 0;
  for (let i = 1; i < count; i++) {
    const idx = (anchor1 + i) % count;
    const dx = contour[idx][0] - contour[anchor1][0];
    const dy = contour[idx][1] - contour[anchor1][1];
    const distSq = dx * dx + dy * dy;
    if (distSq > maxDistSq) { maxDistSq = distSq; anchor2 = idx; }
  }

  const kept = new Uint8Array(count);
  kept[anchor1] = 1;
  kept[anchor2] = 1;

  const stack: { start: number; end: number }[] = [
    { start: anchor1, end: anchor2 },
    { start: anchor2, end: anchor1 },
  ];

  while (stack.length > 0) {
    const { start, end } = stack.pop()!;
    const sx = contour[start][0], sy = contour[start][1];
    const ex = contour[end][0], ey = contour[end][1];
    const cdx = ex - sx, cdy = ey - sy;
    const chordLenSq = cdx * cdx + cdy * cdy;

    let bestDistSq = 0, bestIdx = -1;
    let i = (start + 1) % count;

    while (i !== end) {
      const px = contour[i][0], py = contour[i][1];
      let distSq: number;
      if (chordLenSq === 0) {
        distSq = (px - sx) ** 2 + (py - sy) ** 2;
      } else {
        const cross = (py - sy) * cdx - (px - sx) * cdy;
        distSq = (cross * cross) / chordLenSq;
      }
      if (distSq > bestDistSq) { bestDistSq = distSq; bestIdx = i; }
      i = (i + 1) % count;
    }

    if (bestDistSq > epsSq && bestIdx !== -1) {
      kept[bestIdx] = 1;
      stack.push({ start, end: bestIdx });
      stack.push({ start: bestIdx, end });
    }
  }

  const result: [number, number][] = [];
  let idx = anchor1;
  for (let i = 0; i < count; i++) {
    if (kept[idx]) result.push(contour[idx]);
    idx = (idx + 1) % count;
  }
  return result;
}

export function contourPerimeter(points: [number, number][]): number {
  let perimeter = 0;
  for (let i = 0; i < points.length; i++) {
    const next = points[(i + 1) % points.length];
    const dx = next[0] - points[i][0], dy = next[1] - points[i][1];
    perimeter += Math.sqrt(dx * dx + dy * dy);
  }
  return perimeter;
}

export function contourArea(points: [number, number][]): number {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const j = (i + 1) % points.length;
    area += points[i][0] * points[j][1] - points[j][0] * points[i][1];
  }
  return Math.abs(area) / 2;
}

/** Convex hull — Andrew's monotone chain algorithm. */
export function convexHull(points: [number, number][]): [number, number][] {
  if (points.length < 3) return [...points];
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  const lower: [number, number][] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross2D(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }

  const upper: [number, number][] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross2D(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }

  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

export function isContourConvex(points: [number, number][]): boolean {
  if (points.length < 3) return false;
  let sign = 0;
  for (let i = 0; i < points.length; i++) {
    const p0 = points[i], p1 = points[(i + 1) % points.length], p2 = points[(i + 2) % points.length];
    const cross = (p1[0] - p0[0]) * (p2[1] - p1[1]) - (p1[1] - p0[1]) * (p2[0] - p1[0]);
    if (cross !== 0) {
      if (sign === 0) sign = cross > 0 ? 1 : -1;
      else if ((cross > 0 ? 1 : -1) !== sign) return false;
    }
  }
  return true;
}

// --- Internal: neighbor traversal ---

function cross2D(o: [number, number], a: [number, number], b: [number, number]): number {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

const NDI = [0, -1, -1, -1, 0, 1, 1, 1];
const NDJ = [1, 1, 0, -1, -1, -1, 0, 1];

function nID(i: number, j: number, id: number): [number, number] { return [i + NDI[id], j + NDJ[id]]; }

function nIdx(i0: number, j0: number, i: number, j: number): number {
  const di = i - i0, dj = j - j0;
  for (let k = 0; k < 8; k++) if (NDI[k] === di && NDJ[k] === dj) return k;
  return -1;
}

function cwNon0(data: Int32Array, w: number, i0: number, j0: number, i: number, j: number): [number, number] | null {
  const id = nIdx(i0, j0, i, j);
  for (let k = 0; k < 8; k++) {
    const kk = ((-k + id) % 8 + 8) % 8;
    const [ni, nj] = nID(i0, j0, kk);
    if (data[ni * w + nj] !== 0) return [ni, nj];
  }
  return null;
}

function ccwNon0(data: Int32Array, w: number, i0: number, j0: number, i: number, j: number): [number, number] | null {
  const id = nIdx(i0, j0, i, j);
  for (let k = 0; k < 8; k++) {
    const kk = ((k + id + 1) % 8 + 8) % 8;
    const [ni, nj] = nID(i0, j0, kk);
    if (data[ni * w + nj] !== 0) return [ni, nj];
  }
  return null;
}
