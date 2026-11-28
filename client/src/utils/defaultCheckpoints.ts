import { Checkpoint, Volunteer } from '../types';

export const DEFAULT_CHECKPOINTS: Checkpoint[] = [
  {
    id: 1,
    id_event: 1,
    nama_pos: 'Pos 1 (KM 3,31)',
    kilometer: 3.31,
    latitude: -6.817893,
    longitude: 107.587672,
    radius_checkin: 50,
    radius_monitoring: 100,
  },
  {
    id: 2,
    id_event: 1,
    nama_pos: 'Pos 2 (KM 5,61)',
    kilometer: 5.61,
    latitude: -6.815126,
    longitude: 107.575957,
    radius_checkin: 50,
    radius_monitoring: 100,
  },
  {
    id: 3,
    id_event: 1,
    nama_pos: 'Pos 3 (KM 7,03)',
    kilometer: 7.03,
    latitude: -6.802151,
    longitude: 107.579192,
    radius_checkin: 50,
    radius_monitoring: 100,
  },
];

/**
 * Menyusun garis rute (<Polyline />) secara dinamis yang menyambungkan seluruh titik Pos Utama (hijau)
 * dan seluruh titik biru Marshal yang sudah login (baik dari tabel checkpoints maupun posisi aktif Marshal),
 * dimulai dari Pos 3 (Start/Finish) memutar searah jarum jam dan kembali ke Pos 3.
 */
export function buildOrderedRoutePolyline(
  checkpoints: Checkpoint[],
  volunteers?: Volunteer[]
): [number, number][] {
  const points: { lat: number; lng: number; isStart: boolean }[] = [];

  for (const cp of checkpoints || []) {
    const lat = Number(cp.latitude);
    const lng = Number(cp.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      points.push({
        lat,
        lng,
        isStart: cp.nama_pos.toLowerCase().startsWith('pos 3'),
      });
    }
  }

  // Sertakan juga titik koordinat Marshal yang sedang login jika belum terwakili di daftar checkpoints
  if (volunteers && volunteers.length > 0) {
    for (const v of volunteers) {
      if (v.role === 'Marshal' && v.current_lat !== null && v.current_lng !== null) {
        const vLat = Number(v.current_lat);
        const vLng = Number(v.current_lng);
        if (Number.isFinite(vLat) && Number.isFinite(vLng)) {
          const alreadyExists = points.some(
            (p) => Math.abs(p.lat - vLat) < 0.00005 && Math.abs(p.lng - vLng) < 0.00005
          );
          if (!alreadyExists) {
            points.push({ lat: vLat, lng: vLng, isStart: false });
          }
        }
      }
    }
  }

  if (points.length === 0) return [];
  if (points.length === 1) return [[points[0].lat, points[0].lng]];

  const centerLat = points.reduce((acc, p) => acc + p.lat, 0) / points.length;
  const centerLng = points.reduce((acc, p) => acc + p.lng, 0) / points.length;

  const getClockwiseAngle = (lat: number, lng: number) =>
    Math.atan2(lng - centerLng, lat - centerLat);

  const sorted = points.slice().sort((a, b) => {
    return getClockwiseAngle(a.lat, a.lng) - getClockwiseAngle(b.lat, b.lng);
  });

  const startIdx = sorted.findIndex((p) => p.isStart);
  const rotated =
    startIdx > 0
      ? [...sorted.slice(startIdx), ...sorted.slice(0, startIdx)]
      : sorted;

  const coords: [number, number][] = rotated.map((p) => [p.lat, p.lng]);
  if (coords.length > 1) {
    coords.push([coords[0][0], coords[0][1]]);
  }

  return coords;
}

/**
 * Menyusun garis penghubung khusus antar titik-titik biru Marshal yang sedang login.
 */
export function buildMarshalBluePolyline(
  checkpoints: Checkpoint[],
  volunteers?: Volunteer[]
): [number, number][] {
  const marshalPoints: { lat: number; lng: number }[] = [];

  for (const cp of checkpoints || []) {
    const lower = cp.nama_pos.toLowerCase();
    const isMain =
      lower.startsWith('pos 1') || lower.startsWith('pos 2') || lower.startsWith('pos 3');
    if (!isMain) {
      const lat = Number(cp.latitude);
      const lng = Number(cp.longitude);
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        marshalPoints.push({ lat, lng });
      }
    }
  }

  if (volunteers && volunteers.length > 0) {
    for (const v of volunteers) {
      if (v.role === 'Marshal' && v.current_lat !== null && v.current_lng !== null) {
        const vLat = Number(v.current_lat);
        const vLng = Number(v.current_lng);
        if (Number.isFinite(vLat) && Number.isFinite(vLng)) {
          const exists = marshalPoints.some(
            (p) => Math.abs(p.lat - vLat) < 0.00005 && Math.abs(p.lng - vLng) < 0.00005
          );
          if (!exists) {
            marshalPoints.push({ lat: vLat, lng: vLng });
          }
        }
      }
    }
  }

  if (marshalPoints.length < 2) return [];

  const centerLat =
    marshalPoints.reduce((acc, p) => acc + p.lat, 0) / marshalPoints.length;
  const centerLng =
    marshalPoints.reduce((acc, p) => acc + p.lng, 0) / marshalPoints.length;

  const sorted = marshalPoints
    .slice()
    .sort(
      (a, b) =>
        Math.atan2(a.lng - centerLng, a.lat - centerLat) -
        Math.atan2(b.lng - centerLng, b.lat - centerLat)
    );

  return sorted.map((p) => [p.lat, p.lng]);
}
