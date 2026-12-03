/**
 * A bus driving a route for the college stop-detection checks (Phase 5): positions along the
 * straight legs between stops at a steady speed, a short dwell at each stop, and optional faults:
 * a GPS gap (no fixes for a stretch) or a jump (one fix far away).
 */
export interface RoutePoint {
  latitude: number;
  longitude: number;
}

export interface RouteFix extends RoutePoint {
  fixTime: number;
  speedKmh: number;
}

export interface RouteOptions {
  speedKmh?: number;
  intervalS?: number;
  dwellS?: number;
  startMs?: number;
  /** No fixes while driving the leg after this stop (0-based). */
  gapAfterStop?: number;
  /** One fix roughly 50 km away at this index of the output. */
  jumpAtFix?: number;
}

const EARTH_M = 6_371_000;
const rad = (degrees: number) => (degrees * Math.PI) / 180;

function metres(a: RoutePoint, b: RoutePoint) {
  const dLat = rad(b.latitude - a.latitude);
  const dLon = rad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function routeFixes(stops: RoutePoint[], options: RouteOptions = {}): RouteFix[] {
  const speedKmh = options.speedKmh ?? 30;
  const intervalS = options.intervalS ?? 15;
  const dwellS = options.dwellS ?? 30;
  let time = options.startMs ?? Date.now();
  const fixes: RouteFix[] = [];
  const push = (point: RoutePoint, speed: number) =>
    fixes.push({ ...point, fixTime: time, speedKmh: speed });
  stops.forEach((stop, index) => {
    // Dwell at the stop.
    for (let waited = 0; waited < dwellS; waited += intervalS) {
      push(stop, 0);
      time += intervalS * 1000;
    }
    const next = stops[index + 1];
    if (!next) return;
    const length = metres(stop, next);
    const steps = Math.max(1, Math.ceil(length / ((speedKmh / 3.6) * intervalS)));
    for (let step = 1; step < steps; step++) {
      time += intervalS * 1000;
      if (options.gapAfterStop === index) continue;
      const t = step / steps;
      push(
        {
          latitude: stop.latitude + (next.latitude - stop.latitude) * t,
          longitude: stop.longitude + (next.longitude - stop.longitude) * t,
        },
        speedKmh,
      );
    }
    time += intervalS * 1000;
  });
  if (options.jumpAtFix !== undefined && fixes[options.jumpAtFix]) {
    const fix = fixes[options.jumpAtFix]!;
    fixes[options.jumpAtFix] = { ...fix, latitude: fix.latitude + 0.45 };
  }
  return fixes;
}
