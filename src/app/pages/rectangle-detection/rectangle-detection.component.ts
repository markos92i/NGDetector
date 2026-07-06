import { Component, ElementRef, viewChild, afterNextRender, signal } from '@angular/core';

import { VideoCapture, type CaptureFrame } from '../../libraries/video-capture/video-capture';
import { detectRectangles, type DetectedRectangle, type RectangleCorners } from '../../libraries/rectangle-detection/rectangle-detector';
import { correctPerspective } from '../../libraries/perspective-correction/perspective-correction';
import { measureSharpness, triggerAutoFocus } from '../../libraries/video-capture/focus';

@Component({
  selector: 'app-rectangle-detection',
  standalone: true,
  templateUrl: './rectangle-detection.component.html',
  styleUrl: './rectangle-detection.component.css',
})
export class RectangleDetectionComponent {
  private readonly videoRef = viewChild.required<ElementRef<HTMLVideoElement>>('video');
  private readonly canvasRef = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');

  private video!: HTMLVideoElement;
  private canvas!: HTMLCanvasElement;
  private context!: CanvasRenderingContext2D;
  private capture!: VideoCapture;

  // --- UI state ---
  protected readonly rectangleDetected = signal(false);
  protected readonly captured = signal(false);
  protected readonly canSwitchCamera = signal(false);
  protected readonly isFocused = signal(false);
  protected readonly mirrored = signal(false);
  protected readonly guidanceHint = signal('');
  protected readonly displayedHint = signal('');

  private hintRetentionTimeout: ReturnType<typeof setTimeout> | null = null;
  private readonly hintRetentionMs = 1500;

  private lastDetectedCorners: RectangleCorners | null = null;
  private capturedImage: ImageData | null = null;

  private focusTriggered = false;
  private readonly sharpnessThreshold = 100;
  private paused = false;

  // --- Animation ---
  private displayCorners: RectangleCorners | null = null;
  private overlayOpacity = 0;
  private lastDetectionTime = 0;
  private readonly persistenceTimeout = 400;
  private readonly lerpFactor = 0.35;
  private readonly fadeSpeed = 0.12;
  private readonly cornerRadiusRatio = 0.025;

  constructor() {
    afterNextRender(() => {
      this.video = this.videoRef().nativeElement;
      this.canvas = this.canvasRef().nativeElement;
      this.start();
    });
  }

  private async start(): Promise<void> {
    this.capture = new VideoCapture(this.video);
    this.capture.onFrame((frame) => this.processFrame(frame));

    try {
      await this.capture.start();
      this.canvas.width = this.capture.videoWidth;
      this.canvas.height = this.capture.videoHeight;
      this.context = this.canvas.getContext('2d')!;
      this.canSwitchCamera.set(this.capture.canSwitchCamera);
      this.mirrored.set(this.capture.isFrontCamera);
    } catch (error) {
      console.error('Camera access error:', error);
    }
  }

  // --- Actions ---

  /** Captures the current detected rectangle at maximum camera resolution */
  protected async captureRectangle(): Promise<void> {
    if (!this.lastDetectedCorners) return;

    this.paused = true;

    const photo = await this.capture.takePhoto();

    // Scale corners from video resolution to photo resolution
    const scaleX = photo.width / this.capture.videoWidth;
    const scaleY = photo.height / this.capture.videoHeight;
    const photoCorners: RectangleCorners = {
      topLeft: { x: this.lastDetectedCorners.topLeft.x * scaleX, y: this.lastDetectedCorners.topLeft.y * scaleY },
      topRight: { x: this.lastDetectedCorners.topRight.x * scaleX, y: this.lastDetectedCorners.topRight.y * scaleY },
      bottomLeft: { x: this.lastDetectedCorners.bottomLeft.x * scaleX, y: this.lastDetectedCorners.bottomLeft.y * scaleY },
      bottomRight: { x: this.lastDetectedCorners.bottomRight.x * scaleX, y: this.lastDetectedCorners.bottomRight.y * scaleY },
    };

    this.capturedImage = correctPerspective(photo, photoCorners);

    // Show the captured result on canvas
    this.canvas.width = this.capturedImage.width;
    this.canvas.height = this.capturedImage.height;
    this.context.putImageData(this.capturedImage, 0, 0);

    this.captured.set(true);
    this.rectangleDetected.set(false);
  }

  /** Accepts the captured image */
  protected acceptCapture(): void {
    // TODO: emit event or navigate with the captured image
    console.log('Capture accepted:', this.capturedImage?.width, '×', this.capturedImage?.height);
  }

  /** Discards the captured image and resumes scanning */
  protected discardCapture(): void {
    this.capturedImage = null;
    this.captured.set(false);
    this.paused = false;
    this.displayCorners = null;
    this.overlayOpacity = 0;
    this.focusTriggered = false;

    // Restore canvas to video dimensions
    this.canvas.width = this.capture.videoWidth;
    this.canvas.height = this.capture.videoHeight;
  }

  /** Switches between front and rear camera */
  protected async switchCamera(): Promise<void> {
    await this.capture.switchCamera();
    this.canvas.width = this.capture.videoWidth;
    this.canvas.height = this.capture.videoHeight;
    this.context = this.canvas.getContext('2d')!;
    this.mirrored.set(this.capture.isFrontCamera);
  }

  // --- Frame processing ---

  private processFrame(frame: CaptureFrame): void {
    if (this.paused) return;

    const { sample, sampleScale } = frame;
    const width = this.canvas.width;
    const height = this.canvas.height;
    const ctx = this.context;
    const now = performance.now();

    ctx.clearRect(0, 0, width, height);

    const rectangles = detectRectangles(sample);
    let foundValid = false;

    if (rectangles.length > 0) {
      const best = rectangles[0];
      const fullCorners = this.scaleCorners(best, sampleScale);
      const ratio = this.aspectRatio(fullCorners);

      if (ratio > 1 && ratio < 2) {
        foundValid = true;
        this.lastDetectedCorners = fullCorners;
        this.lastDetectionTime = now;
        this.rectangleDetected.set(true);

        // Trigger autofocus when rectangle first detected
        if (!this.focusTriggered) {
          this.focusTriggered = true;
          const track = this.capture.videoTrack;
          if (track) triggerAutoFocus(track);
        }

        // Measure sharpness on the detected rectangle region only
        const roiSharpness = this.measureRoiSharpness(sample, best.corners);
        this.isFocused.set(roiSharpness >= this.sharpnessThreshold);

        // Evaluate guidance hints
        this.evaluateGuidance(fullCorners, width, height, roiSharpness);

        if (this.displayCorners) {
          this.displayCorners = lerpCorners(this.displayCorners, fullCorners, this.lerpFactor);
        } else {
          this.displayCorners = fullCorners;
        }
      }
    }

    if (!foundValid) {
      const elapsed = now - this.lastDetectionTime;
      if (elapsed > this.persistenceTimeout) {
        this.rectangleDetected.set(false);
        this.isFocused.set(false);
        this.focusTriggered = false;
        this.setHint('Apunta hacia un documento');
      }
    }

    // Animate opacity
    const targetOpacity = this.displayCorners && (now - this.lastDetectionTime < this.persistenceTimeout) ? 1 : 0;
    if (this.overlayOpacity < targetOpacity) {
      this.overlayOpacity = Math.min(1, this.overlayOpacity + this.fadeSpeed);
    } else if (this.overlayOpacity > targetOpacity) {
      this.overlayOpacity = Math.max(0, this.overlayOpacity - this.fadeSpeed * 0.5);
    }

    if (this.displayCorners && this.overlayOpacity > 0.01) {
      const rectWidth = dist(this.displayCorners.topLeft, this.displayCorners.topRight);
      const radius = rectWidth * this.cornerRadiusRatio * window.devicePixelRatio;
      this.drawRoundedQuadrilateral(ctx, this.displayCorners, radius, this.overlayOpacity);
    }

    if (this.overlayOpacity <= 0.01 && targetOpacity === 0) {
      this.displayCorners = null;
    }
  }

  // --- Drawing ---

  private drawRoundedQuadrilateral(
    ctx: CanvasRenderingContext2D,
    corners: RectangleCorners,
    radius: number,
    opacity: number,
  ): void {
    const points = [corners.topLeft, corners.topRight, corners.bottomRight, corners.bottomLeft];

    ctx.save();
    ctx.globalAlpha = opacity;

    ctx.beginPath();
    this.traceRoundedQuadPath(ctx, points, radius);
    ctx.fillStyle = 'rgba(0, 120, 255, 0.15)';
    ctx.fill();

    ctx.beginPath();
    this.traceRoundedQuadPath(ctx, points, radius);
    ctx.lineWidth = 3 * window.devicePixelRatio;
    ctx.strokeStyle = 'rgba(0, 120, 255, 1)';
    ctx.stroke();

    ctx.restore();
  }

  private traceRoundedQuadPath(
    ctx: CanvasRenderingContext2D,
    points: { x: number; y: number }[],
    radius: number,
  ): void {
    const count = points.length;

    for (let i = 0; i < count; i++) {
      const current = points[i];
      const prev = points[(i - 1 + count) % count];
      const next = points[(i + 1) % count];

      const toPrev = normalize(prev.x - current.x, prev.y - current.y);
      const toNext = normalize(next.x - current.x, next.y - current.y);

      const startOffset = { x: current.x + toPrev.x * radius, y: current.y + toPrev.y * radius };
      const endOffset = { x: current.x + toNext.x * radius, y: current.y + toNext.y * radius };

      if (i === 0) {
        ctx.moveTo(startOffset.x, startOffset.y);
      } else {
        ctx.lineTo(startOffset.x, startOffset.y);
      }

      ctx.quadraticCurveTo(current.x, current.y, endOffset.x, endOffset.y);
    }

    ctx.closePath();
  }

  // --- Guidance ---

  /**
   * Measures sharpness within the detected rectangle region.
   * Uses a higher-resolution crop from the video for more accurate measurement.
   */
  private measureRoiSharpness(sample: ImageData, corners: RectangleCorners): number {
    const { topLeft, topRight, bottomLeft, bottomRight } = corners;

    // Compute bounding box on the sample
    const x0 = Math.max(0, Math.floor(Math.min(topLeft.x, bottomLeft.x)));
    const y0 = Math.max(0, Math.floor(Math.min(topLeft.y, topRight.y)));
    const x1 = Math.min(sample.width, Math.ceil(Math.max(topRight.x, bottomRight.x)));
    const y1 = Math.min(sample.height, Math.ceil(Math.max(bottomLeft.y, bottomRight.y)));

    const roiW = x1 - x0;
    const roiH = y1 - y0;
    if (roiW < 4 || roiH < 4) return 0;

    // Scale up to video coordinates and grab a ~400px wide crop for better sharpness measurement
    const scale = this.capture.videoWidth / sample.width;
    const vx = Math.round(x0 * scale);
    const vy = Math.round(y0 * scale);
    const vw = Math.round(roiW * scale);
    const vh = Math.round(roiH * scale);

    // Draw from video into a temporary canvas at a reasonable size for measurement
    const measW = Math.min(vw, 400);
    const measH = Math.round(measW * (vh / vw));
    const canvas = document.createElement('canvas');
    canvas.width = measW;
    canvas.height = measH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(this.video, vx, vy, vw, vh, 0, 0, measW, measH);
    const roi = ctx.getImageData(0, 0, measW, measH);

    return measureSharpness(roi);
  }

  // --- Guidance ---

  /**
   * Evaluates the current detection state and provides user-facing hints.
   */
  private evaluateGuidance(
    corners: RectangleCorners,
    frameWidth: number,
    frameHeight: number,
    sharpness: number,
  ): void {
    const rectWidth = dist(corners.topLeft, corners.topRight);
    const rectHeight = dist(corners.topLeft, corners.bottomLeft);
    const frameArea = frameWidth * frameHeight;
    const rectArea = rectWidth * rectHeight;
    const fillRatio = rectArea / frameArea;

    // Too far: rectangle covers less than 15% of the frame
    if (fillRatio < 0.15) {
      this.setHint('Acerca el documento');
      return;
    }

    // Too close: rectangle covers more than 70% of the frame
    if (fillRatio > 0.70) {
      this.setHint('Aleja el documento');
      return;
    }

    // Not focused enough (only check when distance is OK)
    if (sharpness < this.sharpnessThreshold) {
      this.setHint('Imagen borrosa, mantén firme');
      return;
    }

    // All good
    this.setHint('');
  }

  /**
   * Sets a guidance hint with retention.
   * When a new non-empty hint arrives, it shows immediately.
   * When cleared (empty string), the previous hint stays visible for hintRetentionMs.
   */
  private setHint(hint: string): void {
    if (hint) {
      // New message: show immediately, cancel any pending fade
      if (this.hintRetentionTimeout) {
        clearTimeout(this.hintRetentionTimeout);
        this.hintRetentionTimeout = null;
      }
      this.guidanceHint.set(hint);
      this.displayedHint.set(hint);
    } else {
      // Clearing: retain current message for a while
      if (this.guidanceHint() && !this.hintRetentionTimeout) {
        this.hintRetentionTimeout = setTimeout(() => {
          this.displayedHint.set('');
          this.hintRetentionTimeout = null;
        }, this.hintRetentionMs);
      }
      this.guidanceHint.set('');
    }
  }

  // --- Utility ---

  private scaleCorners(rect: DetectedRectangle, sampleScale: number): RectangleCorners {
    const s = 1 / sampleScale;
    return {
      topLeft: { x: rect.corners.topLeft.x * s, y: rect.corners.topLeft.y * s },
      topRight: { x: rect.corners.topRight.x * s, y: rect.corners.topRight.y * s },
      bottomLeft: { x: rect.corners.bottomLeft.x * s, y: rect.corners.bottomLeft.y * s },
      bottomRight: { x: rect.corners.bottomRight.x * s, y: rect.corners.bottomRight.y * s },
    };
  }

  private aspectRatio(corners: RectangleCorners): number {
    const w = dist(corners.topLeft, corners.topRight);
    const h = dist(corners.topLeft, corners.bottomLeft);
    return h > 0 ? w / h : 0;
  }
}

function normalize(x: number, y: number): { x: number; y: number } {
  const length = Math.sqrt(x * x + y * y);
  return length > 0 ? { x: x / length, y: y / length } : { x: 0, y: 0 };
}

function dist(a: { x: number; y: number }, b: { x: number; y: number }): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function lerpPoint(a: { x: number; y: number }, b: { x: number; y: number }, t: number): { x: number; y: number } {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function lerpCorners(from: RectangleCorners, to: RectangleCorners, t: number): RectangleCorners {
  return {
    topLeft: lerpPoint(from.topLeft, to.topLeft, t),
    topRight: lerpPoint(from.topRight, to.topRight, t),
    bottomLeft: lerpPoint(from.bottomLeft, to.bottomLeft, t),
    bottomRight: lerpPoint(from.bottomRight, to.bottomRight, t),
  };
}
