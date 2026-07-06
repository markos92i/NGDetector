/** A 2D point */
export interface Point {
  x: number;
  y: number;
}

/** A line segment defined by two endpoints */
export interface LineSegment {
  a: Point;
  b: Point;
}

/** Four corners of a detected rectangle, sorted by position */
export interface RectangleCorners {
  topLeft: Point;
  topRight: Point;
  bottomLeft: Point;
  bottomRight: Point;
}

/** A detected rectangle with its corner coordinates and area */
export interface DetectedRectangle {
  /** The four corners of the rectangle as detected in the image */
  corners: RectangleCorners;
  /** The area of the rectangle in pixels² */
  area: number;
}

/**
 * Options for rectangle detection.
 * Modeled after Apple's VNDetectRectanglesRequest API.
 */
export interface DetectionOptions {
  /** Minimum size of rectangle relative to image (0.0-1.0). Default: 0.1 */
  minimumSize?: number;
  /** Minimum aspect ratio (short/long side, 0.0-1.0). Default: 0.3 */
  minimumAspectRatio?: number;
  /** Maximum aspect ratio (short/long side, 0.0-1.0). Default: 1.0 */
  maximumAspectRatio?: number;
  /** Maximum allowed deviation from 90° at each corner (degrees, 0-45). Default: 30 */
  quadratureTolerance?: number;
  /** Maximum number of rectangles to return. Default: 1 */
  maximumObservations?: number;
}
