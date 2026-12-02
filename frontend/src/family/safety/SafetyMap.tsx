import "leaflet/dist/leaflet.css";

import { useEffect } from "react";
import { Circle, CircleMarker, MapContainer, Polyline, TileLayer, useMap, useMapEvents } from "react-leaflet";

import { safetyConfig } from "./safetyConfig";

/**
 * Карты страницы «Безопасность» (ТЗ 6.1) — отдельный ленивый чанк с Leaflet: он грузится, только когда семья
 * открывает этот раздел. Маркеры — кружки, без картинок Leaflet (им нужны пути к ассетам).
 */
export type Point = { lat: number; lng: number };

// Цвета темы (src/index.css): SVG-атрибуты Leaflet не понимают var(--…).
const HOME_COLOR = "#1b5e20"; // --color-primary
const NOW_COLOR = "#b71c1c"; // --color-danger
const TRACK_COLOR = "#1d4e86"; // --color-lake

function Tiles() {
  const { url, attribution, maxZoom } = safetyConfig.tiles;
  return <TileLayer url={url} attribution={attribution} maxZoom={maxZoom} />;
}

function FollowPoint({ point, zoom }: { point: Point | null; zoom: number }) {
  const map = useMap();
  useEffect(() => {
    if (point) map.setView([point.lat, point.lng], Math.max(map.getZoom(), zoom));
  }, [map, point, zoom]);
  return null;
}

function PickOnClick({ onPick }: { onPick: (point: Point) => void }) {
  useMapEvents({ click: (event) => onPick({ lat: event.latlng.lat, lng: event.latlng.lng }) });
  return null;
}

function center(point: Point | null): [number, number] {
  const { lat, lng } = point ?? safetyConfig.defaultCenter;
  return [lat, lng];
}

/** Дом: клик по карте ставит точку, круг — домашняя зона. */
export function HomeMap({ point, radius, label, onPick }: { point: Point | null; radius: number; label: string; onPick: (point: Point) => void }) {
  return (
    <div role="application" aria-label={label} className="h-80 overflow-hidden rounded-md border border-line">
      <MapContainer center={center(point)} zoom={point ? safetyConfig.zoom.home : safetyConfig.zoom.city} className="h-full w-full">
        <Tiles />
        <PickOnClick onPick={onPick} />
        <FollowPoint point={point} zoom={safetyConfig.zoom.home} />
        {point && (
          <>
            <Circle center={[point.lat, point.lng]} radius={radius} pathOptions={{ color: HOME_COLOR, weight: 2, fillOpacity: 0.12 }} />
            <CircleMarker center={[point.lat, point.lng]} radius={8} pathOptions={{ color: HOME_COLOR, fillColor: HOME_COLOR, fillOpacity: 1 }} />
          </>
        )}
      </MapContainer>
    </div>
  );
}

/** Где сейчас: последняя точка, трек за сутки и домашняя зона. */
export function WhereMap({ last, track, home, radius, label }: {
  last: Point | null;
  track: Point[];
  home: Point | null;
  radius: number;
  label: string;
}) {
  const focus = last ?? home;
  return (
    <div role="img" aria-label={label} className="h-80 overflow-hidden rounded-md border border-line">
      <MapContainer center={center(focus)} zoom={focus ? safetyConfig.zoom.home : safetyConfig.zoom.city} className="h-full w-full">
        <Tiles />
        <FollowPoint point={focus} zoom={safetyConfig.zoom.home} />
        {home && (
          <Circle center={[home.lat, home.lng]} radius={radius} pathOptions={{ color: HOME_COLOR, weight: 2, fillOpacity: 0.08 }} />
        )}
        {track.length > 1 && (
          <Polyline positions={track.map((p) => [p.lat, p.lng] as [number, number])} pathOptions={{ color: TRACK_COLOR, weight: 4, opacity: 0.8 }} />
        )}
        {last && (
          <CircleMarker center={[last.lat, last.lng]} radius={10} pathOptions={{ color: "#ffffff", weight: 3, fillColor: NOW_COLOR, fillOpacity: 1 }} />
        )}
      </MapContainer>
    </div>
  );
}
