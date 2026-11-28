"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.query = exports.pool = exports.DATABASE_URL = void 0;
exports.isLocalDatabaseUrl = isLocalDatabaseUrl;
exports.initDatabase = initDatabase;
const pg_1 = require("pg");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const dotenv_1 = __importDefault(require("dotenv"));
dotenv_1.default.config();
const DEFAULT_DB_URL = 'postgresql://postgres:postgres123@localhost:5432/funrun_db';
exports.DATABASE_URL = process.env.DATABASE_URL || DEFAULT_DB_URL;
/** Deteksi apakah URL database mengarah ke localhost / 127.0.0.1 atau ke Cloud (seperti Neon.tech / Render / Railway). */
function isLocalDatabaseUrl(connectionString) {
    try {
        const parsed = new URL(connectionString);
        const host = (parsed.hostname || '').toLowerCase();
        return host === 'localhost' || host === '127.0.0.1' || host === '::1';
    }
    catch {
        return connectionString.includes('localhost') || connectionString.includes('127.0.0.1');
    }
}
const isLocalDb = isLocalDatabaseUrl(exports.DATABASE_URL);
if (!process.env.DATABASE_URL && process.env.NODE_ENV === 'production') {
    console.warn('[DB] PERINGATAN: Environment variable DATABASE_URL belum diatur di production! Pastikan DATABASE_URL (Neon.tech) sudah ditambahkan di variabel environment Railway.');
}
// Pool koneksi PostgreSQL yang otomatis mengaktifkan SSL saat menggunakan URL Cloud (Neon.tech / Railway / Render)
exports.pool = new pg_1.Pool({
    connectionString: exports.DATABASE_URL,
    ssl: isLocalDb ? false : { rejectUnauthorized: false },
    max: Number(process.env.PG_POOL_MAX) || 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
    statement_timeout: 15_000,
});
// Error pada koneksi idle (mis. scale-to-zero Neon.tech) tidak boleh mematikan proses Node.js
exports.pool.on('error', (err) => {
    console.error('[DB] Error koneksi idle pada pool PostgreSQL (server tetap berjalan):', err.message);
});
const query = (text, params) => exports.pool.query(text, params);
exports.query = query;
async function ensureDatabaseExists() {
    if (!isLocalDb)
        return;
    try {
        const url = new URL(exports.DATABASE_URL);
        const dbName = url.pathname.replace(/^\//, '') || 'funrun_db';
        const adminUrl = new URL(exports.DATABASE_URL);
        adminUrl.pathname = '/postgres';
        const adminClient = new pg_1.Client({
            connectionString: adminUrl.toString(),
            ssl: false,
        });
        await adminClient.connect();
        try {
            const res = await adminClient.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
            if (res.rowCount === 0) {
                await adminClient.query(`CREATE DATABASE "${dbName}"`);
                console.log(`[DB] Database lokal "${dbName}" berhasil dibuat.`);
            }
        }
        finally {
            await adminClient.end();
        }
    }
    catch (err) {
        console.warn('[DB] Lewati pemeriksaan pembuatan database awal:', err.message);
    }
}
function resolveSchemaSqlPath() {
    const candidates = [
        path_1.default.join(__dirname, 'schema.sql'),
        path_1.default.join(__dirname, '..', 'schema.sql'),
        path_1.default.resolve(process.cwd(), 'schema.sql'),
        path_1.default.resolve(process.cwd(), 'server', 'schema.sql'),
    ];
    for (const candidate of candidates) {
        if (fs_1.default.existsSync(candidate))
            return candidate;
    }
    return path_1.default.join(__dirname, 'schema.sql');
}
async function initDatabase() {
    await ensureDatabaseExists();
    const client = await exports.pool.connect();
    try {
        await client.query('BEGIN');
        // Baca dan jalankan schema.sql (aman untuk dijalankan dari src maupun dist/)
        const schemaPath = resolveSchemaSqlPath();
        const schemaSql = fs_1.default.readFileSync(schemaPath, 'utf-8');
        await client.query(schemaSql);
        console.log(`[DB] Skema 5 tabel (events, checkpoints, volunteers, location_logs, incidents) siap (${isLocalDb ? 'PostgreSQL Lokal' : 'PostgreSQL Cloud SSL'}).`);
        // Cek apakah tabel events masih kosong
        const eventCountRes = await client.query('SELECT COUNT(*)::int AS count FROM events');
        const eventCount = eventCountRes.rows[0].count;
        let eventId;
        if (eventCount === 0) {
            const insertEventRes = await client.query(`INSERT INTO events (nama_event, tanggal, pin_acara)
         VALUES ($1, $2, $3)
         RETURNING id`, ['UNAI Fun Run 2026', '2026-11-29', '202601']);
            eventId = insertEventRes.rows[0].id;
            console.log(`[DB] Seed awal Event "UNAI Fun Run 2026" (ID: ${eventId}, PIN: 202601) berhasil dibuat.`);
        }
        else {
            const existingEventRes = await client.query('SELECT id, pin_acara FROM events ORDER BY id ASC LIMIT 1');
            eventId = existingEventRes.rows[0].id;
            if (existingEventRes.rows[0].pin_acara !== '202601') {
                await client.query('UPDATE events SET pin_acara = $1 WHERE id = $2', ['202601', eventId]);
            }
        }
        // Cek apakah 3 Pos Utama sudah ada; hanya seed 3 Pos Utama (titik pos Marshal dibuat dinamis saat Marshal login/check-in)
        const mainPostCountRes = await client.query(`SELECT COUNT(*)::int AS count FROM checkpoints WHERE nama_pos LIKE 'Pos %'`);
        const mainPostCount = mainPostCountRes.rows[0].count;
        if (mainPostCount === 0) {
            const initialMainCheckpoints = [
                // 3 Pos Utama (Water Station dan Medis Pos): radius_checkin = 50, radius_monitoring = 100
                {
                    nama_pos: 'Pos 1 (KM 3,31)',
                    kilometer: 3.31,
                    latitude: -6.817893,
                    longitude: 107.587672,
                    radius_checkin: 50,
                    radius_monitoring: 100,
                },
                {
                    nama_pos: 'Pos 2 (KM 5,61)',
                    kilometer: 5.61,
                    latitude: -6.815126,
                    longitude: 107.575957,
                    radius_checkin: 50,
                    radius_monitoring: 100,
                },
                {
                    nama_pos: 'Pos 3 (KM 7,03)',
                    kilometer: 7.03,
                    latitude: -6.802151,
                    longitude: 107.579192,
                    radius_checkin: 50,
                    radius_monitoring: 100,
                },
            ];
            for (const cp of initialMainCheckpoints) {
                await client.query(`INSERT INTO checkpoints (id_event, nama_pos, kilometer, latitude, longitude, radius_checkin, radius_monitoring)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`, [
                    eventId,
                    cp.nama_pos,
                    cp.kilometer,
                    cp.latitude,
                    cp.longitude,
                    cp.radius_checkin,
                    cp.radius_monitoring,
                ]);
            }
            console.log('[DB] Seed awal 3 Pos Utama berhasil dimasukkan (Pos Marshal akan dibuat dinamis saat Marshal check-in).');
        }
        // Bersihkan titik Simpang Marshal statis hasil seed lama ("Simpang Marshal X (KM Y)") yang tidak lagi dipakai
        const legacyMarshalRes = await client.query(`SELECT id FROM checkpoints WHERE nama_pos LIKE 'Simpang Marshal % (KM %)'`);
        if (legacyMarshalRes.rowCount && legacyMarshalRes.rowCount > 0) {
            const legacyIds = legacyMarshalRes.rows.map((r) => r.id);
            const fallbackMainPostRes = await client.query(`SELECT id FROM checkpoints WHERE nama_pos LIKE 'Pos %' ORDER BY id ASC LIMIT 1`);
            if (fallbackMainPostRes.rows[0]) {
                const fallbackCpId = fallbackMainPostRes.rows[0].id;
                await client.query(`UPDATE incidents SET id_checkpoint_terdekat = $1 WHERE id_checkpoint_terdekat = ANY($2::int[])`, [fallbackCpId, legacyIds]);
            }
            await client.query(`UPDATE volunteers SET id_checkpoint = NULL WHERE id_checkpoint = ANY($1::int[])`, [legacyIds]);
            await client.query(`DELETE FROM checkpoints WHERE id = ANY($1::int[])`, [legacyIds]);
            console.log(`[DB] Menghapus ${legacyIds.length} titik Simpang Marshal statis lama (kini dinamis saat Marshal login).`);
        }
        // Jika ada relawan Marshal yang sudah pernah login dan memiliki koordinat GPS tetapi belum punya titik pos Marshal,
        // buatkan titik pos biru Marshal otomatis berdasarkan koordinat login terakhirnya
        const orphanMarshalsRes = await client.query(`SELECT id, id_event, nama_relawan, current_lat, current_lng
       FROM volunteers
       WHERE role = 'Marshal' AND id_checkpoint IS NULL AND current_lat IS NOT NULL AND current_lng IS NOT NULL`);
        if (orphanMarshalsRes.rowCount && orphanMarshalsRes.rowCount > 0) {
            for (const m of orphanMarshalsRes.rows) {
                const cpName = `Pos Marshal - ${m.nama_relawan}`;
                const insCp = await client.query(`INSERT INTO checkpoints (id_event, nama_pos, kilometer, latitude, longitude, radius_checkin, radius_monitoring)
           VALUES ($1, $2, 0, $3, $4, 100, 300)
           RETURNING id`, [m.id_event || eventId, cpName, Number(m.current_lat), Number(m.current_lng)]);
                await client.query(`UPDATE volunteers SET id_checkpoint = $1 WHERE id = $2`, [insCp.rows[0].id, m.id]);
            }
            console.log(`[DB] Memulihkan ${orphanMarshalsRes.rowCount} titik pos biru Marshal dari data login Marshal.`);
        }
        await client.query('COMMIT');
    }
    catch (error) {
        await client.query('ROLLBACK');
        console.error('[DB] Gagal menginisialisasi database:', error);
        throw error;
    }
    finally {
        client.release();
    }
}
if (require.main === module) {
    initDatabase()
        .then(() => {
        console.log('[DB] Inisialisasi database selesai.');
        process.exit(0);
    })
        .catch((err) => {
        console.error('[DB] Error inisialisasi:', err);
        process.exit(1);
    });
}
