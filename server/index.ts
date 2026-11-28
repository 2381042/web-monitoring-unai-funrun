import express, { Request, Response, NextFunction } from 'express';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { Server as SocketIOServer, Socket } from 'socket.io';
import cors from 'cors';
import dotenv from 'dotenv';
import { PoolClient } from 'pg';
import { initDatabase, pool } from './db';
import { calculateHaversineDistance, toRadians, EARTH_RADIUS_METERS } from './haversine';

dotenv.config();

export { calculateHaversineDistance, toRadians, EARTH_RADIUS_METERS };

// ============================================================================
// KONFIGURASI SERVER, EXPRESS, & SOCKET.IO
// ============================================================================

const app = express();
const server = http.createServer(app);

export const io = new SocketIOServer(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  },
  maxHttpBufferSize: 100_000,
  pingInterval: 25_000,
  pingTimeout: 20_000,
  // Pulihkan sesi & event yang terlewat bila koneksi seluler terputus sebentar (< 2 menit)
  connectionStateRecovery: {
    maxDisconnectionDuration: 2 * 60 * 1000,
    skipMiddlewares: true,
  },
});

app.use(cors());
app.use(express.json({ limit: '50kb' }));

// Tangani body JSON rusak / terlalu besar agar tidak menghasilkan HTTP 500
app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (err && typeof err === 'object' && 'type' in err) {
    const type = (err as { type?: string }).type;
    if (type === 'entity.parse.failed') {
      return res.status(400).json({ success: false, message: 'Format data (JSON) yang dikirim tidak valid.' });
    }
    if (type === 'entity.too.large') {
      return res.status(413).json({ success: false, message: 'Ukuran data yang dikirim terlalu besar.' });
    }
  }
  return next(err);
});

// ============================================================================
// KONSTANTA ATURAN SISTEM (SESUAI PROJECT_SPEC.md)
// ============================================================================

const STATIC_ROLES: readonly string[] = ['Water Station', 'Medis Pos', 'Marshal'];
const MOBILE_ROLES: readonly string[] = ['Pacer', 'Tim Medis Mobile'];
const ALL_ROLES: readonly string[] = [...STATIC_ROLES, ...MOBILE_ROLES];
const INCIDENT_CATEGORIES: readonly string[] = [
  'Kram Otot / Spray',
  'Pelari Kolaps',
  'Peserta Tersesat',
  'Stok Air Menipis',
];
const COORDINATOR_ROLE = 'Koordinator';
const UNIFORM_PIN = '202601';
const MAX_ACCURACY_METERS = 50; // Filter akurasi sensor coords.accuracy <= 50 m
const UNKNOWN_TIMEOUT_SECONDS = 180; // > 180 detik tanpa update -> Unknown
const STALE_CHECK_INTERVAL_MS = 10_000; // Background interval tiap 10 detik
const DEFAULT_LAT = -6.817893;
const DEFAULT_LNG = 107.587672;

// ============================================================================
// HELPER VALIDASI & SANITASI INPUT
// ============================================================================

class ValidationError extends Error {
  status: number;
  extra?: Record<string, unknown>;
  constructor(message: string, status = 400, extra?: Record<string, unknown>) {
    super(message);
    this.name = 'ValidationError';
    this.status = status;
    this.extra = extra;
  }
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Membersihkan teks: hapus karakter kontrol, tag HTML/kutip ganda/backtick, rapikan spasi, batasi panjang. */
function cleanText(value: unknown, maxLength: number): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'object') return '';
  return String(value)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/[<>"`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function toFiniteNumber(value: unknown): number | null {
  if (value === undefined || value === null || value === '' || typeof value === 'boolean') return null;
  if (typeof value === 'object') return null;
  const n = typeof value === 'number' ? value : Number(String(value).trim().replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function parseLatitude(value: unknown): number | null {
  const n = toFiniteNumber(value);
  return n !== null && n >= -90 && n <= 90 ? n : null;
}

function parseLongitude(value: unknown): number | null {
  const n = toFiniteNumber(value);
  return n !== null && n >= -180 && n <= 180 ? n : null;
}

function parseAccuracy(value: unknown): number | null {
  const n = toFiniteNumber(value);
  return n !== null && n >= 0 && n <= 100_000 ? n : null;
}

function parsePositiveInt(value: unknown): number | null {
  const n = toFiniteNumber(value);
  return n !== null && Number.isInteger(n) && n > 0 && n <= 2_147_483_647 ? n : null;
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

/** Kirim respons error yang aman (tanpa membocorkan detail internal) dan tanpa menjatuhkan proses Node.js. */
function sendError(res: Response, error: unknown, fallbackMessage: string) {
  if (error instanceof ValidationError) {
    return res.status(error.status).json({ success: false, message: error.message, ...(error.extra || {}) });
  }
  const code = (error as { code?: string })?.code;
  if (code === '23503') {
    return res.status(400).json({ success: false, message: 'Data rujukan (relawan/pos/insiden) tidak ditemukan di basis data.' });
  }
  if (code === '22P02' || code === '22003') {
    return res.status(400).json({ success: false, message: 'Format atau rentang angka yang dikirim tidak valid.' });
  }
  if (code === 'ECONNREFUSED' || code === '57P01' || code === '53300' || code === '57014') {
    console.error(`[DB] ${fallbackMessage}`, error);
    return res.status(503).json({ success: false, message: 'Basis data sedang sibuk atau tidak dapat diakses. Silakan coba lagi beberapa detik lagi.' });
  }
  console.error(`[API] ${fallbackMessage}`, error);
  return res.status(500).json({ success: false, message: fallbackMessage });
}

function errorMessageForSocket(error: unknown, fallback: string): string {
  if (error instanceof ValidationError) return error.message;
  const code = (error as { code?: string })?.code;
  if (code === '23503') return 'Data rujukan (relawan/pos/insiden) tidak ditemukan di basis data.';
  console.error(`[Socket.IO] ${fallback}`, error);
  return fallback;
}

/** Jalankan beberapa query dalam satu transaksi atomik dengan koneksi pool yang selalu dilepas. */
async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // abaikan error rollback
    }
    throw error;
  } finally {
    client.release();
  }
}

// ============================================================================
// HELPER QUERY DATA (JOIN)
// ============================================================================

const VOLUNTEER_SELECT = `
  SELECT
    v.*,
    cp.nama_pos,
    cp.kilometer AS checkpoint_kilometer,
    cp.latitude AS checkpoint_lat,
    cp.longitude AS checkpoint_lng,
    cp.radius_checkin,
    cp.radius_monitoring
  FROM volunteers v
  LEFT JOIN checkpoints cp ON v.id_checkpoint = cp.id`;

const INCIDENT_SELECT = `
  SELECT
    i.*,
    v_pelapor.nama_relawan AS nama_pelapor,
    v_pelapor.role AS role_pelapor,
    v_penangani.nama_relawan AS nama_penangani,
    v_penangani.role AS role_penangani,
    cp.nama_pos AS nama_pos_terdekat,
    cp.kilometer AS kilometer_pos_terdekat,
    CASE WHEN i.handled_at IS NOT NULL
      THEN EXTRACT(EPOCH FROM (i.handled_at - i.created_at))::float ELSE NULL END AS durasi_tanggap_detik,
    CASE WHEN i.resolved_at IS NOT NULL
      THEN EXTRACT(EPOCH FROM (i.resolved_at - i.created_at))::float ELSE NULL END AS durasi_selesai_detik
  FROM incidents i
  LEFT JOIN volunteers v_pelapor ON i.id_pelapor = v_pelapor.id
  LEFT JOIN volunteers v_penangani ON i.id_penangani = v_penangani.id
  LEFT JOIN checkpoints cp ON i.id_checkpoint_terdekat = cp.id`;

async function getEnrichedVolunteer(volunteerId: number) {
  const res = await pool.query(`${VOLUNTEER_SELECT} WHERE v.id = $1`, [volunteerId]);
  return res.rows[0] || null;
}

async function getAllEnrichedVolunteers(eventId?: number) {
  const params: unknown[] = [COORDINATOR_ROLE];
  let where = 'WHERE v.role <> $1';
  if (eventId) {
    params.push(eventId);
    where += ' AND v.id_event = $2';
  }
  const res = await pool.query(`${VOLUNTEER_SELECT} ${where} ORDER BY v.id DESC`, params);
  return res.rows;
}

async function getEnrichedIncident(incidentId: number) {
  const res = await pool.query(`${INCIDENT_SELECT} WHERE i.id = $1`, [incidentId]);
  return res.rows[0] || null;
}

async function getAllEnrichedIncidents(eventId?: number) {
  const params: unknown[] = [];
  let where = '';
  if (eventId) {
    params.push(eventId);
    where = 'WHERE i.id_event = $1';
  }
  const res = await pool.query(`${INCIDENT_SELECT} ${where} ORDER BY i.created_at DESC, i.id DESC`, params);
  return res.rows;
}

async function getActiveEvent(requestedEventId: number | null) {
  if (requestedEventId) {
    const byId = await pool.query('SELECT * FROM events WHERE id = $1 LIMIT 1', [requestedEventId]);
    if (byId.rows[0]) return byId.rows[0];
  }
  const first = await pool.query('SELECT * FROM events ORDER BY id ASC LIMIT 1');
  return first.rows[0] || null;
}

/** Akun penangani untuk Koordinator yang login di Dashboard (dibuat sekali, aman dari race condition). */
async function getOrCreateCoordinatorVolunteer(eventId: number, usernameRaw: unknown): Promise<number> {
  const username = cleanText(usernameRaw, 40) || 'admin';
  const coordName = `Koordinator (${username})`;
  return withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`coord:${eventId}:${coordName.toLowerCase()}`]);
    const existing = await client.query(
      `SELECT id FROM volunteers
       WHERE id_event = $1 AND LOWER(nama_relawan) = LOWER($2) AND role = $3
       ORDER BY id ASC LIMIT 1`,
      [eventId, coordName, COORDINATOR_ROLE]
    );
    if (existing.rows[0]) return existing.rows[0].id as number;
    const created = await client.query(
      `INSERT INTO volunteers (
         id_event, id_checkpoint, nama_relawan, role,
         current_lat, current_lng, status_lokasi, check_in_time, last_seen_at
       )
       VALUES ($1, NULL, $2, $3, NULL, NULL, 'Active', NOW(), NOW())
       RETURNING id`,
      [eventId, coordName, COORDINATOR_ROLE]
    );
    return created.rows[0].id as number;
  });
}

// ============================================================================
// REST API ENDPOINTS
// ============================================================================

app.get('/api/health', async (_req: Request, res: Response) => {
  try {
    const dbRes = await pool.query('SELECT NOW() AS time');
    res.json({
      status: 'ok',
      dbTime: dbRes.rows[0].time,
      pool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount },
      socketClients: io.engine.clientsCount,
    });
  } catch (err) {
    sendError(res, err, 'Basis data tidak dapat diakses.');
  }
});

/**
 * 1. POST /api/coordinator/login (UC-01)
 * Autentikasi kredensial khusus Koordinator (default username: admin, password: unai2026 / PIN 202601)
 */
app.post('/api/coordinator/login', (req: Request, res: Response) => {
  try {
    const body = asObject(req.body);
    const validUsername = (process.env.COORDINATOR_USERNAME || 'admin').trim();
    const validPassword = (process.env.COORDINATOR_PASSWORD || 'unai2026').trim();

    const inputUsername = cleanText(body.username, 50);
    const inputPassword = typeof body.password === 'string' ? body.password.trim().slice(0, 100) : '';

    if (!inputUsername || !inputPassword) {
      throw new ValidationError('Username dan password Koordinator wajib diisi.');
    }

    if (
      inputUsername.toLowerCase() === validUsername.toLowerCase() &&
      (inputPassword === validPassword || inputPassword === UNIFORM_PIN)
    ) {
      return res.json({
        success: true,
        role: 'Coordinator',
        username: validUsername,
        message: 'Autentikasi Koordinator (Race Director & Admin) berhasil.',
      });
    }

    return res.status(401).json({
      success: false,
      message: 'Kredensial Koordinator tidak valid. Periksa kembali username dan password Anda.',
    });
  } catch (error) {
    return sendError(res, error, 'Gagal memproses login Koordinator.');
  }
});

/**
 * 2. GET /api/init
 * Event aktif, daftar Checkpoints, Volunteers (tanpa akun sistem Koordinator), dan Incidents (join lengkap).
 */
app.get('/api/init', async (_req: Request, res: Response) => {
  try {
    const activeEvent = await getActiveEvent(null);
    const eventId: number | undefined = activeEvent ? activeEvent.id : undefined;

    const [checkpointsRes, volunteers, incidents] = await Promise.all([
      eventId
        ? pool.query('SELECT * FROM checkpoints WHERE id_event = $1 ORDER BY id ASC', [eventId])
        : pool.query('SELECT * FROM checkpoints ORDER BY id ASC'),
      getAllEnrichedVolunteers(eventId),
      getAllEnrichedIncidents(eventId),
    ]);

    return res.json({
      success: true,
      event: activeEvent,
      checkpoints: checkpointsRes.rows,
      volunteers,
      incidents,
      server_time: Date.now(),
    });
  } catch (error) {
    return sendError(res, error, 'Gagal mengambil data inisialisasi sistem.');
  }
});

/**
 * 3. PUT /api/checkpoints/:id (Subbab 2.2.B) — Kalibrasi koordinat titik pos oleh Koordinator.
 */
app.put('/api/checkpoints/:id', async (req: Request, res: Response) => {
  try {
    const checkpointId = parsePositiveInt(req.params.id);
    if (!checkpointId) throw new ValidationError('ID Checkpoint tidak valid.');

    const body = asObject(req.body);
    const latNum = parseLatitude(body.latitude);
    const lngNum = parseLongitude(body.longitude);
    if (latNum === null || lngNum === null) {
      throw new ValidationError('Koordinat tidak valid. Latitude harus di antara -90..90 dan Longitude di antara -180..180.');
    }

    const updateRes = await pool.query(
      `UPDATE checkpoints SET latitude = $1, longitude = $2 WHERE id = $3 RETURNING *`,
      [latNum, lngNum, checkpointId]
    );
    if (updateRes.rowCount === 0) throw new ValidationError('Titik pos (Checkpoint) tidak ditemukan.', 404);

    const updatedCheckpoint = updateRes.rows[0];
    io.emit('checkpoint_updated', updatedCheckpoint);

    return res.json({
      success: true,
      message: `Koordinat ${updatedCheckpoint.nama_pos} berhasil dikalibrasi.`,
      checkpoint: updatedCheckpoint,
    });
  } catch (error) {
    return sendError(res, error, 'Gagal memperbarui koordinat titik pos.');
  }
});

/**
 * 4. POST /api/volunteers/checkin (UC-01, UC-02, UC-03)
 * - Validasi PIN acara seragam (202601), filter akurasi coords.accuracy <= 50 m.
 * - Water Station / Medis Pos: memilih Pos Utama (Pos 1, 2, 3), Active jika d <= radius_checkin (50 m).
 * - Marshal: membuat/menetapkan titik pos Marshal sendiri secara dinamis berdasarkan koordinat GPS saat login/check-in
 *   (radius_checkin = 100 m, radius_monitoring = 300 m).
 * - Pacer / Tim Medis Mobile: Active (Mobile), id_checkpoint = NULL.
 * - Nama yang sama pada event yang sama diperbarui (bukan diduplikasi) secara atomik.
 */
app.post('/api/volunteers/checkin', async (req: Request, res: Response) => {
  try {
    const body = asObject(req.body);

    const namaRelawan = cleanText(body.nama_relawan, 100);
    if (namaRelawan.length < 2) throw new ValidationError('Nama relawan wajib diisi (minimal 2 karakter).');
    if (!/[\p{L}\p{N}]/u.test(namaRelawan)) throw new ValidationError('Nama relawan harus mengandung huruf atau angka.');

    const role = cleanText(body.role, 50);
    if (!ALL_ROLES.includes(role)) {
      throw new ValidationError(`Peran tugas tidak valid. Pilih salah satu dari: ${ALL_ROLES.join(', ')}.`);
    }

    // UC-01: Validasi PIN sesi acara
    const activeEvent = await getActiveEvent(parsePositiveInt(body.id_event));
    if (!activeEvent) throw new ValidationError('Data event aktif tidak ditemukan di basis data.', 404);

    const submittedPin = cleanText(body.pin_acara, 20).replace(/\s/g, '') || UNIFORM_PIN;
    const expectedPin = String(activeEvent.pin_acara || UNIFORM_PIN).trim();
    if (submittedPin !== expectedPin && submittedPin !== UNIFORM_PIN) {
      throw new ValidationError('Kode PIN Acara tidak valid. Gunakan PIN acara seragam 202601.', 401);
    }

    // Filter akurasi sensor (wajib ada & valid)
    const accValue = parseAccuracy(body.accuracy_meter ?? body.accuracy);
    if (accValue === null) {
      throw new ValidationError('Nilai akurasi GPS (coords.accuracy) tidak terbaca atau tidak valid. Aktifkan GPS lalu coba lagi.');
    }
    if (accValue > MAX_ACCURACY_METERS) {
      throw new ValidationError(
        `Presensi ditolak sementara: Galat akurasi sensor GPS (${accValue.toFixed(1)} m) melebihi batas maksimal ${MAX_ACCURACY_METERS} m. Pastikan GPS aktif di ruang terbuka lalu coba lagi.`,
        400,
        { code: 'ACCURACY_TOO_LOW', accuracy_meter: accValue }
      );
    }

    const isMobileRole = MOBILE_ROLES.includes(role);
    const isMarshalRole = role === 'Marshal';
    const latInput = parseLatitude(body.latitude);
    const lngInput = parseLongitude(body.longitude);

    // Nama/label titik pos opsional yang diinput Marshal saat check-in
    const rawMarshalPostLabel = cleanText(body.nama_pos_marshal ?? body.nama_pos, 100);
    const marshalPostName = rawMarshalPostLabel
      ? rawMarshalPostLabel.toLowerCase().includes('marshal')
        ? rawMarshalPostLabel
        : `Marshal: ${rawMarshalPostLabel}`
      : `Pos Marshal - ${namaRelawan}`;

    let checkpointId: number | null = null;
    let checkpointName: string | null = null;
    let distanceMeters: number | null = null;
    let maxCheckinRadius: number | null = null;

    if (isMarshalRole) {
      if (latInput === null || lngInput === null) {
        throw new ValidationError('Koordinat GPS wajib valid (latitude -90..90, longitude -180..180) untuk menetapkan titik pos Marshal.');
      }
      // Marshal membuat/menetapkan titik posnya sendiri di lokasi GPS saat check-in (jarak d = 0 m <= 100 m)
      distanceMeters = 0;
      maxCheckinRadius = 100;
      checkpointName = marshalPostName;
    } else if (!isMobileRole) {
      // Water Station & Medis Pos: validasi terhadap Pos Utama yang dipilih
      if (latInput === null || lngInput === null) {
        throw new ValidationError('Koordinat GPS wajib valid (latitude -90..90, longitude -180..180) untuk validasi Geofencing.');
      }
      const requestedCheckpointId = parsePositiveInt(body.id_checkpoint);
      if (!requestedCheckpointId) {
        throw new ValidationError('Titik Pos Tugas wajib dipilih untuk peran Water Station / Medis Pos.');
      }
      const cpRes = await pool.query('SELECT * FROM checkpoints WHERE id = $1 AND id_event = $2 LIMIT 1', [
        requestedCheckpointId,
        activeEvent.id,
      ]);
      const checkpoint = cpRes.rows[0];
      if (!checkpoint) throw new ValidationError('Titik Pos Tugas (Checkpoint) tidak ditemukan.', 404);

      distanceMeters = calculateHaversineDistance(
        latInput,
        lngInput,
        Number(checkpoint.latitude),
        Number(checkpoint.longitude)
      );
      maxCheckinRadius = Number(checkpoint.radius_checkin) || 50;

      if (distanceMeters > maxCheckinRadius) {
        throw new ValidationError(
          `Presensi Geofencing ditolak: Jarak Anda ke ${checkpoint.nama_pos} adalah ${distanceMeters.toFixed(1)} m, melebihi batas radius check-in peran ${role} (<= ${maxCheckinRadius} m). Silakan mendekat ke titik tugas.`,
          400,
          {
            code: 'OUTSIDE_GEOFENCE_CHECKIN',
            jarak_ke_pos_meter: round2(distanceMeters),
            batas_radius_meter: maxCheckinRadius,
            nama_pos: checkpoint.nama_pos,
          }
        );
      }
      checkpointId = checkpoint.id;
      checkpointName = checkpoint.nama_pos;
    }

    const finalLat = latInput ?? DEFAULT_LAT;
    const finalLng = lngInput ?? DEFAULT_LNG;
    const statusLokasi = isMobileRole ? 'Active (Mobile)' : 'Active';
    const roundedDistance = distanceMeters === null ? null : round2(distanceMeters);

    let createdOrUpdatedMarshalCheckpoint: Record<string, unknown> | null = null;

    // Transaksi atomik + advisory lock per nama agar double-click / check-in bersamaan tidak membuat baris ganda
    const volunteerId = await withTransaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `volunteer:${activeEvent.id}:${namaRelawan.toLowerCase()}`,
      ]);
      const existing = await client.query(
        `SELECT id, id_checkpoint FROM volunteers
         WHERE id_event = $1 AND LOWER(nama_relawan) = LOWER($2) AND role <> $3
         ORDER BY id ASC LIMIT 1`,
        [activeEvent.id, namaRelawan, COORDINATOR_ROLE]
      );

      // Jika peran adalah Marshal, buat atau perbarui titik checkpoint dinamis milik Marshal ini
      if (isMarshalRole) {
        const marshalRadiusCheckin = 100;
        const marshalRadiusMonitoring = 300;
        let existingMarshalCpId: number | null = null;

        if (existing.rows[0]?.id_checkpoint) {
          const checkCpRes = await client.query(
            `SELECT id, nama_pos FROM checkpoints WHERE id = $1 AND nama_pos NOT LIKE 'Pos 1%' AND nama_pos NOT LIKE 'Pos 2%' AND nama_pos NOT LIKE 'Pos 3%' LIMIT 1`,
            [existing.rows[0].id_checkpoint]
          );
          if (checkCpRes.rows[0]) {
            existingMarshalCpId = checkCpRes.rows[0].id;
          }
        }

        if (existingMarshalCpId) {
          const updatedCpRes = await client.query(
            `UPDATE checkpoints
             SET nama_pos = $1,
                 latitude = $2,
                 longitude = $3,
                 radius_checkin = $4,
                 radius_monitoring = $5
             WHERE id = $6
             RETURNING *`,
            [marshalPostName, finalLat, finalLng, marshalRadiusCheckin, marshalRadiusMonitoring, existingMarshalCpId]
          );
          createdOrUpdatedMarshalCheckpoint = updatedCpRes.rows[0];
          checkpointId = existingMarshalCpId;
        } else {
          const insertedCpRes = await client.query(
            `INSERT INTO checkpoints (
               id_event, nama_pos, kilometer, latitude, longitude, radius_checkin, radius_monitoring
             )
             VALUES ($1, $2, 0, $3, $4, $5, $6)
             RETURNING *`,
            [activeEvent.id, marshalPostName, finalLat, finalLng, marshalRadiusCheckin, marshalRadiusMonitoring]
          );
          createdOrUpdatedMarshalCheckpoint = insertedCpRes.rows[0];
          checkpointId = insertedCpRes.rows[0].id;
        }
      }

      let id: number;
      if (existing.rows[0]) {
        id = existing.rows[0].id;
        await client.query(
          `UPDATE volunteers
           SET id_checkpoint = $1, nama_relawan = $2, role = $3,
               current_lat = $4, current_lng = $5, status_lokasi = $6,
               check_in_time = NOW(), last_seen_at = NOW()
           WHERE id = $7`,
          [checkpointId, namaRelawan, role, finalLat, finalLng, statusLokasi, id]
        );
      } else {
        const inserted = await client.query(
          `INSERT INTO volunteers (
             id_event, id_checkpoint, nama_relawan, role,
             current_lat, current_lng, status_lokasi, check_in_time, last_seen_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW())
           RETURNING id`,
          [activeEvent.id, checkpointId, namaRelawan, role, finalLat, finalLng, statusLokasi]
        );
        id = inserted.rows[0].id;
      }

      await client.query(
        `INSERT INTO location_logs (
           id_volunteer, latitude, longitude, accuracy_meter,
           jarak_ke_pos_meter, status_lokasi, recorded_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
        [id, finalLat, finalLng, accValue, roundedDistance, statusLokasi]
      );
      return id;
    });

    if (createdOrUpdatedMarshalCheckpoint) {
      io.emit('checkpoint_updated', createdOrUpdatedMarshalCheckpoint);
    }

    const enrichedVolunteer = await getEnrichedVolunteer(volunteerId);
    io.emit('volunteer_updated', enrichedVolunteer);

    return res.status(201).json({
      success: true,
      message: isMobileRole
        ? 'Check-In Kesiapan Tugas berhasil! Status Anda kini Active (Mobile).'
        : isMarshalRole
        ? `Titik pos "${checkpointName}" berhasil ditetapkan pada lokasi GPS Anda (${finalLat.toFixed(5)}, ${finalLng.toFixed(5)}). Radius pemantauan Marshal <= 300 m. Status: Active.`
        : `Check-In Geofencing berhasil di ${checkpointName} (Jarak: ${(distanceMeters as number).toFixed(1)} m <= ${maxCheckinRadius} m). Status: Active.`,
      volunteer: enrichedVolunteer,
      checkpoint: createdOrUpdatedMarshalCheckpoint,
      jarak_ke_pos_meter: roundedDistance,
      accuracy_meter: accValue,
    });
  } catch (error) {
    return sendError(res, error, 'Terjadi kesalahan pada server saat memproses check-in relawan.');
  }
});

/**
 * 5. POST /api/volunteers/poll (UC-04) — Periodic polling tiap 60 detik.
 * - accuracy > 50 m: status dipertahankan (mencegah false out-of-area), last_seen_at diperbarui, tetap dicatat.
 * - accuracy <= 50 m: d <= radius_monitoring (100 m Pos / 50 m Marshal) -> Active, selain itu Out of Area.
 */
app.post('/api/volunteers/poll', async (req: Request, res: Response) => {
  try {
    const body = asObject(req.body);
    const volunteerId = parsePositiveInt(body.id_volunteer);
    if (!volunteerId) throw new ValidationError('id_volunteer tidak valid.');

    const latNum = parseLatitude(body.latitude);
    const lngNum = parseLongitude(body.longitude);
    if (latNum === null || lngNum === null) {
      throw new ValidationError('Koordinat GPS tidak valid (latitude -90..90, longitude -180..180).');
    }
    const accNum = parseAccuracy(body.accuracy_meter ?? body.accuracy);
    if (accNum === null) throw new ValidationError('Nilai akurasi GPS (accuracy_meter) tidak valid.');

    const currentVol = await getEnrichedVolunteer(volunteerId);
    if (!currentVol || currentVol.role === COORDINATOR_ROLE) {
      throw new ValidationError('Data relawan tidak ditemukan di server. Silakan Check-In ulang.', 404);
    }

    const isMobileRole = MOBILE_ROLES.includes(currentVol.role);

    let distanceToPost: number | null = null;
    if (currentVol.id_checkpoint && currentVol.checkpoint_lat !== null && currentVol.checkpoint_lng !== null) {
      distanceToPost = round2(
        calculateHaversineDistance(latNum, lngNum, Number(currentVol.checkpoint_lat), Number(currentVol.checkpoint_lng))
      );
    }

    let nextStatus: string = currentVol.status_lokasi;
    let ignoredAccuracy = false;

    if (accNum > MAX_ACCURACY_METERS) {
      ignoredAccuracy = true;
      await pool.query('UPDATE volunteers SET last_seen_at = NOW() WHERE id = $1', [volunteerId]);
    } else {
      if (isMobileRole) {
        nextStatus = 'Active (Mobile)';
      } else if (currentVol.id_checkpoint) {
        const radiusMonitoring =
          currentVol.radius_monitoring !== null && currentVol.radius_monitoring !== undefined
            ? Number(currentVol.radius_monitoring)
            : currentVol.role === 'Marshal'
            ? 300
            : 100;
        nextStatus = distanceToPost !== null && distanceToPost <= radiusMonitoring ? 'Active' : 'Out of Area';
      }
      await pool.query(
        `UPDATE volunteers
         SET current_lat = $1, current_lng = $2, status_lokasi = $3, last_seen_at = NOW()
         WHERE id = $4`,
        [latNum, lngNum, nextStatus, volunteerId]
      );
    }

    await pool.query(
      `INSERT INTO location_logs (
         id_volunteer, latitude, longitude, accuracy_meter,
         jarak_ke_pos_meter, status_lokasi, recorded_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
      [volunteerId, latNum, lngNum, accNum, distanceToPost, nextStatus]
    );

    const updatedVolunteer = await getEnrichedVolunteer(volunteerId);
    io.emit('volunteer_updated', updatedVolunteer);

    return res.json({
      success: true,
      ignored_accuracy: ignoredAccuracy,
      message: ignoredAccuracy
        ? `Pembacaan sensor diabaikan sementara karena akurasi (${accNum.toFixed(1)} m) > ${MAX_ACCURACY_METERS} m. Status dipertahankan: ${nextStatus}.`
        : `Lokasi berkala diperbarui. Status: ${nextStatus}.`,
      volunteer: updatedVolunteer,
      jarak_ke_pos_meter: distanceToPost,
      accuracy_meter: accNum,
    });
  } catch (error) {
    return sendError(res, error, 'Gagal memproses pembaruan lokasi berkala relawan.');
  }
});

// ============================================================================
// BACKGROUND INTERVAL TIAP 10 DETIK: TRANSISI OTOMATIS KE 'Unknown' (> 180 DETIK)
// ============================================================================

let staleCheckRunning = false;

export async function checkStaleVolunteers(): Promise<void> {
  if (staleCheckRunning) return; // cegah eksekusi tumpang-tindih bila DB lambat
  staleCheckRunning = true;
  try {
    // Satu statement atomik: hanya baris yang benar-benar > 180 detik tanpa update yang diubah
    const staleRes = await pool.query(
      `WITH stale AS (
         UPDATE volunteers v
         SET status_lokasi = 'Unknown'
         WHERE v.role = ANY($1::text[])
           AND v.last_seen_at IS NOT NULL
           AND v.last_seen_at < NOW() - make_interval(secs => $2)
           AND v.status_lokasi <> 'Unknown'
         RETURNING v.id, v.current_lat, v.current_lng, v.id_checkpoint
       )
       SELECT s.*, cp.latitude AS cp_lat, cp.longitude AS cp_lng
       FROM stale s
       LEFT JOIN checkpoints cp ON cp.id = s.id_checkpoint`,
      [STATIC_ROLES, UNKNOWN_TIMEOUT_SECONDS]
    );

    for (const vol of staleRes.rows) {
      const logLat = vol.current_lat !== null ? Number(vol.current_lat) : Number(vol.cp_lat ?? DEFAULT_LAT);
      const logLng = vol.current_lng !== null ? Number(vol.current_lng) : Number(vol.cp_lng ?? DEFAULT_LNG);
      const distanceToPost =
        vol.cp_lat !== null && vol.cp_lng !== null
          ? round2(calculateHaversineDistance(logLat, logLng, Number(vol.cp_lat), Number(vol.cp_lng)))
          : null;

      await pool.query(
        `INSERT INTO location_logs (
           id_volunteer, latitude, longitude, accuracy_meter,
           jarak_ke_pos_meter, status_lokasi, recorded_at
         )
         VALUES ($1, $2, $3, 0, $4, 'Unknown', NOW())`,
        [vol.id, logLat, logLng, distanceToPost]
      );

      const updatedVolunteer = await getEnrichedVolunteer(vol.id);
      if (updatedVolunteer) io.emit('volunteer_updated', updatedVolunteer);
    }
  } catch (error) {
    console.error('[Background Interval 10s] Error memeriksa timeout relawan (server tetap berjalan):', error);
  } finally {
    staleCheckRunning = false;
  }
}

// ============================================================================
// ALUR 14 LANGKAH SEQUENCE DIAGRAM SOCKET.IO (BAGIAN 5 & GAMBAR 3)
// ============================================================================

/** Langkah 1–6: send_alert -> hitung pos terdekat -> INSERT 'New' -> io.emit('new_incident'). */
async function handleSendAlert(rawPayload: unknown) {
  const payload = asObject(rawPayload);

  const kategoriInsiden = cleanText(payload.kategori ?? payload.kategori_insiden, 50);
  if (!INCIDENT_CATEGORIES.includes(kategoriInsiden)) {
    throw new ValidationError(`Kategori insiden tidak valid. Pilih salah satu: ${INCIDENT_CATEGORIES.join(', ')}.`);
  }

  const latNum = parseLatitude(payload.lat ?? payload.incident_lat);
  const lngNum = parseLongitude(payload.lng ?? payload.incident_lng);
  if (latNum === null || lngNum === null) {
    throw new ValidationError('Koordinat lokasi insiden tidak valid (latitude -90..90, longitude -180..180).');
  }

  const idPelapor = parsePositiveInt(payload.id_pelapor);
  if (!idPelapor) throw new ValidationError('ID relawan pelapor (id_pelapor) tidak valid.');

  const catatan = cleanText(payload.catatan, 500) || null;

  const pelaporRes = await pool.query('SELECT id, id_event FROM volunteers WHERE id = $1 LIMIT 1', [idPelapor]);
  const pelapor = pelaporRes.rows[0];
  if (!pelapor) throw new ValidationError('Relawan pelapor tidak ditemukan di server. Silakan Check-In ulang.', 404);
  const eventId: number = pelapor.id_event;

  // Langkah 3: jarak Haversine ke seluruh Checkpoints untuk pos acuan terdekat
  const cpRes = await pool.query('SELECT * FROM checkpoints WHERE id_event = $1 ORDER BY id ASC', [eventId]);
  const checkpoints = cpRes.rows;
  if (checkpoints.length === 0) throw new ValidationError('Daftar titik pos kosong, tidak dapat menghitung pos terdekat.');

  let nearestCheckpoint = checkpoints[0];
  let minDistance = Number.POSITIVE_INFINITY;
  for (const cp of checkpoints) {
    const dist = calculateHaversineDistance(latNum, lngNum, Number(cp.latitude), Number(cp.longitude));
    if (dist < minDistance) {
      minDistance = dist;
      nearestCheckpoint = cp;
    }
  }

  // Langkah 4–5: INSERT 'New' secara atomik + cegah laporan ganda akibat double-click / kirim ulang
  const { incidentId, duplicate } = await withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`sos:${idPelapor}`]);
    const dup = await client.query(
      `SELECT id FROM incidents
       WHERE id_pelapor = $1 AND kategori_insiden = $2 AND status_insiden = 'New'
         AND created_at > NOW() - INTERVAL '20 seconds'
       ORDER BY id DESC LIMIT 1`,
      [idPelapor, kategoriInsiden]
    );
    if (dup.rows[0]) return { incidentId: dup.rows[0].id as number, duplicate: true };

    const inserted = await client.query(
      `INSERT INTO incidents (
         id_event, id_pelapor, id_penangani, id_checkpoint_terdekat,
         kategori_insiden, catatan, incident_lat, incident_lng,
         jarak_pos_meter, status_insiden, created_at
       )
       VALUES ($1, $2, NULL, $3, $4, $5, $6, $7, $8, 'New', NOW())
       RETURNING id`,
      [eventId, idPelapor, nearestCheckpoint.id, kategoriInsiden, catatan, latNum, lngNum, round2(minDistance)]
    );
    return { incidentId: inserted.rows[0].id as number, duplicate: false };
  });

  const enrichedIncident = await getEnrichedIncident(incidentId);
  const clientTs = toFiniteNumber(payload.client_timestamp);
  const broadcastPayload = {
    ...enrichedIncident,
    incident_id: incidentId,
    server_timestamp: Date.now(),
    client_timestamp: clientTs ?? Date.now(),
    duplicate,
  };

  // Langkah 6: siarkan ke Dashboard & perangkat medis (laporan ganda tidak disiarkan ulang)
  if (!duplicate) io.emit('new_incident', broadcastPayload);

  return broadcastPayload;
}

/** Langkah 7–14: update_status Handled (penguncian atomik id_penangani) / Resolved. */
async function handleUpdateIncidentStatus(rawPayload: unknown) {
  const payload = asObject(rawPayload);

  const incidentId = parsePositiveInt(payload.incident_id ?? payload.id);
  if (!incidentId) throw new ValidationError('incident_id tidak valid.');

  const targetStatus = cleanText(payload.status, 20);
  if (targetStatus !== 'Handled' && targetStatus !== 'Resolved') {
    throw new ValidationError('Status insiden tidak valid. Gunakan Handled atau Resolved.');
  }

  const incRes = await pool.query('SELECT id, id_event, status_insiden FROM incidents WHERE id = $1', [incidentId]);
  const incident = incRes.rows[0];
  if (!incident) throw new ValidationError(`Insiden dengan ID #${incidentId} tidak ditemukan.`, 404);

  // Tentukan identitas aktor otomatis: relawan yang login (id_penangani) atau Koordinator yang login
  const requestedHandlerId = parsePositiveInt(payload.id_penangani);
  let actorId: number;
  if (requestedHandlerId) {
    const actorRes = await pool.query('SELECT id FROM volunteers WHERE id = $1 AND id_event = $2 LIMIT 1', [
      requestedHandlerId,
      incident.id_event,
    ]);
    if (!actorRes.rows[0]) {
      throw new ValidationError('Identitas petugas penangani tidak ditemukan di server. Silakan Check-In ulang.', 404);
    }
    actorId = requestedHandlerId;
  } else {
    actorId = await getOrCreateCoordinatorVolunteer(incident.id_event, payload.coordinator_username);
  }

  let updateRes;
  if (targetStatus === 'Handled') {
    // Langkah 8: kunci atomik — hanya satu petugas yang berhasil saat klik bersamaan
    updateRes = await pool.query(
      `UPDATE incidents
       SET status_insiden = 'Handled', id_penangani = $1, handled_at = NOW()
       WHERE id = $2 AND id_penangani IS NULL AND status_insiden = 'New'
       RETURNING id`,
      [actorId, incidentId]
    );
  } else {
    // Langkah 12: Resolved (handled_at & penangani diisi otomatis bila langsung diselesaikan dari status New)
    updateRes = await pool.query(
      `UPDATE incidents
       SET status_insiden = 'Resolved',
           resolved_at = NOW(),
           handled_at = COALESCE(handled_at, NOW()),
           id_penangani = COALESCE(id_penangani, $2)
       WHERE id = $1 AND status_insiden <> 'Resolved'
       RETURNING id`,
      [incidentId, actorId]
    );
  }

  if (updateRes.rowCount === 0) {
    const existingIncident = await getEnrichedIncident(incidentId);
    const message =
      existingIncident?.status_insiden === 'Resolved'
        ? `Laporan insiden #${incidentId} sudah berstatus RESOLVED sebelumnya.`
        : `Penanganan ditolak: Laporan insiden #${incidentId} sudah dikunci dan sedang ditangani oleh ${
            existingIncident?.nama_penangani || 'petugas lain'
          }.`;
    return { locked: true, incident: existingIncident, message };
  }

  const enrichedIncident = await getEnrichedIncident(incidentId);
  const clientTs = toFiniteNumber(payload.client_timestamp);
  const broadcastPayload = {
    ...enrichedIncident,
    incident_id: incidentId,
    server_timestamp: Date.now(),
    client_timestamp: clientTs ?? Date.now(),
  };

  // Langkah 9–10 / 13–14: siarkan dua arah ke pelapor, medis, dan Dashboard
  io.emit('status_updated', broadcastPayload);

  return { locked: false, incident: broadcastPayload, message: undefined as string | undefined };
}

// Endpoint REST pendamping (fallback saat WebSocket sedang reconnect)
app.post('/api/incidents', async (req: Request, res: Response) => {
  try {
    const incident = await handleSendAlert(req.body);
    return res.status(201).json({ success: true, incident });
  } catch (error) {
    return sendError(res, error, 'Gagal mengirim laporan insiden.');
  }
});

app.patch('/api/incidents/:id/status', async (req: Request, res: Response) => {
  try {
    const result = await handleUpdateIncidentStatus({ ...asObject(req.body), incident_id: req.params.id });
    if (result.locked) {
      return res.status(409).json({ success: false, locked: true, message: result.message, incident: result.incident });
    }
    return res.json({ success: true, incident: result.incident });
  } catch (error) {
    return sendError(res, error, 'Gagal memperbarui status insiden.');
  }
});

// 404 JSON untuk rute API yang tidak dikenal
app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ success: false, message: 'Endpoint API tidak ditemukan.' });
});

// ============================================================================
// PENYAJIAN FRONTEND PRODUCTION (VITE BUILD ../client/dist & SPA FALLBACK)
// ============================================================================

function resolveClientDistPath(): string {
  const candidates = [
    path.resolve(__dirname, '../client/dist'),
    path.resolve(__dirname, '../../client/dist'),
    path.resolve(process.cwd(), 'client/dist'),
    path.resolve(process.cwd(), '../client/dist'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'index.html'))) {
      return candidate;
    }
  }
  return path.resolve(__dirname, '../../client/dist');
}

const staticDir = resolveClientDistPath();
console.log(`[Server] Menyajikan file statis frontend dari: ${staticDir}`);
app.use(
  express.static(staticDir, {
    index: false,
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
      }
    },
  })
);

// SPA Fallback: arahkan seluruh rute non-API & non-Socket.IO (seperti /, /relawan, dan /dashboard) ke index.html
app.get('*', (req: Request, res: Response, next: NextFunction) => {
  if (req.path.startsWith('/api') || req.path.startsWith('/socket.io')) {
    return next();
  }
  const currentStaticDir = resolveClientDistPath();
  const indexHtmlPath = path.join(currentStaticDir, 'index.html');
  if (fs.existsSync(indexHtmlPath)) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    return res.sendFile(indexHtmlPath);
  }
  return res
    .status(503)
    .send('Frontend build (client/dist/index.html) belum tersedia. Pastikan npm run build telah dijalankan.');
});

// Penanganan error terakhir agar tidak pernah menjatuhkan proses
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  sendError(res, err, 'Terjadi kesalahan tak terduga pada server.');
});

type AckFn = (response: Record<string, unknown>) => void;

function safeAck(callback: unknown, response: Record<string, unknown>) {
  if (typeof callback === 'function') {
    try {
      (callback as AckFn)(response);
    } catch (err) {
      console.error('[Socket.IO] Gagal mengirim ack:', err);
    }
  }
}

io.on('connection', (socket: Socket) => {
  console.log(`[Socket.IO] Klien terhubung: ${socket.id}${socket.recovered ? ' (sesi dipulihkan)' : ''}`);

  // Langkah 2–6
  socket.on('send_alert', async (payload: unknown, callback?: unknown) => {
    try {
      const incident = await handleSendAlert(payload);
      safeAck(callback, { success: true, incident, duplicate: incident.duplicate });
    } catch (error) {
      const message = errorMessageForSocket(error, 'Gagal memproses laporan SOS.');
      if (typeof callback === 'function') safeAck(callback, { success: false, message });
      else socket.emit('alert_error', { message });
    }
  });

  // Langkah 7–14
  socket.on('update_status', async (payload: unknown, callback?: unknown) => {
    const incidentId = asObject(payload).incident_id ?? asObject(payload).id;
    try {
      const result = await handleUpdateIncidentStatus(payload);
      if (result.locked) {
        if (typeof callback === 'function') {
          safeAck(callback, { success: false, locked: true, message: result.message, incident: result.incident });
        } else {
          socket.emit('status_update_rejected', { incident_id: incidentId, message: result.message, incident: result.incident });
        }
        return;
      }
      safeAck(callback, { success: true, locked: false, incident: result.incident });
    } catch (error) {
      const message = errorMessageForSocket(error, 'Gagal memperbarui status insiden.');
      if (typeof callback === 'function') safeAck(callback, { success: false, message });
      else socket.emit('status_update_rejected', { incident_id: incidentId, message });
    }
  });

  socket.on('error', (err) => {
    console.error(`[Socket.IO] Error pada klien ${socket.id}:`, err);
  });

  socket.on('disconnect', (reason) => {
    console.log(`[Socket.IO] Klien terputus: ${socket.id} (${reason})`);
  });
});

// ============================================================================
// STARTUP, RETRY KONEKSI DB, & SHUTDOWN AMAN
// ============================================================================

const PORT = Number(process.env.PORT) || 3001;
let staleCheckTimer: NodeJS.Timeout | null = null;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function initDatabaseWithRetry(maxAttempts = 10): Promise<boolean> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await initDatabase();
      return true;
    } catch (err) {
      console.error(
        `[DB] Inisialisasi database gagal (percobaan ${attempt}/${maxAttempts}): ${(err as Error).message}`
      );
      if (attempt < maxAttempts) {
        await sleep(4000);
      }
    }
  }
  console.error(
    '[DB] Gagal terhubung ke PostgreSQL setelah beberapa percobaan. Server HTTP tetap berjalan; periksa variabel environment DATABASE_URL Anda.'
  );
  return false;
}

export async function startServer() {
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[Server] Port ${PORT} sudah dipakai proses lain. Tutup proses tersebut lalu jalankan ulang.`);
    } else {
      console.error('[Server] Error HTTP server:', err);
    }
  });

  // Bind ke 0.0.0.0:PORT terlebih dahulu agar proxy Railway langsung mendapatkan respons (tidak timeout)
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[Server] Backend & Socket.IO berjalan di http://0.0.0.0:${PORT}`);
  });

  // Inisialisasi skema & seed database PostgreSQL (Neon.tech / lokal) tanpa mematikan proses HTTP jika DB lambat
  const dbReady = await initDatabaseWithRetry();
  if (dbReady && !staleCheckTimer) {
    staleCheckTimer = setInterval(() => {
      void checkStaleVolunteers();
    }, STALE_CHECK_INTERVAL_MS);
  }
}

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[Server] Menerima ${signal}, menutup server dengan aman...`);
  if (staleCheckTimer) clearInterval(staleCheckTimer);
  io.close();
  server.close();
  try {
    await pool.end();
  } catch {
    // abaikan
  }
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

// Jaring pengaman terakhir: catat error tanpa mematikan server saat acara berlangsung
process.on('unhandledRejection', (reason) => {
  console.error('[Process] Unhandled Promise Rejection (server tetap berjalan):', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[Process] Uncaught Exception (server tetap berjalan):', err);
});

if (require.main === module) {
  startServer().catch((err) => {
    console.error('[Server] Gagal menjalankan server:', err);
    process.exit(1);
  });
}

export { app, server };
