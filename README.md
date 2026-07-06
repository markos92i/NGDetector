# Feature Detection

Real-time document/card rectangle detection from a live camera feed, implemented in pure TypeScript with zero native dependencies.

## Architecture

```
src/app/
├── libraries/
│   ├── rectangle-detection/   # Core detection pipeline
│   │   ├── canny.ts           # Canny edge detection (L1 norm, DFS hysteresis)
│   │   ├── contours.ts        # Suzuki-Abe contour finding, approxPolyDP, convex hull
│   │   ├── rectangle-detector.ts  # PHT + scoring (main entry point)
│   │   └── types.ts           # Shared interfaces
│   ├── video-capture/         # Camera access, frame sampling, autofocus
│   └── perspective-correction/# 4-point perspective transform
└── pages/
    └── rectangle-detection/   # UI component (overlay, guidance, capture flow)
```

## Detection Pipeline

1. **Grayscale** — integer approximation `(77R + 150G + 29B) >> 8`
2. **Canny edge detection** — Sobel 3×3, L1 magnitude, integer tangent NMS, DFS hysteresis
3. **Probabilistic Hough Transform** — detects line segments from edges
4. **Quadrilateral assembly** — combinatorial intersection of line pairs, angle validation (60°–120°, sum ≈ 360°)
5. **Scoring** — each candidate is scored by:
   - Edge density along each side (rejects sides without real edges)
   - Opposite side proportion (rejects trapezoids)
   - Interior/exterior contrast (rejects same-color regions)
   - Area bonus (slight preference for larger candidates)
6. **Temporal hysteresis** — persists detection across frames, prevents flickering

## Running

```bash
npm install
npm start        # Dev server at http://localhost:4200
npm run build    # Production build
```

## Key Design Decisions

- **PHT over contour-based detection**: contours require closed edges which break with finger occlusion. PHT detects lines regardless of connectivity.
- **Edge density scoring**: prevents false positives from background lines (wall creases, furniture edges) that form valid geometric rectangles but lack actual edges on all 4 sides.
- **No external CV libraries**: all image processing (Canny, Hough, contours) is implemented in TypeScript for portability and bundle size control.
- **Xorshift32 PRNG**: deterministic, faster than `Math.random()` for PHT's randomized point processing.

## Tech Stack

- Angular 22 (standalone components, signals)
- TypeScript 5.8
- Pure CSS (no UI framework)
