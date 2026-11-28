import { Checkpoint } from '../types';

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
 * Menyusun garis rute (<Polyline />) secara dinamis mengikuti seluruh titik Checkpoints aktif
 * (3 Pos Utama + titik Pos Marshal yang dibuat saat Marshal check-in), dimulai dari Pos 3 (Start/Finish)
 * memutar searah jarum jam dan kembali ke titik awal.
 */
export function buildOrderedRoutePolyline(checkpoints: Checkpoint[]): [number, number][] {
  if (!checkpoints || checkpoints.length === 0) return [];
  if (checkpoints.length === 1) {
    return [[Number(checkpoints[0].latitude), Number(checkpoints[0].longitude)]];
  }

  const centerLat =
    checkpoints.reduce((acc, cp) => acc + Number(cp.latitude), 0) / checkpoints.length;
  const centerLng =
    checkpoints.reduce((acc, cp) => acc + Number(cp.longitude), 0) / checkpoints.length;

  // Hitung sudut searah jarum jam dari titik tengah lintasan
  const getClockwiseAngle = (lat: number, lng: number) => {
    return Math.atan2(lng - centerLng, lat - centerLat);
  };

  const sorted = checkpoints.slice().sort((a, b) => {
    return (
      getClockwiseAngle(Number(a.latitude), Number(a.longitude)) -
      getClockwiseAngle(Number(b.latitude), Number(b.longitude))
    );
  });

  // Mulai loop dari Pos 3 (Start/Finish) bila tersedia
  const startIdx = sorted.findIndex((cp) =>
    cp.nama_pos.toLowerCase().startsWith('pos 3')
  );
  const rotated =
    startIdx > 0
      ? [...sorted.slice(startIdx), ...sorted.slice(0, startIdx)]
      : sorted;

  const coords: [number, number][] = rotated.map((cp) => [
    Number(cp.latitude),
    Number(cp.longitude),
  ]);

  if (coords.length > 1) {
    coords.push([coords[0][0], coords[0][1]]);
  }

  return coords;
}
