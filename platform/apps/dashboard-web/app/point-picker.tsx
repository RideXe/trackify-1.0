'use client';

import 'maplibre-gl/dist/maplibre-gl.css';
import { Box } from '@mui/material';
import type { MapLibreMap, Marker } from 'maplibre-gl';
import { useEffect, useRef } from 'react';
import { MAP_STYLE, loadMapLibre } from './map-style';

export interface PickerPoint {
  latitude: number;
  longitude: number;
  label: string;
  radiusM?: number;
  color?: string;
}

/** Bengaluru: where the map opens when nothing is placed yet. */
const DEFAULT_CENTRE: [number, number] = [77.5946, 12.9716];

/**
 * A map to place points on: click to add (or move the selected one); markers can be dragged.
 * Used for bus stops and the campus gate.
 */
export function PointPicker({
  points,
  onPick,
  onMove,
  height = 380,
}: {
  points: PickerPoint[];
  /** A click on the map. */
  onPick?: (latitude: number, longitude: number) => void;
  /** A marker dragged to a new place. */
  onMove?: (index: number, latitude: number, longitude: number) => void;
  height?: number;
}) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<MapLibreMap | undefined>(undefined);
  const markers = useRef<Marker[]>([]);
  const handlers = useRef({ onPick, onMove });
  handlers.current = { onPick, onMove };
  const fitted = useRef(false);

  useEffect(() => {
    let disposed = false;
    void loadMapLibre().then((maplibre) => {
      const element = container.current;
      if (disposed || !element) return;
      const first = points[0];
      const created = new maplibre.MapLibreMap({
        container: element,
        style: MAP_STYLE,
        center: first ? [first.longitude, first.latitude] : DEFAULT_CENTRE,
        zoom: first ? 13 : 11,
        attributionControl: { compact: true },
      });
      created.addControl(new maplibre.NavigationControl({ showCompass: false }), 'top-right');
      created.getCanvas().style.cursor = 'crosshair';
      created.on('click', (event) => handlers.current.onPick?.(event.lngLat.lat, event.lngLat.lng));
      map.current = created;
      draw(maplibre);
    });
    return () => {
      disposed = true;
      map.current?.remove();
      map.current = undefined;
    };
    // The map is created once; points are redrawn by the effect below.
  }, []);

  function draw(maplibre: Awaited<ReturnType<typeof loadMapLibre>>) {
    const current = map.current;
    if (!current) return;
    for (const marker of markers.current) marker.remove();
    markers.current = points.map((point, index) => {
      const element = document.createElement('div');
      element.textContent = point.label;
      Object.assign(element.style, {
        minWidth: '24px',
        height: '24px',
        padding: '0 6px',
        borderRadius: '12px',
        background: point.color ?? '#155EEF',
        color: '#FFFFFF',
        font: '700 12px system-ui',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        boxShadow: '0 1px 4px rgba(0,0,0,0.35)',
        cursor: 'grab',
      });
      const marker = new maplibre.Marker({ element, draggable: Boolean(handlers.current.onMove) })
        .setLngLat([point.longitude, point.latitude])
        .addTo(current);
      marker.on('dragend', () => {
        const at = marker.getLngLat();
        handlers.current.onMove?.(index, at.lat, at.lng);
      });
      return marker;
    });
    if (!fitted.current && points.length > 1) {
      const bounds = new maplibre.LngLatBounds();
      for (const point of points) bounds.extend([point.longitude, point.latitude]);
      current.fitBounds(bounds, { padding: 48, maxZoom: 15, duration: 0 });
      fitted.current = true;
    }
  }

  useEffect(() => {
    void loadMapLibre().then(draw);
  }, [points]);

  return (
    <Box
      ref={container}
      sx={{ height, borderRadius: 2, overflow: 'hidden', border: '1px solid #E7EBF2' }}
    />
  );
}
