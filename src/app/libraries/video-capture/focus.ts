/**
 * Focus utilities — sharpness detection and hardware focus control.
 *
 * Provides:
 * - measureSharpness: Laplacian variance to detect blur (works everywhere)
 * - requestAutoFocus: Triggers hardware autofocus when supported
 */

/**
 * Measures image sharpness using Laplacian variance.
 * Higher values indicate sharper (more in-focus) images.
 * Typical thresholds: < 50 = blurry, > 100 = acceptably sharp.
 *
 * @param image - ImageData of the region to measure (ideally the detected rectangle area)
 * @returns Sharpness score (Laplacian variance)
 */
export function measureSharpness(image: ImageData): number {
  const { data, width, height } = image;

  // Convert to grayscale and compute Laplacian in one pass
  const gray = new Float32Array(width * height);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    gray[p] = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
  }

  // Laplacian kernel: [0, 1, 0; 1, -4, 1; 0, 1, 0]
  let sum = 0;
  let sumSq = 0;
  let count = 0;

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      const laplacian =
        gray[idx - width] +
        gray[idx - 1] +
        gray[idx + 1] +
        gray[idx + width] -
        4 * gray[idx];

      sum += laplacian;
      sumSq += laplacian * laplacian;
      count++;
    }
  }

  // Variance = E[X²] - E[X]²
  const mean = sum / count;
  const variance = sumSq / count - mean * mean;

  return variance;
}

/**
 * Enables continuous autofocus on the camera track if supported.
 * Call this once after acquiring the stream.
 */
export async function enableContinuousAutoFocus(track: MediaStreamTrack): Promise<void> {
  if (!track.getCapabilities) return;

  const capabilities = track.getCapabilities() as MediaTrackCapabilities & { focusMode?: string[] };
  if (capabilities.focusMode?.includes('continuous')) {
    await track.applyConstraints({
      advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
    });
  }
}

/**
 * Triggers a single-shot autofocus (refocus) if supported.
 * Useful when a rectangle is first detected to ensure it gets focused.
 */
export async function triggerAutoFocus(track: MediaStreamTrack): Promise<void> {
  if (!track.getCapabilities) return;

  const capabilities = track.getCapabilities() as MediaTrackCapabilities & { focusMode?: string[] };
  if (capabilities.focusMode?.includes('single-shot')) {
    // Switch to single-shot to trigger a focus event, then back to continuous
    await track.applyConstraints({
      advanced: [{ focusMode: 'single-shot' } as MediaTrackConstraintSet],
    });
    // Give the camera time to focus, then resume continuous
    setTimeout(async () => {
      if (capabilities.focusMode?.includes('continuous')) {
        await track.applyConstraints({
          advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
        });
      }
    }, 500);
  }
}
