/**
 * PerspectiveCorrection — Perspective warp and crop module.
 *
 * Analogous to Apple's CIPerspectiveCorrection from Core Image.
 * Given an image and 4 corner points, produces a front-facing,
 * de-skewed crop of the region defined by those corners.
 *
 * Usage:
 *   const corrected = correctPerspective(imageData, rectangle.corners);
 *   // corrected is an ImageData with the region cropped and de-warped
 */
import type { RectangleCorners } from '../rectangle-detection/types';

export interface CorrectionOptions {
  /** Desired output width. If omitted, computed from the detected rectangle geometry. */
  outputWidth?: number;
  /** Desired output height. If omitted, computed from the detected rectangle geometry. */
  outputHeight?: number;
}

/**
 * Corrects perspective distortion for a rectangular region.
 *
 * @param source - The full image containing the rectangle
 * @param corners - The four corners of the detected rectangle
 * @param options - Optional output size override
 * @returns A new ImageData with the region cropped and perspective-corrected
 */
export function correctPerspective(
  source: ImageData,
  corners: RectangleCorners,
  options?: CorrectionOptions,
): ImageData {
  const { topLeft, topRight, bottomLeft, bottomRight } = corners;

  // Compute output dimensions from the rectangle geometry
  const outputWidth = options?.outputWidth ?? Math.round(
    Math.max(distance(topLeft, topRight), distance(bottomLeft, bottomRight)),
  );
  const outputHeight = options?.outputHeight ?? Math.round(
    Math.max(distance(topLeft, bottomLeft), distance(topRight, bottomRight)),
  );

  if (outputWidth < 1 || outputHeight < 1) {
    return new ImageData(1, 1);
  }

  // Compute the 3x3 perspective transform: output rectangle → source quadrilateral
  const transform = computeTransform(
    // Source: the detected corners in the original image
    topLeft, topRight, bottomRight, bottomLeft,
    // Destination: a flat rectangle of the output size
    outputWidth, outputHeight,
  );

  // Warp: for each pixel in the output, sample from the source using the transform
  return warpPerspective(source, transform, outputWidth, outputHeight);
}

/**
 * Crops a region from a video source and corrects its perspective.
 *
 * @param video - The source video element
 * @param corners - The four corners (in video pixel coordinates)
 * @param options - Optional output size override
 * @returns A new ImageData with the region cropped and perspective-corrected
 */
export function correctPerspectiveFromVideo(
  video: HTMLVideoElement,
  corners: RectangleCorners,
  options?: CorrectionOptions,
): ImageData {
  // Capture full frame from video
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(video, 0, 0);
  const source = ctx.getImageData(0, 0, canvas.width, canvas.height);

  return correctPerspective(source, corners, options);
}

// --- Internal: perspective math ---

/**
 * Computes the 3x3 matrix that maps from the output rectangle to the source quadrilateral.
 * We invert the mapping (dst→src) so we can iterate output pixels and sample the source.
 */
function computeTransform(
  srcTL: { x: number; y: number },
  srcTR: { x: number; y: number },
  srcBR: { x: number; y: number },
  srcBL: { x: number; y: number },
  dstW: number,
  dstH: number,
): Float32Array {
  // Map: destination rectangle → source quadrilateral
  // Destination corners: (0,0), (w,0), (w,h), (0,h)
  const src = basisToPoints(srcTL.x, srcTL.y, srcTR.x, srcTR.y, srcBL.x, srcBL.y, srcBR.x, srcBR.y);
  const dst = basisToPoints(0, 0, dstW, 0, 0, dstH, dstW, dstH);

  // We want: for each (x,y) in output, find (u,v) in source
  // So the transform is: src * adj(dst)
  return mult3x3(src, adjugate3x3(dst));
}

function warpPerspective(
  src: ImageData,
  transform: Float32Array,
  outWidth: number,
  outHeight: number,
): ImageData {
  const dst = new ImageData(outWidth, outHeight);
  const srcData = src.data;
  const dstData = dst.data;
  const srcW = src.width;
  const srcH = src.height;

  const m00 = transform[0], m01 = transform[1], m02 = transform[2];
  const m10 = transform[3], m11 = transform[4], m12 = transform[5];
  const m20 = transform[6], m21 = transform[7], m22 = transform[8];

  let dptr = 0;
  for (let y = 0; y < outHeight; y++) {
    let xs0 = m01 * y + m02;
    let ys0 = m11 * y + m12;
    let ws = m21 * y + m22;

    for (let x = 0; x < outWidth; x++, dptr += 4, xs0 += m00, ys0 += m10, ws += m20) {
      const sc = 1.0 / ws;
      const sx = xs0 * sc;
      const sy = ys0 * sc;
      const ix = sx | 0;
      const iy = sy | 0;

      if (sx >= 0 && sy >= 0 && ix < srcW - 1 && iy < srcH - 1) {
        // Bilinear interpolation
        const fx = sx - ix;
        const fy = sy - iy;
        const off00 = (iy * srcW + ix) * 4;
        const off10 = off00 + 4;
        const off01 = off00 + srcW * 4;
        const off11 = off01 + 4;

        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;

        dstData[dptr] = srcData[off00] * w00 + srcData[off10] * w10 + srcData[off01] * w01 + srcData[off11] * w11;
        dstData[dptr + 1] = srcData[off00 + 1] * w00 + srcData[off10 + 1] * w10 + srcData[off01 + 1] * w01 + srcData[off11 + 1] * w11;
        dstData[dptr + 2] = srcData[off00 + 2] * w00 + srcData[off10 + 2] * w10 + srcData[off01 + 2] * w01 + srcData[off11 + 2] * w11;
        dstData[dptr + 3] = 255;
      }
    }
  }

  return dst;
}

// --- Matrix helpers ---

function distance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function adjugate3x3(m: Float32Array): Float32Array {
  return new Float32Array([
    m[4] * m[8] - m[5] * m[7], m[2] * m[7] - m[1] * m[8], m[1] * m[5] - m[2] * m[4],
    m[5] * m[6] - m[3] * m[8], m[0] * m[8] - m[2] * m[6], m[2] * m[3] - m[0] * m[5],
    m[3] * m[7] - m[4] * m[6], m[1] * m[6] - m[0] * m[7], m[0] * m[4] - m[1] * m[3],
  ]);
}

function mult3x3(a: Float32Array, b: Float32Array): Float32Array {
  const c = new Float32Array(9);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      c[3 * i + j] = a[3 * i] * b[j] + a[3 * i + 1] * b[3 + j] + a[3 * i + 2] * b[6 + j];
    }
  }
  return c;
}

function multMV(m: Float32Array, v: number[]): number[] {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function basisToPoints(
  x1: number, y1: number, x2: number, y2: number,
  x3: number, y3: number, x4: number, y4: number,
): Float32Array {
  const m = new Float32Array([x1, x2, x3, y1, y2, y3, 1, 1, 1]);
  const adj = adjugate3x3(m);
  const v = multMV(adj, [x4, y4, 1]);
  return mult3x3(m, new Float32Array([v[0], 0, 0, 0, v[1], 0, 0, 0, v[2]]));
}
