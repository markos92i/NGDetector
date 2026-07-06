/**
 * Canny edge detection (L1 norm, integer tangent NMS, DFS hysteresis).
 * Matches OpenCV 4.x canny.cpp behavior.
 */

export function computeAdaptiveThresholds(src: Uint8ClampedArray): { low: number; high: number } {
  const hist = new Uint32Array(256);
  for (let i = 0; i < src.length; i++) hist[src[i]]++;

  const half = src.length / 2;
  let count = 0;
  let median = 128;
  for (let i = 0; i < 256; i++) {
    count += hist[i];
    if (count >= half) { median = i; break; }
  }

  const sigma = 0.33;
  return {
    low: Math.max(30, Math.round((1.0 - sigma) * median)),
    high: Math.max(80, Math.round((1.0 + sigma) * median)),
  };
}

export function canny(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  lowThreshold: number,
  highThreshold: number,
): Uint8ClampedArray {
  const size = width * height;
  const dx = new Int16Array(size);
  const dy = new Int16Array(size);
  computeSobel(src, width, height, dx, dy);
  const suppressed = nonMaxSuppression(dx, dy, width, height);
  return hysteresis(suppressed, width, height, lowThreshold, highThreshold);
}

// --- Sobel 3×3 ---

function computeSobel(
  src: Uint8ClampedArray, width: number, height: number,
  dx: Int16Array, dy: Int16Array,
): void {
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      const p00 = src[(y - 1) * width + (x - 1)];
      const p01 = src[(y - 1) * width + x];
      const p02 = src[(y - 1) * width + (x + 1)];
      const p10 = src[y * width + (x - 1)];
      const p12 = src[y * width + (x + 1)];
      const p20 = src[(y + 1) * width + (x - 1)];
      const p21 = src[(y + 1) * width + x];
      const p22 = src[(y + 1) * width + (x + 1)];
      dx[idx] = -p00 + p02 - 2 * p10 + 2 * p12 - p20 + p22;
      dy[idx] = -p00 - 2 * p01 - p02 + p20 + 2 * p21 + p22;
    }
  }
}

// --- Non-maximum suppression (L1 magnitude, integer tangent) ---

function nonMaxSuppression(
  dx: Int16Array, dy: Int16Array, width: number, height: number,
): Int32Array {
  const size = width * height;
  const magnitude = new Int32Array(size);
  const output = new Int32Array(size);

  for (let i = 0; i < size; i++) {
    magnitude[i] = Math.abs(dx[i]) + Math.abs(dy[i]);
  }

  const TG22 = 13573;

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      const m = magnitude[idx];
      if (m === 0) continue;

      const xs = dx[idx];
      const ys = dy[idx];
      const absX = Math.abs(xs);
      const yShifted = Math.abs(ys) << 15;
      const tg22x = absX * TG22;

      let isMax = false;

      if (yShifted < tg22x) {
        isMax = m > magnitude[idx - 1] && m >= magnitude[idx + 1];
      } else {
        const tg67x = tg22x + (absX << 16);
        if (yShifted > tg67x) {
          isMax = m > magnitude[(y - 1) * width + x] && m >= magnitude[(y + 1) * width + x];
        } else {
          const s = (xs ^ ys) < 0 ? -1 : 1;
          isMax = m > magnitude[(y - 1) * width + (x - s)] && m > magnitude[(y + 1) * width + (x + s)];
        }
      }

      if (isMax) output[idx] = m;
    }
  }

  return output;
}

// --- DFS hysteresis ---

function hysteresis(
  suppressed: Int32Array, width: number, height: number,
  lowThreshold: number, highThreshold: number,
): Uint8ClampedArray {
  const size = width * height;
  const output = new Uint8ClampedArray(size);
  const classification = new Uint8Array(size);
  const stack: number[] = [];

  for (let i = 0; i < size; i++) {
    if (suppressed[i] >= highThreshold) {
      classification[i] = 2;
      output[i] = 255;
      stack.push(i);
    } else if (suppressed[i] >= lowThreshold) {
      classification[i] = 1;
    }
  }

  while (stack.length > 0) {
    const idx = stack.pop()!;
    const y = (idx / width) | 0;
    const x = idx % width;

    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dy === 0 && dx === 0) continue;
        const ny = y + dy, nx = x + dx;
        if (ny < 0 || ny >= height || nx < 0 || nx >= width) continue;
        const nIdx = ny * width + nx;
        if (classification[nIdx] === 1) {
          classification[nIdx] = 2;
          output[nIdx] = 255;
          stack.push(nIdx);
        }
      }
    }
  }

  return output;
}
