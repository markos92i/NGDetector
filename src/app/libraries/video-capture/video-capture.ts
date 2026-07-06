/**
 * VideoCapture — Video frame acquisition module.
 *
 * Provides a clean abstraction over camera/video frame capture,
 * analogous to AVFoundation's AVCaptureSession.
 *
 * Requests the maximum resolution available from the camera.
 * Uses requestVideoFrameCallback when available (fires only on new frames),
 * with fallback to requestAnimationFrame.
 */

import { enableContinuousAutoFocus } from './focus';

export interface CaptureFrame {
  /** Full-resolution ImageData matching the video's native size */
  full: ImageData;
  /** Downscaled sample for processing (cheaper to analyze) */
  sample: ImageData;
  /** Scale factor: sample.width / full.width */
  sampleScale: number;
  /** The source video element (for direct drawing if needed) */
  source: HTMLVideoElement;
}

export interface VideoCaptureOptions {
  /** Width of the downscaled sample used for processing (default: 500) */
  sampleWidth?: number;
  /** Whether to start with the rear camera (default: true) */
  preferRearCamera?: boolean;
}

type FrameCallback = (frame: CaptureFrame) => void;

export class VideoCapture {
  private video: HTMLVideoElement;
  private sampleCanvas: HTMLCanvasElement | null = null;
  private sampleContext: CanvasRenderingContext2D | null = null;
  private fullImage: ImageData | null = null;
  private stream: MediaStream | null = null;

  private running = false;
  private callbackId = 0;
  private onFrameCallback: FrameCallback | null = null;
  private usingRearCamera: boolean;

  private readonly sampleWidth: number;
  private readonly supportsVideoFrameCallback: boolean;

  /** Number of available video input devices */
  availableCameras = 0;

  constructor(video: HTMLVideoElement, options: VideoCaptureOptions = {}) {
    this.video = video;
    this.sampleWidth = options.sampleWidth ?? 500;
    this.usingRearCamera = options.preferRearCamera ?? true;
    this.supportsVideoFrameCallback = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
  }

  /** Starts capturing from the user's camera at maximum resolution */
  async start(): Promise<void> {
    await this.enumerateCameras();
    await this.startStream();
  }

  /** Switches between front and rear camera */
  async switchCamera(): Promise<void> {
    this.usingRearCamera = !this.usingRearCamera;
    this.stopStream();
    await this.startStream();
  }

  /** Stops capturing and releases the camera */
  stop(): void {
    this.running = false;
    this.stopStream();
  }

  /** Register the frame callback */
  onFrame(callback: FrameCallback): void {
    this.onFrameCallback = callback;
  }

  /**
   * Takes a full-resolution photo using the ImageCapture API.
   * Falls back to grabbing a frame from the video if ImageCapture is not available.
   */
  async takePhoto(): Promise<ImageData> {
    const track = this.stream?.getVideoTracks()[0];

    if (track && 'ImageCapture' in window) {
      const imageCapture = new ImageCapture(track);
      const bitmap = await imageCapture.grabFrame();
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      return ctx.getImageData(0, 0, canvas.width, canvas.height);
    }

    // Fallback: grab from video element
    const w = this.video.videoWidth;
    const h = this.video.videoHeight;
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(this.video, 0, 0);
    return ctx.getImageData(0, 0, w, h);
  }

  /** The video stream's width */
  get videoWidth(): number {
    return this.video.videoWidth;
  }

  /** The video stream's height */
  get videoHeight(): number {
    return this.video.videoHeight;
  }

  /** Whether there are multiple cameras available for switching */
  get canSwitchCamera(): boolean {
    return this.availableCameras > 1;
  }

  /** The active video track (for focus control) */
  get videoTrack(): MediaStreamTrack | null {
    return this.stream?.getVideoTracks()[0] ?? null;
  }

  /** Whether the current camera is front-facing (should be mirrored) */
  get isFrontCamera(): boolean {
    const track = this.stream?.getVideoTracks()[0];
    if (!track) return !this.usingRearCamera;

    const settings = track.getSettings();

    // If the browser reports facingMode, use it directly
    if (settings.facingMode) {
      return settings.facingMode === 'user';
    }

    // On desktops/laptops: if there's only one camera, it's always front-facing (webcam)
    if (this.availableCameras <= 1) {
      return true;
    }

    // Fallback: trust our own state
    return !this.usingRearCamera;
  }

  // --- Private ---

  private async enumerateCameras(): Promise<void> {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      this.availableCameras = devices.filter((d) => d.kind === 'videoinput').length;
    } catch {
      this.availableCameras = 1;
    }
  }

  private async startStream(): Promise<void> {
    // First acquire the stream with basic constraints
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: this.usingRearCamera ? 'environment' : 'user',
      },
      audio: false,
    });

    // Then request the maximum resolution the camera actually supports
    const track = this.stream.getVideoTracks()[0];
    if (track.getCapabilities) {
      const capabilities = track.getCapabilities();
      const maxWidth = capabilities.width?.max;
      const maxHeight = capabilities.height?.max;
      if (maxWidth && maxHeight) {
        await track.applyConstraints({
          width: { ideal: maxWidth },
          height: { ideal: maxHeight },
        });
      }
    }

    // Enable continuous autofocus if supported
    await enableContinuousAutoFocus(track);

    this.video.srcObject = this.stream;
    await new Promise<void>((resolve) => {
      this.video.onloadeddata = () => resolve();
    });

    this.setupSampleCanvas();
    this.running = true;
    this.scheduleFrame();
  }

  private stopStream(): void {
    this.running = false;

    if (this.supportsVideoFrameCallback) {
      (this.video as VideoFrameTarget).cancelVideoFrameCallback(this.callbackId);
    } else {
      cancelAnimationFrame(this.callbackId);
    }

    this.stream?.getTracks().forEach((track) => track.stop());
    this.video.srcObject = null;
    this.stream = null;
  }

  private setupSampleCanvas(): void {
    const width = this.video.videoWidth;
    const height = this.video.videoHeight;
    const ratio = width / height;

    this.fullImage = new ImageData(width, height);

    this.sampleCanvas = document.createElement('canvas');
    this.sampleCanvas.width = this.sampleWidth;
    this.sampleCanvas.height = Math.round(this.sampleWidth / ratio);
    this.sampleContext = this.sampleCanvas.getContext('2d', { willReadFrequently: true })!;
    this.sampleContext.imageSmoothingEnabled = true;
  }

  private scheduleFrame(): void {
    if (!this.running) return;

    if (this.supportsVideoFrameCallback) {
      this.callbackId = (this.video as VideoFrameTarget).requestVideoFrameCallback(() =>
        this.processFrame(),
      );
    } else {
      this.callbackId = requestAnimationFrame(() => this.processFrame());
    }
  }

  private processFrame(): void {
    if (!this.running) return;

    if (this.sampleCanvas && this.sampleContext && this.fullImage && this.onFrameCallback) {
      this.sampleContext.drawImage(
        this.video,
        0,
        0,
        this.sampleCanvas.width,
        this.sampleCanvas.height,
      );
      const sample = this.sampleContext.getImageData(
        0,
        0,
        this.sampleCanvas.width,
        this.sampleCanvas.height,
      );

      this.onFrameCallback({
        full: this.fullImage,
        sample,
        sampleScale: this.sampleCanvas.width / this.video.videoWidth,
        source: this.video,
      });
    }

    this.scheduleFrame();
  }
}

interface VideoFrameTarget {
  requestVideoFrameCallback(callback: () => void): number;
  cancelVideoFrameCallback(handle: number): void;
}
