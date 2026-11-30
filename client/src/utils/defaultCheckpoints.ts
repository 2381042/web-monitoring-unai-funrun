import { Checkpoint, Volunteer } from '../types';

export const DEFAULT_CHECKPOINTS: Checkpoint[] = [
  // 3 Pos Utama (Water Station dan Medis Pos): radius_checkin = 50 m, radius_monitoring = 100 m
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
  // 5 Titik Persimpangan Marshal: radius_checkin = 30 m, radius_monitoring = 50 m
  {
    id: 4,
    id_event: 1,
    nama_pos: 'Simpang Marshal 1 (KM 1,20)',
    kilometer: 1.2,
    latitude: -6.804189,
    longitude: 107.588176,
    radius_checkin: 30,
    radius_monitoring: 50,
  },
  {
    id: 5,
    id_event: 1,
    nama_pos: 'Simpang Marshal 2 (KM 2,50)',
    kilometer: 2.5,
    latitude: -6.818847,
    longitude: 107.586691,
    radius_checkin: 30,
    radius_monitoring: 50,
  },
  {
    id: 6,
    id_event: 1,
    nama_pos: 'Simpang Marshal 3 (KM 4,10)',
    kilometer: 4.1,
    latitude: -6.818416,
    longitude: 107.585828,
    radius_checkin: 30,
    radius_monitoring: 50,
  },
  {
    id: 7,
    id_event: 1,
    nama_pos: 'Simpang Marshal 4 (KM 6,10)',
    kilometer: 6.1,
    latitude: -6.821511,
    longitude: 107.580966,
    radius_checkin: 30,
    radius_monitoring: 50,
  },
  {
    id: 8,
    id_event: 1,
    nama_pos: 'Simpang Marshal 5 (KM 6,80)',
    kilometer: 6.8,
    latitude: -6.820536,
    longitude: 107.578028,
    radius_checkin: 30,
    radius_monitoring: 50,
  },
];

/**
 * Menyusun garis rute (<Polyline />) 7,2 km UNAI Fun Run mengikuti urutan lintasan:
 * Pos 3 (Start) -> Simpang Marshal 1 -> Pos 1 -> Simpang Marshal 2 -> Simpang Marshal 3 ->
 * Simpang Marshal 4 -> Simpang Marshal 5 -> Pos 2 -> Pos 3 (Finish).
 */
export function buildOrderedRoutePolyline(
  checkpoints: Checkpoint[],
  _volunteers?: Volunteer[]
): [number, number][] {
  if (!checkpoints || checkpoints.length === 0) return [];

  const routeOrderPrefixes = [
    'Pos 3',
    'Simpang Marshal 1',
    'Pos 1',
    'Simpang Marshal 2',
    'Simpang Marshal 3',
    'Simpang Marshal 4',
    'Simpang Marshal 5',
    'Pos 2',
    'Pos 3',
  ];

  const orderedCoords: [number, number][] = [];
  for (const prefix of routeOrderPrefixes) {
    const matched = checkpoints.find((cp) =>
      cp.nama_pos.toLowerCase().startsWith(prefix.toLowerCase())
    );
    if (matched) {
      orderedCoords.push([Number(matched.latitude), Number(matched.longitude)]);
    }
  }

  return orderedCoords;
}

/**
 * Menyusun garis penghubung titik-titik biru Simpang Marshal 1 s/d Simpang Marshal 5.
 */
export function buildMarshalBluePolyline(
  checkpoints: Checkpoint[],
  _volunteers?: Volunteer[]
): [number, number][] {
  if (!checkpoints || checkpoints.length === 0) return [];
  const marshalPrefixes = [
    'Simpang Marshal 1',
    'Simpang Marshal 2',
    'Simpang Marshal 3',
    'Simpang Marshal 4',
    'Simpang Marshal 5',
  ];
  const coords: [number, number][] = [];
  for (const prefix of marshalPrefixes) {
    const matched = checkpoints.find((cp) =>
      cp.nama_pos.toLowerCase().startsWith(prefix.toLowerCase())
    );
    if (matched) {
      coords.push([Number(matched.latitude), Number(matched.longitude)]);
    }
  }
  return coords;
}
