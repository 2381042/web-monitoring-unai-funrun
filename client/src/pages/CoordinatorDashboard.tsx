import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  MapContainer,
  TileLayer,
  Marker,
  Popup,
  Circle,
  Polyline,
  useMap,
  useMapEvents,
} from 'react-leaflet';
import L from 'leaflet';
import {
  Users,
  CheckCircle2,
  AlertTriangle,
  HelpCircle,
  ShieldAlert,
  Volume2,
  VolumeX,
  MapPin,
  Clock,
  Lock,
  LogOut,
  Sliders,
  Navigation,
  X,
  ArrowRight,
  Activity,
  Check,
  Sun,
  Moon,
} from 'lucide-react';
import { Checkpoint, EventData, Incident, Volunteer } from '../types';
import {
  DEFAULT_CHECKPOINTS,
  buildOrderedRoutePolyline,
  buildMarshalBluePolyline,
} from '../utils/defaultCheckpoints';
import { socket, API_BASE_URL } from '../socket';
import { useTheme } from '../context/ThemeContext';

// Komponen pengatur kamera peta otomatis (fitBounds / center) mengikuti koordinat Checkpoints terbaru di database
function MapCameraBoundsController({
  checkpoints,
  isCalibrating,
}: {
  checkpoints: Checkpoint[];
  isCalibrating: boolean;
}) {
  const map = useMap();
  const hasInitialFitRef = useRef<boolean>(false);

  useEffect(() => {
    if (!checkpoints || checkpoints.length === 0) return;

    if (!hasInitialFitRef.current || !isCalibrating) {
      const bounds = L.latLngBounds(
        checkpoints.map((cp) => [Number(cp.latitude), Number(cp.longitude)] as [number, number])
      );
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [36, 36], maxZoom: 16 });
        hasInitialFitRef.current = true;
      }
    }
  }, [checkpoints, isCalibrating, map]);

  return null;
}

// Pembuat Ikon Dinamis Leaflet untuk Checkpoints, Volunteers (dengan tanda khusus Marshal), dan Incidents
function createCheckpointIcon(isMainPost: boolean, label: string) {
  if (isMainPost) {
    return new L.DivIcon({
      className: 'custom-cp-marker',
      html: `<div style="background:#059669;color:#fff;padding:2px 7px;border-radius:6px;border:2px solid #fff;font-size:10px;font-weight:800;white-space:nowrap;box-shadow:0 2px 6px rgba(0,0,0,0.5);transform:translate(-50%,-50%);">${label}</div>`,
      iconSize: [0, 0],
    });
  }
  // Tanda Titik Biru Pos Marshal
  return new L.DivIcon({
    className: 'custom-marshal-cp-marker',
    html: `<div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-85%);">
      <div style="background:#1d4ed8;color:#ffffff;padding:2px 7px;border-radius:9999px;border:2px solid #93c5fd;font-size:10px;font-weight:800;white-space:nowrap;box-shadow:0 2px 8px rgba(37,99,235,0.75);display:flex;align-items:center;gap:3px;">
        <span>🚩</span><span>${label}</span>
      </div>
      <div style="width:12px;height:12px;border-radius:9999px;background:#3b82f6;border:2px solid #ffffff;box-shadow:0 0 8px #2563eb;margin-top:2px;"></div>
    </div>`,
    iconSize: [0, 0],
  });
}

function createVolunteerIcon(status: string, name: string, role?: string) {
  let color = '#64748b'; // Unknown -> Abu-abu
  if (status === 'Active') color = '#10b981'; // Active -> Hijau
  else if (status === 'Active (Mobile)') color = '#3b82f6'; // Active (Mobile) -> Biru
  else if (status === 'Out of Area') color = '#f97316'; // Out of Area -> Oranye/Merah

  if (role === 'Marshal') {
    const badgeBorder = status === 'Out of Area' ? '#f97316' : status === 'Unknown' ? '#64748b' : '#2563eb';
    return new L.DivIcon({
      className: 'custom-marshal-vol-marker',
      html: `<div title="Marshal: ${name} (${status})" style="display:flex;align-items:center;gap:4px;transform:translate(-10px,-10px);">
        <div style="background:#2563eb;width:20px;height:20px;border-radius:9999px;border:3px solid ${
          status === 'Active' ? '#ffffff' : badgeBorder
        };box-shadow:0 0 10px #3b82f6;display:flex;align-items:center;justify-content:center;color:#fff;font-size:10px;font-weight:900;">M</div>
        <span style="background:rgba(15,23,42,0.92);color:#93c5fd;border:1px solid ${badgeBorder};padding:1px 6px;border-radius:6px;font-size:10px;font-weight:800;white-space:nowrap;box-shadow:0 2px 4px rgba(0,0,0,0.4);">🚩 Marshal: ${name}</span>
      </div>`,
      iconSize: [20, 20],
      iconAnchor: [10, 10],
    });
  }

  return new L.DivIcon({
    className: 'custom-vol-marker',
    html: `<div title="${name} (${status})" style="background:${color};width:18px;height:18px;border-radius:9999px;border:3px solid #ffffff;box-shadow:0 0 8px ${color};"></div>`,
    iconSize: [18, 18],
    iconAnchor: [9, 9],
  });
}

function createIncidentIcon(isEscalated: boolean) {
  const bg = isEscalated ? '#dc2626' : '#ef4444';
  const ring = isEscalated ? '0 0 16px 6px rgba(239,68,68,0.95)' : '0 0 10px rgba(239,68,68,0.8)';
  return new L.DivIcon({
    className: 'custom-incident-marker',
    html: `<div style="background:${bg};width:26px;height:26px;border-radius:9999px;border:3px solid #fff;box-shadow:${ring};display:flex;align-items:center;justify-content:center;color:#fff;font-weight:900;font-size:13px;">!</div>`,
    iconSize: [26, 26],
    iconAnchor: [13, 13],
  });
}

// Komponen klik peta untuk kalibrasi koordinat pos (Subbab 2.2.B)
function CalibrationMapClickHandler({
  enabled,
  onPickCoords,
}: {
  enabled: boolean;
  onPickCoords: (lat: number, lng: number) => void;
}) {
  useMapEvents({
    click(e) {
      if (enabled) {
        onPickCoords(
          Number(e.latlng.lat.toFixed(6)),
          Number(e.latlng.lng.toFixed(6))
        );
      }
    },
  });
  return null;
}

// Helper format durasi (detik -> "Xm Ys" atau "Ys")
function formatDurationSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return '-';
  }
  const totalSec = Math.round(seconds);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins === 0) {
    return `${secs} dtk`;
  }
  return `${mins} mnt ${secs} dtk`;
}

// Helper format ID Insiden sesuai Gambar 5 Wireframe (INC-001, INC-008, dst.)
function formatIncidentCode(id: number): string {
  return `INC-${String(id).padStart(3, '0')}`;
}

export default function CoordinatorDashboard() {
  const { isDark, toggleTheme } = useTheme();

  // State Autentikasi Koordinator (UC-01) — Terisi otomatis (Auto-Fill) agar cukup sekali klik
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    return sessionStorage.getItem('unai_coordinator_auth') === 'true';
  });
  const [coordinatorUsername, setCoordinatorUsername] = useState<string>(() => {
    return sessionStorage.getItem('unai_coordinator_username') || 'admin';
  });
  const [username, setUsername] = useState<string>('admin');
  const [password, setPassword] = useState<string>('unai2026');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState<boolean>(false);

  // Data Utama Sistem
  const [eventData, setEventData] = useState<EventData | null>(null);
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>(DEFAULT_CHECKPOINTS);
  const [volunteers, setVolunteers] = useState<Volunteer[]>([]);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [locationLogStats, setLocationLogStats] = useState<{
    total_logs: number;
    unknown_logs: number;
    proporsi_unknown_persen: number;
    avg_accuracy_meter: number | null;
  }>({
    total_logs: 0,
    unknown_logs: 0,
    proporsi_unknown_persen: 0,
    avg_accuracy_meter: null,
  });
  const [lastSocketLatencyMs, setLastSocketLatencyMs] = useState<number | null>(null);

  // Pilihan Insiden untuk Seksi Bawah: Detail Penanganan & Pelacak Waktu 3 Fase (UC-09)
  const [selectedIncidentId, setSelectedIncidentId] = useState<number | null>(null);

  // State Jam Real-Time Setiap Detik untuk Evaluasi Eskalasi Otomatis (> 120 Detik)
  const [nowMs, setNowMs] = useState<number>(Date.now());
  const [audioMuted, setAudioMuted] = useState<boolean>(false);
  const audioCtxRef = useRef<AudioContext | null>(null);

  // State Kalibrasi Koordinat Pos (Subbab 2.2.B)
  const [isCalibrating, setIsCalibrating] = useState<boolean>(false);
  const [calibCheckpointId, setCalibCheckpointId] = useState<number | ''>('');
  const [calibLat, setCalibLat] = useState<string>('');
  const [calibLng, setCalibLng] = useState<string>('');
  const [calibFeedback, setCalibFeedback] = useState<string | null>(null);
  const [isSavingCalibration, setIsSavingCalibration] = useState<boolean>(false);

  // Pesan umpan balik aksi penanganan insiden (UC-08) & kunci anti double-click
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [updatingIncidentId, setUpdatingIncidentId] = useState<number | null>(null);
  const updatingStatusLockRef = useRef<number | null>(null);

  // Cleanup AudioContext saat komponen unmount
  useEffect(() => {
    return () => {
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, []);

  // Fetch data awal dari /api/init
  const fetchInitData = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/init`);
      const data = await res.json();
      if (data.success) {
        setEventData(data.event);
        if (data.checkpoints && data.checkpoints.length > 0) {
          setCheckpoints(data.checkpoints);
        }
        setVolunteers(data.volunteers || []);
        setIncidents(data.incidents || []);
        if (data.evaluation_metrics) {
          setLocationLogStats(data.evaluation_metrics);
        }
        if (data.incidents && data.incidents.length > 0) {
          setSelectedIncidentId((prev) => prev ?? data.incidents[0].id);
        }
        if (data.checkpoints && data.checkpoints.length > 0) {
          setCalibCheckpointId((prev) => {
            if (prev !== '') return prev;
            const firstCp = data.checkpoints[0];
            setCalibLat(String(firstCp.latitude));
            setCalibLng(String(firstCp.longitude));
            return firstCp.id;
          });
        }
      }
    } catch (err) {
      console.error('[Dashboard] Gagal memuat /api/init:', err);
    }
  }, []);

  useEffect(() => {
    fetchInitData();
  }, [fetchInitData]);

  // Fungsi Web Audio API: Bunyi Alarm Darurat Berulang saat Eskalasi > 120 Detik (Subbab 2.1 & 2.2.C)
  const playEscalationAlarmBeep = useCallback(() => {
    if (audioMuted) return;
    try {
      const AudioContextClass =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextClass) return;

      if (!audioCtxRef.current) {
        audioCtxRef.current = new AudioContextClass();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.setValueAtTime(1174.66, now + 0.18);

      gain.gain.setValueAtTime(0.18, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.38);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now);
      osc.stop(now + 0.4);
    } catch {
      // Abaikan jika pengguna belum berinteraksi dengan dokumen
    }
  }, [audioMuted]);

  const playAlarmRef = useRef(playEscalationAlarmBeep);
  useEffect(() => {
    playAlarmRef.current = playEscalationAlarmBeep;
  }, [playEscalationAlarmBeep]);

  // Interval Setiap 1 Detik: Evaluasi NOW() - created_at pada seluruh insiden berstatus 'New'
  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // Hitung daftar insiden yang mengalami Eskalasi Otomatis (status === 'New' dan durasi > 120 detik)
  const escalatedIncidentIds = useMemo(() => {
    const ids = new Set<number>();
    for (const inc of incidents) {
      if (inc.status_insiden === 'New') {
        const createdMs = new Date(inc.created_at).getTime();
        const elapsedSeconds = (nowMs - createdMs) / 1000;
        if (elapsedSeconds > 120) {
          ids.add(inc.id);
        }
      }
    }
    return ids;
  }, [incidents, nowMs]);

  // Bunyikan alarm Web Audio API berulang setiap 2 detik selama ada insiden berstatus 'New' > 120 detik
  useEffect(() => {
    if (!isAuthenticated || escalatedIncidentIds.size === 0) return;

    playEscalationAlarmBeep();
    const alarmInterval = setInterval(() => {
      playEscalationAlarmBeep();
    }, 2000);

    return () => clearInterval(alarmInterval);
  }, [isAuthenticated, escalatedIncidentIds.size, playEscalationAlarmBeep]);

  // Urutkan daftar insiden pada Panel Tengah Kanan:
  // Insiden 'New' yang tereskalasi (> 120 detik) wajib ditempatkan di baris paling atas!
  const sortedNotifications = useMemo(() => {
    return [...incidents].sort((a, b) => {
      const aEscalated = escalatedIncidentIds.has(a.id) ? 1 : 0;
      const bEscalated = escalatedIncidentIds.has(b.id) ? 1 : 0;
      if (aEscalated !== bEscalated) {
        return bEscalated - aEscalated;
      }
      const aOrder = a.status_insiden === 'New' ? 2 : a.status_insiden === 'Handled' ? 1 : 0;
      const bOrder = b.status_insiden === 'New' ? 2 : b.status_insiden === 'Handled' ? 1 : 0;
      if (aOrder !== bOrder) {
        return bOrder - aOrder;
      }
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    });
  }, [incidents, escalatedIncidentIds]);

  // Listener Socket.IO Real-Time (Stabil satu kali tanpa duplikasi listener)
  useEffect(() => {
    const onConnect = () => {
      fetchInitData();
    };

    const onVolunteerUpdated = (updatedVol: Volunteer) => {
      if ((updatedVol.role as string) === 'Koordinator') return;
      setVolunteers((prev) => {
        const exists = prev.some((v) => v.id === updatedVol.id);
        if (exists) {
          return prev.map((v) => (v.id === updatedVol.id ? updatedVol : v));
        }
        return [updatedVol, ...prev];
      });
    };

    const onCheckpointUpdated = (updatedCp: Checkpoint) => {
      setCheckpoints((prev) => {
        const exists = prev.some((cp) => cp.id === updatedCp.id);
        if (exists) {
          return prev.map((cp) => (cp.id === updatedCp.id ? updatedCp : cp));
        }
        return [...prev, updatedCp];
      });
    };

    const onNewIncident = (newInc: Incident) => {
      if (newInc.created_at) {
        const latency = Math.max(12, Date.now() - new Date(newInc.created_at).getTime());
        if (Number.isFinite(latency) && latency < 60000) {
          setLastSocketLatencyMs(latency);
        }
      }
      setIncidents((prev) => {
        const exists = prev.some((i) => i.id === newInc.id);
        if (exists) {
          return prev.map((i) => (i.id === newInc.id ? newInc : i));
        }
        return [newInc, ...prev];
      });
      setSelectedIncidentId(newInc.id);
      playAlarmRef.current();
    };

    const onStatusUpdated = (updatedInc: Incident) => {
      setIncidents((prev) =>
        prev.map((inc) => (inc.id === updatedInc.id ? updatedInc : inc))
      );
    };

    const onStatusUpdateRejected = (payload: { message: string }) => {
      setActionFeedback(payload.message);
      window.alert(payload.message);
    };

    socket.on('connect', onConnect);
    socket.on('volunteer_updated', onVolunteerUpdated);
    socket.on('checkpoint_updated', onCheckpointUpdated);
    socket.on('new_incident', onNewIncident);
    socket.on('status_updated', onStatusUpdated);
    socket.on('status_update_rejected', onStatusUpdateRejected);

    return () => {
      socket.off('connect', onConnect);
      socket.off('volunteer_updated', onVolunteerUpdated);
      socket.off('checkpoint_updated', onCheckpointUpdated);
      socket.off('new_incident', onNewIncident);
      socket.off('status_updated', onStatusUpdated);
      socket.off('status_update_rejected', onStatusUpdateRejected);
    };
  }, [fetchInitData]);

  // Perhitungan 4 Kartu Ringkasan Real-Time (Baris Atas - UC-07)
  const summaryStats = useMemo(() => {
    const total = volunteers.length;
    const activeCount = volunteers.filter(
      (v) => v.status_lokasi === 'Active' || v.status_lokasi === 'Active (Mobile)'
    ).length;
    const outOfAreaCount = volunteers.filter(
      (v) => v.status_lokasi === 'Out of Area'
    ).length;
    const unknownCount = volunteers.filter(
      (v) => v.status_lokasi === 'Unknown'
    ).length;

    return { total, activeCount, outOfAreaCount, unknownCount };
  }, [volunteers]);

  // Insiden terpilih untuk Seksi Detail Penanganan Insiden & Pelacak Waktu 3 Fase (UC-09)
  const selectedIncident = useMemo(() => {
    if (selectedIncidentId) {
      const found = incidents.find((i) => i.id === selectedIncidentId);
      if (found) return found;
    }
    return incidents[0] || null;
  }, [incidents, selectedIncidentId]);

  // Perhitungan Metrik Evaluasi Empiris Subbab 2.5 (T_konfirmasi, T_tanggap, T_selesai, P_unknown)
  const empiricalEvaluation = useMemo(() => {
    // 1. Waktu Konfirmasi Kelengkapan Pos (T_konfirmasi = t_pos_lengkap - t_mulai_checkin)
    const filledCheckpointIds = new Set(
      volunteers
        .filter((v) => v.id_checkpoint !== null && v.status_lokasi === 'Active')
        .map((v) => v.id_checkpoint)
    );
    const checkinTimestamps = volunteers
      .filter((v) => v.check_in_time)
      .map((v) => new Date(v.check_in_time as string).getTime())
      .filter((ms) => Number.isFinite(ms));

    let tKonfirmasiSec: number | null = null;
    if (checkinTimestamps.length >= 2) {
      const minCheckin = Math.min(...checkinTimestamps);
      const maxCheckin = Math.max(...checkinTimestamps);
      tKonfirmasiSec = Math.max(0, (maxCheckin - minCheckin) / 1000);
    } else if (checkinTimestamps.length === 1) {
      tKonfirmasiSec = 0;
    }

    // 2. Rata-rata Waktu Tanggap Awal (\overline{T}_{tanggap}) & Waktu Penyelesaian (\overline{T}_{selesai})
    const handledDurationsSec: number[] = [];
    const resolvedDurationsSec: number[] = [];
    for (const inc of incidents) {
      const cMs = new Date(inc.created_at).getTime();
      if (inc.handled_at) {
        const hSec = (new Date(inc.handled_at).getTime() - cMs) / 1000;
        if (Number.isFinite(hSec) && hSec >= 0) handledDurationsSec.push(hSec);
      }
      if (inc.resolved_at) {
        const rSec = (new Date(inc.resolved_at).getTime() - cMs) / 1000;
        if (Number.isFinite(rSec) && rSec >= 0) resolvedDurationsSec.push(rSec);
      }
    }

    const avgTanggapSec =
      handledDurationsSec.length > 0
        ? handledDurationsSec.reduce((a, b) => a + b, 0) / handledDurationsSec.length
        : null;
    const avgSelesaiSec =
      resolvedDurationsSec.length > 0
        ? resolvedDurationsSec.reduce((a, b) => a + b, 0) / resolvedDurationsSec.length
        : null;

    // 3. Proporsi Waktu Status Unknown (P_unknown)
    const proporsiUnknownPersen =
      locationLogStats.total_logs > 0
        ? locationLogStats.proporsi_unknown_persen
        : volunteers.length > 0
        ? Number(((summaryStats.unknownCount / volunteers.length) * 100).toFixed(2))
        : 0;

    return {
      filledPostsCount: filledCheckpointIds.size,
      totalPostsCount: checkpoints.length || 8,
      tKonfirmasiSec,
      avgTanggapSec,
      avgSelesaiSec,
      handledCount: handledDurationsSec.length,
      resolvedCount: resolvedDurationsSec.length,
      proporsiUnknownPersen,
    };
  }, [volunteers, incidents, checkpoints.length, locationLogStats, summaryStats.unknownCount]);

  // Garis Rute (<Polyline />) Dinamis Mengikuti Seluruh Titik Checkpoints Aktif & Titik Biru Marshal yang Login
  const dynamicRoutePositions = useMemo<[number, number][]>(() => {
    return buildOrderedRoutePolyline(checkpoints, volunteers);
  }, [checkpoints, volunteers]);

  // Garis Penghubung Khusus Titik-Titik Biru Marshal
  const marshalBluePositions = useMemo<[number, number][]>(() => {
    return buildMarshalBluePolyline(checkpoints, volunteers);
  }, [checkpoints, volunteers]);

  // Posisi Tengah Peta (center) Dinamis Mengikuti Rata-Rata Koordinat Checkpoints Terbaru di Database
  const dynamicMapCenter = useMemo<[number, number]>(() => {
    if (!checkpoints || checkpoints.length === 0) {
      return [-6.814834, 107.582814];
    }
    const sumLat = checkpoints.reduce((acc, cp) => acc + Number(cp.latitude), 0);
    const sumLng = checkpoints.reduce((acc, cp) => acc + Number(cp.longitude), 0);
    return [sumLat / checkpoints.length, sumLng / checkpoints.length];
  }, [checkpoints]);

  // Handler Login Koordinator (UC-01)
  const handleCoordinatorLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setIsLoggingIn(true);

    try {
      const res = await fetch(`${API_BASE_URL}/api/coordinator/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: username.trim() || 'admin',
          password: password.trim() || 'unai2026',
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setLoginError(data.message || 'Autentikasi gagal.');
        return;
      }
      const loggedInUser = data.username || username.trim() || 'admin';
      sessionStorage.setItem('unai_coordinator_auth', 'true');
      sessionStorage.setItem('unai_coordinator_username', loggedInUser);
      setCoordinatorUsername(loggedInUser);
      setIsAuthenticated(true);
      fetchInitData();
    } catch (err) {
      setLoginError(`Gagal menghubungi server: ${(err as Error).message}`);
    } finally {
      setIsLoggingIn(false);
    }
  };

  // Handler Kalibrasi Koordinat Pos (PUT /api/checkpoints/:id - Subbab 2.2.B)
  const handleSaveCalibration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingCalibration || !calibCheckpointId) return;
    setCalibFeedback(null);

    const latNum = Number(calibLat);
    const lngNum = Number(calibLng);
    if (!Number.isFinite(latNum) || latNum < -90 || latNum > 90) {
      setCalibFeedback('Gagal: Nilai Latitude harus berada di antara -90 hingga 90.');
      return;
    }
    if (!Number.isFinite(lngNum) || lngNum < -180 || lngNum > 180) {
      setCalibFeedback('Gagal: Nilai Longitude harus berada di antara -180 hingga 180.');
      return;
    }

    setIsSavingCalibration(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/checkpoints/${calibCheckpointId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          latitude: latNum,
          longitude: lngNum,
        }),
      });
      const data = await res.json();
      if (data.success) {
        if (data.checkpoint) {
          setCheckpoints((prev) =>
            prev.map((cp) => (cp.id === data.checkpoint.id ? data.checkpoint : cp))
          );
        }
        setCalibFeedback(data.message);
      } else {
        setCalibFeedback(`Gagal: ${data.message}`);
      }
    } catch (err) {
      setCalibFeedback(`Error: ${(err as Error).message}`);
    } finally {
      setIsSavingCalibration(false);
    }
  };

  const handleUseCurrentGpsForCalibration = () => {
    if (!('geolocation' in navigator)) {
      window.alert('Peramban tidak mendukung Web Geolocation API.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCalibLat(pos.coords.latitude.toFixed(6));
        setCalibLng(pos.coords.longitude.toFixed(6));
        setCalibFeedback('Koordinat GPS perangkat saat ini berhasil diambil.');
      },
      (err) => {
        window.alert(`Gagal mengambil GPS: ${err.message}`);
      },
      { enableHighAccuracy: true }
    );
  };

  // Handler Pembaruan Status Insiden oleh Koordinator (UC-08: Handled / Resolved)
  // Otomatis menggunakan identitas login Koordinator yang sedang aktif
  const handleIncidentStatusUpdate = async (
    incident: Incident,
    targetStatus: 'Handled' | 'Resolved'
  ) => {
    if (updatingStatusLockRef.current !== null || updatingIncidentId !== null) return;
    setActionFeedback(null);

    updatingStatusLockRef.current = incident.id;
    setUpdatingIncidentId(incident.id);

    const payload = {
      incident_id: incident.id,
      id_penangani: targetStatus === 'Handled' ? null : incident.id_penangani,
      coordinator_username: coordinatorUsername || 'admin',
      status: targetStatus,
      client_timestamp: Date.now(),
    };

    const updateViaHttpFallback = async () => {
      const res = await fetch(`${API_BASE_URL}/api/incidents/${incident.id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok && data.message) {
        setActionFeedback(data.message);
        window.alert(data.message);
      } else if (data.success) {
        setActionFeedback(
          `Laporan #${incident.id} berhasil diperbarui menjadi ${targetStatus.toUpperCase()}.`
        );
      }
    };

    if (socket.connected) {
      socket.timeout(8000).emit(
        'update_status',
        payload,
        async (
          err: Error | null,
          ack?: {
            success: boolean;
            locked?: boolean;
            incident?: Incident;
            message?: string;
          }
        ) => {
          try {
            if (err) {
              await updateViaHttpFallback();
              return;
            }
            if (ack && !ack.success && ack.message) {
              setActionFeedback(ack.message);
              window.alert(ack.message);
            } else if (ack && ack.success) {
              setActionFeedback(
                `Laporan #${incident.id} berhasil diperbarui menjadi ${targetStatus.toUpperCase()}.`
              );
            }
          } catch (fallbackErr) {
            window.alert(`Gagal memperbarui status: ${(fallbackErr as Error).message}`);
          } finally {
            updatingStatusLockRef.current = null;
            setUpdatingIncidentId(null);
          }
        }
      );
    } else {
      try {
        await updateViaHttpFallback();
      } catch (err) {
        window.alert(`Gagal memperbarui status: ${(err as Error).message}`);
      } finally {
        updatingStatusLockRef.current = null;
        setUpdatingIncidentId(null);
      }
    }
  };

  // Kelas Tema Dark Mode vs Light Mode
  const pageBgClass = isDark ? 'bg-slate-950 text-slate-100' : 'bg-slate-100 text-slate-900';
  const headerBgClass = isDark
    ? 'bg-slate-900/90 border-slate-800'
    : 'bg-white/95 border-slate-200 shadow-sm';
  const cardBgClass = isDark
    ? 'bg-slate-900 border-slate-800'
    : 'bg-white border-slate-200 shadow-sm';
  const subCardBgClass = isDark
    ? 'bg-slate-950 border-slate-800'
    : 'bg-slate-50 border-slate-200';
  const inputBgClass = isDark
    ? 'bg-slate-950 border-slate-700 text-white focus:border-indigo-500'
    : 'bg-white border-slate-300 text-slate-900 focus:border-indigo-600';
  const headingTextClass = isDark ? 'text-white' : 'text-slate-900';
  const labelTextClass = isDark ? 'text-slate-300' : 'text-slate-700';
  const mutedTextClass = isDark ? 'text-slate-400' : 'text-slate-600';
  const dividerClass = isDark ? 'border-slate-800' : 'border-slate-200';

  // ============================================================================
  // TAMPILAN LOGIN KOORDINATOR (UC-01) JIKA BELUM AUTENTIKASI
  // ============================================================================
  if (!isAuthenticated) {
    return (
      <div className={`min-h-screen overflow-x-hidden flex flex-col justify-between p-4 sm:p-6 transition-colors duration-200 ${pageBgClass}`}>
        <header className="max-w-6xl w-full mx-auto flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`w-9 h-9 shrink-0 rounded-lg border flex items-center justify-center font-bold ${
                isDark
                  ? 'bg-indigo-600/20 border-indigo-500/40 text-indigo-400'
                  : 'bg-indigo-100 border-indigo-300 text-indigo-700'
              }`}
            >
              FR
            </div>
            <span className={`font-bold text-xs sm:text-sm truncate ${headingTextClass}`}>
              UNAI Fun Run 2026 — Manajemen Operasional Relawan
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Switcher Cepat Peran Ganda di HP */}
            <div
              className={`inline-flex rounded-lg p-0.5 border text-xs font-bold ${
                isDark ? 'bg-slate-900 border-slate-700' : 'bg-slate-200 border-slate-300'
              }`}
            >
              <Link
                to="/relawan"
                className={`px-2.5 py-1 rounded-md transition ${
                  isDark ? 'text-emerald-300 hover:bg-slate-800' : 'text-emerald-800 hover:bg-white'
                }`}
              >
                Portal Relawan
              </Link>
              <Link
                to="/dashboard"
                className="px-2.5 py-1 rounded-md bg-indigo-600 text-white shadow-sm"
              >
                Dashboard Koordinator
              </Link>
            </div>

            <button
              type="button"
              onClick={toggleTheme}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border flex items-center gap-1 transition ${
                isDark
                  ? 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-amber-300'
                  : 'bg-white hover:bg-slate-100 border-slate-300 text-slate-800 shadow-sm'
              }`}
            >
              {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span>{isDark ? 'Light' : 'Dark'}</span>
            </button>
          </div>
        </header>

        <div className={`max-w-md w-full mx-auto border rounded-2xl p-6 shadow-xl ${cardBgClass}`}>
          <div className="mb-5">
            <div className="flex items-center justify-between">
              <span
                className={`text-[11px] font-bold uppercase tracking-wider ${
                  isDark ? 'text-indigo-400' : 'text-indigo-600'
                }`}
              >
                UC-01 &bull; Autentikasi Akses Sistem
              </span>
              <span
                className={`text-[10px] font-semibold px-2 py-0.5 rounded ${
                  isDark
                    ? 'bg-indigo-950 text-indigo-300 border border-indigo-700/50'
                    : 'bg-indigo-100 text-indigo-800 border border-indigo-300'
                }`}
              >
                Auto-Fill Aktif
              </span>
            </div>
            <h1 className={`text-xl font-extrabold mt-1 ${headingTextClass}`}>
              Login Koordinator (Race Director &amp; Admin)
            </h1>
            <p className={`text-xs mt-1 ${mutedTextClass}`}>
              Kredensial Koordinator telah terisi otomatis untuk akses cepat 1-klik.
            </p>
          </div>

          <form onSubmit={handleCoordinatorLogin} className="space-y-4">
            <div>
              <label className={`block text-xs font-semibold mb-1.5 ${labelTextClass}`}>
                Username Koordinator
              </label>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="admin"
                className={`w-full rounded-lg border px-3.5 py-2.5 text-sm focus:outline-none ${inputBgClass}`}
                required
              />
            </div>

            <div>
              <label className={`block text-xs font-semibold mb-1.5 ${labelTextClass}`}>
                Password / PIN Akses
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="unai2026"
                className={`w-full rounded-lg border px-3.5 py-2.5 text-sm focus:outline-none ${inputBgClass}`}
                required
              />
            </div>

            {loginError && (
              <div
                className={`rounded-lg border p-3 text-xs ${
                  isDark
                    ? 'bg-red-950/70 border-red-500/60 text-red-200'
                    : 'bg-red-50 border-red-500 text-red-800'
                }`}
              >
                {loginError}
              </div>
            )}

            <button
              type="submit"
              disabled={isLoggingIn}
              className="w-full rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold py-3 text-sm shadow-lg shadow-indigo-950/20 transition"
            >
              {isLoggingIn ? 'Memverifikasi Kredensial...' : 'Masuk ke Dashboard Monitoring'}
            </button>

            <div className={`rounded-lg border p-3 text-[11px] font-mono ${subCardBgClass} ${mutedTextClass}`}>
              Kredensial Otomatis: username ={' '}
              <strong className={headingTextClass}>admin</strong> | password ={' '}
              <strong className={headingTextClass}>unai2026</strong> (atau PIN <strong className={headingTextClass}>202601</strong>)
            </div>
          </form>
        </div>

        <footer className={`text-center text-xs ${mutedTextClass}`}>
          Studi Kasus: UNAI Fun Run 2026 &bull; Dashboard Monitoring &amp; Real-Time Incident Alert
        </footer>
      </div>
    );
  }

  // ============================================================================
  // TAMPILAN UTAMA DASHBOARD MONITORING KOORDINATOR (WIREFRAME GAMBAR 5)
  // ============================================================================
  return (
    <div className={`min-h-screen overflow-x-hidden transition-colors duration-200 ${pageBgClass}`}>
      {/* Header Navigasi Atas & Switcher Cepat Peran Ganda (Pacer/Relawan <-> Koordinator) */}
      <header className={`border-b px-3 sm:px-6 py-2.5 sticky top-0 z-30 backdrop-blur ${headerBgClass}`}>
        <div className="max-w-[1440px] mx-auto flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                className={`w-9 h-9 sm:w-10 sm:h-10 shrink-0 rounded-xl border flex items-center justify-center font-extrabold text-sm ${
                  isDark
                    ? 'bg-indigo-600/20 border-indigo-500/40 text-indigo-400'
                    : 'bg-indigo-100 border-indigo-300 text-indigo-700'
                }`}
              >
                RD
              </div>
              <div className="min-w-0">
                <h1 className={`text-sm sm:text-lg font-extrabold truncate ${headingTextClass}`}>
                  Dashboard Monitoring — {eventData?.nama_event || 'UNAI Fun Run 2026'}
                </h1>
                <p className={`text-[11px] sm:text-xs truncate ${mutedTextClass}`}>
                  Race Director &amp; Admin &bull; Rute 7,2 km &amp; Eskalasi Insiden Real-Time
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between lg:justify-end gap-1.5 sm:gap-2">
            {/* Tombol Navigasi Cepat Peran Ganda (Portal Relawan <-> Dashboard Koordinator) */}
            <div
              className={`inline-flex rounded-lg p-0.5 border text-xs font-bold ${
                isDark ? 'bg-slate-950 border-slate-700' : 'bg-slate-100 border-slate-300'
              }`}
            >
              <Link
                to="/relawan"
                className={`px-2.5 py-1 rounded-md transition ${
                  isDark
                    ? 'text-emerald-300 hover:bg-slate-800'
                    : 'text-emerald-700 hover:bg-white'
                }`}
              >
                Portal Relawan
              </Link>
              <Link
                to="/dashboard"
                className="px-2.5 py-1 rounded-md bg-indigo-600 text-white shadow-sm"
              >
                Dashboard Koordinator
              </Link>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {escalatedIncidentIds.size > 0 && (
                <span className="px-2.5 py-1.5 rounded-lg bg-red-600 text-white text-[11px] font-extrabold animate-pulse flex items-center gap-1">
                  <ShieldAlert className="w-3.5 h-3.5" />
                  <span>{escalatedIncidentIds.size} ESKALASI!</span>
                </span>
              )}

              {/* Tombol Toggle Dark / Light Mode */}
              <button
                type="button"
                onClick={toggleTheme}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border flex items-center gap-1 transition ${
                  isDark
                    ? 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-amber-300'
                    : 'bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-800'
                }`}
                title="Ubah Tema Tampilan (Dark Mode / Light Mode)"
              >
                {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                <span className="hidden sm:inline">{isDark ? 'Light' : 'Dark'}</span>
              </button>

              <button
                type="button"
                onClick={() => setAudioMuted((prev) => !prev)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border flex items-center gap-1 transition ${
                  audioMuted
                    ? isDark
                      ? 'bg-slate-800 border-slate-700 text-slate-400'
                      : 'bg-slate-200 border-slate-300 text-slate-600'
                    : isDark
                    ? 'bg-indigo-950/80 border-indigo-500/50 text-indigo-300'
                    : 'bg-indigo-50 border-indigo-300 text-indigo-800'
                }`}
                title="Web Audio API Alarm Eskalasi (> 120 detik)"
              >
                {audioMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                <span>{audioMuted ? 'Mute' : 'Alarm'}</span>
              </button>

              <button
                type="button"
                onClick={() => setIsCalibrating((prev) => !prev)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border flex items-center gap-1 transition ${
                  isCalibrating
                    ? 'bg-amber-500 text-slate-950 border-amber-400 font-bold'
                    : isDark
                    ? 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
                    : 'bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-800'
                }`}
              >
                <Sliders className="w-3.5 h-3.5" />
                <span>Kalibrasi Pos</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  sessionStorage.removeItem('unai_coordinator_auth');
                  setIsAuthenticated(false);
                  setUsername('admin');
                  setPassword('unai2026');
                }}
                className={`px-2.5 py-1.5 rounded-lg border text-xs flex items-center gap-1 transition ${
                  isDark
                    ? 'bg-slate-800 hover:bg-red-950/60 border-slate-700 text-slate-300'
                    : 'bg-slate-100 hover:bg-red-50 border-slate-300 text-slate-700'
                }`}
              >
                <LogOut className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Keluar</span>
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="max-w-[1440px] mx-auto p-3 sm:p-4 md:p-6 space-y-5 sm:space-y-6">
        {/* ===================================================================
            1. BARIS ATAS: 4 KARTU RINGKASAN REAL-TIME (UC-07)
        =================================================================== */}
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {/* Kartu 1: Total Relawan */}
          <div className={`rounded-xl border p-4 flex items-center justify-between ${cardBgClass}`}>
            <div>
              <span className={`text-xs font-semibold block ${mutedTextClass}`}>
                Total Relawan
              </span>
              <strong className={`text-3xl font-extrabold mt-1 block ${headingTextClass}`}>
                {summaryStats.total}
              </strong>
              <span className={`text-[11px] mt-1 block ${mutedTextClass}`}>
                Terdaftar pada sesi acara aktif
              </span>
            </div>
            <div
              className={`w-12 h-12 rounded-xl border flex items-center justify-center ${
                isDark
                  ? 'bg-indigo-500/10 border-indigo-500/30 text-indigo-400'
                  : 'bg-indigo-50 border-indigo-200 text-indigo-600'
              }`}
            >
              <Users className="w-6 h-6" />
            </div>
          </div>

          {/* Kartu 2: Status Active (<= 100m Pos / <= 50m Marshal + Active Mobile) */}
          <div
            className={`rounded-xl border p-4 flex items-center justify-between ${
              isDark
                ? 'bg-slate-900 border-emerald-500/40'
                : 'bg-white border-emerald-400 shadow-sm'
            }`}
          >
            <div>
              <span
                className={`text-xs font-semibold block ${
                  isDark ? 'text-emerald-400' : 'text-emerald-700'
                }`}
              >
                Status Active (&le; 100m Pos / &le; 50m Marshal)
              </span>
              <strong
                className={`text-3xl font-extrabold mt-1 block ${
                  isDark ? 'text-emerald-300' : 'text-emerald-600'
                }`}
              >
                {summaryStats.activeCount}
              </strong>
              <span className={`text-[11px] mt-1 block ${mutedTextClass}`}>
                Termasuk Relawan Bergerak (Active Mobile)
              </span>
            </div>
            <div
              className={`w-12 h-12 rounded-xl border flex items-center justify-center ${
                isDark
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-600'
              }`}
            >
              <CheckCircle2 className="w-6 h-6" />
            </div>
          </div>

          {/* Kartu 3: Out of Area (> 100m Pos / > 50m Marshal) */}
          <div
            className={`rounded-xl border p-4 flex items-center justify-between ${
              isDark
                ? 'bg-slate-900 border-orange-500/40'
                : 'bg-white border-orange-400 shadow-sm'
            }`}
          >
            <div>
              <span
                className={`text-xs font-semibold block ${
                  isDark ? 'text-orange-400' : 'text-orange-700'
                }`}
              >
                Out of Area (&gt; 100m Pos / &gt; 50m Marshal)
              </span>
              <strong
                className={`text-3xl font-extrabold mt-1 block ${
                  isDark ? 'text-orange-300' : 'text-orange-600'
                }`}
              >
                {summaryStats.outOfAreaCount}
              </strong>
              <span className={`text-[11px] mt-1 block ${mutedTextClass}`}>
                Melampaui radius pemantauan pos
              </span>
            </div>
            <div
              className={`w-12 h-12 rounded-xl border flex items-center justify-center ${
                isDark
                  ? 'bg-orange-500/10 border-orange-500/30 text-orange-400'
                  : 'bg-orange-50 border-orange-200 text-orange-600'
              }`}
            >
              <AlertTriangle className="w-6 h-6" />
            </div>
          </div>

          {/* Kartu 4: Unknown (> 180s) */}
          <div className={`rounded-xl border p-4 flex items-center justify-between ${cardBgClass}`}>
            <div>
              <span className={`text-xs font-semibold block ${labelTextClass}`}>
                Unknown (&gt; 180s)
              </span>
              <strong className={`text-3xl font-extrabold mt-1 block ${headingTextClass}`}>
                {summaryStats.unknownCount}
              </strong>
              <span className={`text-[11px] mt-1 block ${mutedTextClass}`}>
                Tidak mengirim lokasi &gt; 3 menit
              </span>
            </div>
            <div
              className={`w-12 h-12 rounded-xl border flex items-center justify-center ${
                isDark
                  ? 'bg-slate-800 border-slate-700 text-slate-400'
                  : 'bg-slate-100 border-slate-300 text-slate-600'
              }`}
            >
              <HelpCircle className="w-6 h-6" />
            </div>
          </div>
        </section>

        {/* ===================================================================
            MODAL / PANEL KALIBRASI KOORDINAT POS (SUBBAB 2.2.B)
        =================================================================== */}
        {isCalibrating && (
          <section
            className={`rounded-xl border-2 border-amber-500/70 p-4 shadow-xl ${
              isDark ? 'bg-slate-900' : 'bg-amber-50/60'
            }`}
          >
            <div className="flex items-center justify-between mb-3">
              <div>
                <span
                  className={`text-[11px] font-bold uppercase tracking-wider ${
                    isDark ? 'text-amber-400' : 'text-amber-700'
                  }`}
                >
                  Subbab 2.2.B &bull; Kalibrasi Lapangan Sebelum Acara
                </span>
                <h2 className={`text-sm font-bold ${headingTextClass}`}>
                  Kalibrasi Koordinat Titik Pos (`Checkpoints`) — Klik pada Peta atau Ambil GPS Saat Ini
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setIsCalibrating(false)}
                className={`p-1 rounded-lg ${
                  isDark
                    ? 'bg-slate-800 hover:bg-slate-700 text-slate-300'
                    : 'bg-white hover:bg-slate-100 text-slate-700 border border-slate-300'
                }`}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={handleSaveCalibration}
              className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
            >
              <div className="md:col-span-4">
                <label className={`block text-xs font-semibold mb-1 ${labelTextClass}`}>
                  Pilih Titik Pos Tugas
                </label>
                <select
                  value={calibCheckpointId}
                  onChange={(e) => {
                    const id = Number(e.target.value);
                    setCalibCheckpointId(id);
                    const found = checkpoints.find((cp) => cp.id === id);
                    if (found) {
                      setCalibLat(String(found.latitude));
                      setCalibLng(String(found.longitude));
                    }
                  }}
                  className={`w-full rounded-lg border px-3 py-2 text-xs ${inputBgClass}`}
                >
                  {checkpoints.map((cp) => (
                    <option key={cp.id} value={cp.id}>
                      {cp.nama_pos} (Check-In {cp.radius_checkin}m / Pantau {cp.radius_monitoring}m)
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-2">
                <label className={`block text-xs font-semibold mb-1 ${labelTextClass}`}>
                  Latitude
                </label>
                <input
                  type="number"
                  step="any"
                  value={calibLat}
                  onChange={(e) => setCalibLat(e.target.value)}
                  className={`w-full rounded-lg border px-3 py-2 text-xs font-mono ${inputBgClass}`}
                  required
                />
              </div>

              <div className="md:col-span-2">
                <label className={`block text-xs font-semibold mb-1 ${labelTextClass}`}>
                  Longitude
                </label>
                <input
                  type="number"
                  step="any"
                  value={calibLng}
                  onChange={(e) => setCalibLng(e.target.value)}
                  className={`w-full rounded-lg border px-3 py-2 text-xs font-mono ${inputBgClass}`}
                  required
                />
              </div>

              <div className="md:col-span-4 flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleUseCurrentGpsForCalibration}
                  className={`px-3 py-2 rounded-lg border text-xs font-semibold flex items-center gap-1.5 ${
                    isDark
                      ? 'bg-slate-800 hover:bg-slate-700 border-slate-600 text-slate-200'
                      : 'bg-white hover:bg-slate-100 border-slate-300 text-slate-800'
                  }`}
                >
                  <Navigation
                    className={`w-3.5 h-3.5 ${
                      isDark ? 'text-emerald-400' : 'text-emerald-600'
                    }`}
                  />
                  <span>Ambil GPS Saat Ini</span>
                </button>

                <button
                  type="submit"
                  disabled={isSavingCalibration}
                  className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 text-xs font-extrabold flex items-center gap-1.5"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{isSavingCalibration ? 'Menyimpan...' : 'Simpan Koordinat'}</span>
                </button>
              </div>
            </form>

            {calibFeedback && (
              <p
                className={`mt-2 text-xs font-medium ${
                  isDark ? 'text-emerald-300' : 'text-emerald-700'
                }`}
              >
                {calibFeedback}
              </p>
            )}
          </section>
        )}

        {/* ===================================================================
            2 & 3. BARIS TENGAH: PETA PEMANTAUAN LINTASAN 7,2 KM (KIRI) &
                   NOTIFIKASI INSIDEN REAL-TIME (KANAN)
        =================================================================== */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* PANEL TENGAH KIRI: PETA PEMANTAUAN LINTASAN 7,2 KM (UC-07) */}
          <div className={`lg:col-span-7 rounded-xl border p-4 flex flex-col ${cardBgClass}`}>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div>
                <span
                  className={`text-[11px] font-bold uppercase tracking-wider ${
                    isDark ? 'text-emerald-400' : 'text-emerald-700'
                  }`}
                >
                  UC-07 &bull; OpenStreetMap &amp; Geofencing
                </span>
                <h2 className={`text-base font-bold ${headingTextClass}`}>
                  Peta Pemantauan Lintasan 7,2 km — UNAI Fun Run
                </h2>
              </div>

              {/* Legenda Status Visual Peta */}
              <div className={`flex flex-wrap items-center gap-3 text-[11px] ${labelTextClass}`}>
                <span className="flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block" /> Active
                </span>
                <span className="flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-full bg-blue-500 inline-block" /> Mobile
                </span>
                <span className="flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-full bg-orange-500 inline-block" /> Out of Area
                </span>
                <span className="flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-full bg-slate-400 inline-block" /> Unknown
                </span>
                <span className="flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-full bg-red-500 inline-block" /> SOS Insiden
                </span>
              </div>
            </div>

            <div className={`h-[340px] sm:h-[420px] lg:h-[460px] w-full rounded-xl overflow-hidden border relative z-0 ${dividerClass}`}>
              <MapContainer
                center={dynamicMapCenter}
                zoom={15}
                style={{ height: '100%', width: '100%' }}
              >
                <TileLayer
                  attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
                  url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                />

                <MapCameraBoundsController
                  checkpoints={checkpoints}
                  isCalibrating={isCalibrating}
                />

                <CalibrationMapClickHandler
                  enabled={isCalibrating}
                  onPickCoords={(lat, lng) => {
                    setCalibLat(String(lat));
                    setCalibLng(String(lng));
                    setCalibFeedback(
                      `Titik peta dipilih: (${lat}, ${lng}). Klik "Simpan Koordinat" untuk memperbarui pos.`
                    );
                  }}
                />

                {/* Garis Rute 7,2 km UNAI Fun Run Dinamis Mengikuti Titik Pos Utama & Titik Biru Marshal */}
                {dynamicRoutePositions.length > 1 && (
                  <Polyline
                    positions={dynamicRoutePositions}
                    pathOptions={{
                      color: '#6366f1',
                      weight: 4,
                      opacity: 0.85,
                      dashArray: '8, 6',
                    }}
                  />
                )}

                {/* Garis Biru Penghubung Titik-Titik Biru Marshal yang Sudah Login */}
                {marshalBluePositions.length > 1 && (
                  <Polyline
                    positions={marshalBluePositions}
                    pathOptions={{
                      color: '#3b82f6',
                      weight: 3,
                      opacity: 0.9,
                      dashArray: '4, 6',
                    }}
                  />
                )}

                {/* Render Titik Checkpoints (3 Pos Utama & Pos Marshal Dinamis) + 2 Lingkaran Konsentris */}
                {checkpoints.map((cp) => {
                  const lowerName = cp.nama_pos.toLowerCase();
                  const isMainPost =
                    lowerName.startsWith('pos 1') ||
                    lowerName.startsWith('pos 2') ||
                    lowerName.startsWith('pos 3');
                  const shortLabel = cp.nama_pos.split(' (')[0];
                  return (
                    <React.Fragment key={cp.id}>
                      {/* Lingkaran Luar: radius_monitoring (100m Pos Utama / 50m Marshal) */}
                      <Circle
                        center={[Number(cp.latitude), Number(cp.longitude)]}
                        radius={Number(cp.radius_monitoring)}
                        pathOptions={{
                          color: isMainPost ? '#10b981' : '#3b82f6',
                          fillColor: isMainPost ? '#10b981' : '#3b82f6',
                          fillOpacity: 0.08,
                          weight: 1.5,
                          dashArray: '4, 4',
                        }}
                      />
                      {/* Lingkaran Dalam: radius_checkin (50m Pos Utama / 30m Marshal) */}
                      <Circle
                        center={[Number(cp.latitude), Number(cp.longitude)]}
                        radius={Number(cp.radius_checkin)}
                        pathOptions={{
                          color: isMainPost ? '#059669' : '#2563eb',
                          fillColor: isMainPost ? '#059669' : '#2563eb',
                          fillOpacity: 0.18,
                          weight: 2,
                        }}
                      />
                      <Marker
                        position={[Number(cp.latitude), Number(cp.longitude)]}
                        icon={createCheckpointIcon(isMainPost, shortLabel)}
                      >
                        <Popup>
                          <div className="text-xs space-y-1">
                            <strong className="block text-sm">{cp.nama_pos}</strong>
                            <div>Kilometer: KM {cp.kilometer}</div>
                            <div>
                              Radius Check-In: <strong>&le; {cp.radius_checkin} m</strong>
                            </div>
                            <div>
                              Radius Monitoring: <strong>&le; {cp.radius_monitoring} m</strong>
                            </div>
                            <div className="font-mono text-[10px] text-slate-500">
                              {Number(cp.latitude).toFixed(6)}, {Number(cp.longitude).toFixed(6)}
                            </div>
                          </div>
                        </Popup>
                      </Marker>
                    </React.Fragment>
                  );
                })}

                {/* Render Posisi Seluruh Relawan Secara Real-Time (Dengan Tanda Khusus untuk Marshal) */}
                {volunteers
                  .filter((v) => v.current_lat !== null && v.current_lng !== null)
                  .map((v) => (
                    <Marker
                      key={v.id}
                      position={[Number(v.current_lat), Number(v.current_lng)]}
                      icon={createVolunteerIcon(v.status_lokasi, v.nama_relawan, v.role)}
                    >
                      <Popup>
                        <div className="text-xs space-y-1">
                          <strong className="block text-sm">{v.nama_relawan}</strong>
                          <div>Peran: {v.role}</div>
                          <div>Pos Tugas: {v.nama_pos || 'Mobile (Bergerak)'}</div>
                          <div>
                            Status Lokasi: <strong>{v.status_lokasi}</strong>
                          </div>
                          {v.last_seen_at && (
                            <div>
                              Terakhir Terlihat:{' '}
                              {new Date(v.last_seen_at).toLocaleTimeString('id-ID')}
                            </div>
                          )}
                        </div>
                      </Popup>
                    </Marker>
                  ))}

                {/* Render Pin Peringatan Merah untuk Titik Insiden Aktif */}
                {incidents
                  .filter((inc) => inc.status_insiden !== 'Resolved')
                  .map((inc) => (
                    <Marker
                      key={inc.id}
                      position={[Number(inc.incident_lat), Number(inc.incident_lng)]}
                      icon={createIncidentIcon(escalatedIncidentIds.has(inc.id))}
                      eventHandlers={{
                        click: () => setSelectedIncidentId(inc.id),
                      }}
                    >
                      <Popup>
                        <div className="text-xs space-y-1">
                          <strong className="text-red-600 block">
                            INSIDEN #{inc.id}: {inc.kategori_insiden}
                          </strong>
                          <div>
                            Jarak Pos Terdekat: &plusmn;
                            {Number(inc.jarak_pos_meter).toFixed(0)} m dari{' '}
                            {inc.nama_pos_terdekat}
                          </div>
                          <div>Pelapor: {inc.nama_pelapor}</div>
                          <div>Status: {inc.status_insiden}</div>
                        </div>
                      </Popup>
                    </Marker>
                  ))}
              </MapContainer>
            </div>

            {/* Daftar Ringkas Relawan di Bawah Peta */}
            <div className={`mt-3 pt-3 border-t flex flex-wrap items-center justify-between gap-2 text-xs ${dividerClass} ${mutedTextClass}`}>
              <span>
                Lingkaran Dalam = Radius Check-In (50m Pos / 30m Marshal) &bull; Lingkaran Putus-putus = Radius Monitoring (100m Pos / 50m Marshal)
              </span>
              <span className={`font-mono text-[11px] ${labelTextClass}`}>
                Relawan Terpantau: {volunteers.length} personel
              </span>
            </div>
          </div>

          {/* PANEL TENGAH KANAN: NOTIFIKASI INSIDEN REAL-TIME (UC-08) */}
          <div className={`lg:col-span-5 rounded-xl border p-4 flex flex-col ${cardBgClass}`}>
            <div className={`flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b ${dividerClass}`}>
              <div>
                <span
                  className={`text-[11px] font-bold uppercase tracking-wider ${
                    isDark ? 'text-red-400' : 'text-red-600'
                  }`}
                >
                  UC-08 &bull; Eskalasi Otomatis &gt; 120 Detik
                </span>
                <h2 className={`text-base font-bold ${headingTextClass}`}>
                  Notifikasi Insiden Real-Time
                </h2>
              </div>

              {/* Identitas Penangani Otomatis Berdasarkan Login Koordinator */}
              <div
                className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold flex items-center gap-1.5 ${
                  isDark
                    ? 'bg-slate-950 border-slate-800 text-indigo-300'
                    : 'bg-indigo-50 border-indigo-200 text-indigo-800'
                }`}
              >
                <Lock className="w-3 h-3" />
                <span>Login: Koordinator ({coordinatorUsername})</span>
              </div>
            </div>

            {actionFeedback && (
              <div
                className={`mb-3 rounded-lg border px-3 py-2 text-xs ${
                  isDark
                    ? 'bg-indigo-950/60 border-indigo-500/50 text-indigo-200'
                    : 'bg-indigo-50 border-indigo-300 text-indigo-900'
                }`}
              >
                {actionFeedback}
              </div>
            )}

            {sortedNotifications.length === 0 ? (
              <div
                className={`flex-1 flex items-center justify-center rounded-xl border border-dashed p-8 text-center text-xs ${dividerClass} ${mutedTextClass}`}
              >
                Belum ada laporan insiden yang masuk. Notifikasi SOS akan tampil secara instan tanpa refresh halaman.
              </div>
            ) : (
              <div className="space-y-3 max-h-[450px] overflow-y-auto pr-1">
                {sortedNotifications.map((inc) => {
                  const isEscalated = escalatedIncidentIds.has(inc.id);
                  const elapsedSec = Math.max(
                    0,
                    Math.floor((nowMs - new Date(inc.created_at).getTime()) / 1000)
                  );
                  const isSelected = selectedIncident?.id === inc.id;

                  return (
                    <div
                      key={inc.id}
                      onClick={() => setSelectedIncidentId(inc.id)}
                      className={`rounded-xl border p-3.5 text-xs transition cursor-pointer ${
                        isEscalated
                          ? isDark
                            ? 'bg-red-950/90 border-2 border-red-500 animate-pulse shadow-lg shadow-red-950/80'
                            : 'bg-red-100 border-2 border-red-600 animate-pulse shadow-lg shadow-red-200'
                          : inc.status_insiden === 'New'
                          ? isDark
                            ? 'bg-red-950/35 border-red-500/60'
                            : 'bg-red-50 border-red-300'
                          : inc.status_insiden === 'Handled'
                          ? isDark
                            ? 'bg-amber-950/30 border-amber-500/50'
                            : 'bg-amber-50 border-amber-300'
                          : subCardBgClass
                      } ${isSelected ? 'ring-2 ring-indigo-500' : ''}`}
                    >
                      {/* Baris Atas Kartu: Badge Status, Eskalasi, & Jam Lapor */}
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                        <div className="flex items-center gap-2">
                          <span
                            className={`px-2 py-0.5 rounded font-extrabold text-[10px] uppercase ${
                              inc.status_insiden === 'New'
                                ? 'bg-red-600 text-white'
                                : inc.status_insiden === 'Handled'
                                ? 'bg-amber-400 text-slate-950'
                                : 'bg-emerald-600 text-white'
                            }`}
                          >
                            {inc.status_insiden.toUpperCase()}
                          </span>
                          <span className={`font-mono font-bold ${headingTextClass}`}>
                            #{inc.id}
                          </span>
                          <span className={`font-bold text-sm ${headingTextClass}`}>
                            {inc.kategori_insiden}
                          </span>
                        </div>

                        <div className={`flex items-center gap-2 font-mono text-[11px] ${labelTextClass}`}>
                          <Clock className={`w-3.5 h-3.5 ${mutedTextClass}`} />
                          <span>{new Date(inc.created_at).toLocaleTimeString('id-ID')}</span>
                        </div>
                      </div>

                      {/* Peringatan Eskalasi Otomatis (> 120 Detik) */}
                      {isEscalated && (
                        <div className="mb-2 rounded bg-red-600 text-white px-2.5 py-1 font-extrabold text-[11px] flex items-center justify-between">
                          <span>
                            PERINGATAN ESKALASI OTOMATIS (&gt; 120 DETIK BELUM DITANGANI!)
                          </span>
                          <span className="font-mono">{formatDurationSeconds(elapsedSec)}</span>
                        </div>
                      )}

                      {inc.status_insiden === 'New' && !isEscalated && (
                        <div
                          className={`mb-1.5 text-[11px] font-mono ${
                            isDark ? 'text-red-300' : 'text-red-700'
                          }`}
                        >
                          Waktu tunggu respons: {elapsedSec} detik (Batas eskalasi: 120 detik)
                        </div>
                      )}

                      {/* Patokan Jarak Pos Terdekat */}
                      <div
                        className={`font-semibold mb-1 flex items-center gap-1.5 ${
                          isDark ? 'text-emerald-300' : 'text-emerald-700'
                        }`}
                      >
                        <MapPin className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          Jarak Pos Terdekat: &plusmn;{Number(inc.jarak_pos_meter).toFixed(0)} m dari{' '}
                          {inc.nama_pos_terdekat || `Pos #${inc.id_checkpoint_terdekat}`}
                        </span>
                      </div>

                      {inc.catatan && (
                        <p className={`italic mb-1.5 ${labelTextClass}`}>
                          Catatan: "{inc.catatan}"
                        </p>
                      )}

                      {/* Informasi Pelapor & Penguncian Petugas Penangani */}
                      <div className={`flex flex-wrap items-center justify-between gap-2 text-[11px] mb-3 ${mutedTextClass}`}>
                        <span>
                          Pelapor:{' '}
                          <strong className={headingTextClass}>
                            {inc.nama_pelapor || `Relawan #${inc.id_pelapor}`}
                          </strong>
                        </span>
                        <span>
                          Penangani:{' '}
                          {inc.nama_penangani ? (
                            <strong
                              className={`inline-flex items-center gap-1 ${
                                isDark ? 'text-amber-300' : 'text-amber-700'
                              }`}
                            >
                              <Lock className="w-3 h-3" />
                              {inc.nama_penangani}
                            </strong>
                          ) : (
                            <span>Belum dikunci</span>
                          )}
                        </span>
                      </div>

                      {/* Tombol Aksi: Tangani (Set Handled) & Selesai (Set Resolved) */}
                      <div
                        className={`flex items-center gap-2 pt-2 border-t ${
                          isDark ? 'border-white/10' : 'border-slate-200'
                        }`}
                      >
                        <button
                          type="button"
                          disabled={inc.status_insiden !== 'New' || updatingIncidentId === inc.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleIncidentStatusUpdate(inc, 'Handled');
                          }}
                          className={`flex-1 py-1.5 px-3 rounded-lg font-bold text-xs transition ${
                            inc.status_insiden === 'New' && updatingIncidentId !== inc.id
                              ? 'bg-amber-400 hover:bg-amber-300 text-slate-950'
                              : isDark
                              ? 'bg-slate-800 text-slate-500 cursor-not-allowed'
                              : 'bg-slate-200 text-slate-400 cursor-not-allowed'
                          }`}
                        >
                          {updatingIncidentId === inc.id ? 'Memproses...' : 'Tangani (Set Handled)'}
                        </button>

                        <button
                          type="button"
                          disabled={inc.status_insiden === 'Resolved' || updatingIncidentId === inc.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleIncidentStatusUpdate(inc, 'Resolved');
                          }}
                          className={`flex-1 py-1.5 px-3 rounded-lg font-bold text-xs transition ${
                            inc.status_insiden !== 'Resolved' && updatingIncidentId !== inc.id
                              ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                              : isDark
                              ? 'bg-slate-800 text-slate-500 cursor-not-allowed'
                              : 'bg-slate-200 text-slate-400 cursor-not-allowed'
                          }`}
                        >
                          {updatingIncidentId === inc.id ? 'Memproses...' : 'Selesai (Set Resolved)'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* ===================================================================
            4. BAGIAN BAWAH: DASHBOARD MONITORING INSIDEN - UNAI FUN RUN (UC-09)
        =================================================================== */}
        <section className={`rounded-xl border p-5 space-y-6 ${cardBgClass}`}>
          <div className={`flex flex-wrap items-center justify-between gap-2 border-b pb-3 ${dividerClass}`}>
            <div>
              <span
                className={`text-[11px] font-bold uppercase tracking-wider ${
                  isDark ? 'text-indigo-400' : 'text-indigo-600'
                }`}
              >
                UC-09 &bull; Evaluasi Pasca-Acara &amp; Pelacak Waktu 3 Fase
              </span>
              <h2 className={`text-lg font-extrabold ${headingTextClass}`}>
                Dashboard Monitoring Insiden — UNAI Fun Run
              </h2>
            </div>
            <Activity className={`w-5 h-5 ${isDark ? 'text-indigo-400' : 'text-indigo-600'}`} />
          </div>

          {/* SUB-SEKSI A: DETAIL PENANGANAN INSIDEN & PELACAK WAKTU 3 FASE */}
          <div className={`rounded-xl border p-4 ${subCardBgClass}`}>
            <h3 className={`text-xs font-bold uppercase tracking-wider mb-3 ${labelTextClass}`}>
              Detail Penanganan Insiden &amp; Pelacak Waktu 3 Fase
            </h3>

            {selectedIncident ? (
              <>
                {/* 4 Kotak Informasi: ID Insiden, Kategori, Pelapor, Jarak Pos */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
                  <div className={`rounded-lg border p-3 ${cardBgClass}`}>
                    <span className={`text-[11px] block ${mutedTextClass}`}>ID Insiden</span>
                    <strong className={`text-base font-mono ${headingTextClass}`}>
                      {formatIncidentCode(selectedIncident.id)} (#{selectedIncident.id})
                    </strong>
                  </div>
                  <div className={`rounded-lg border p-3 ${cardBgClass}`}>
                    <span className={`text-[11px] block ${mutedTextClass}`}>Kategori</span>
                    <strong
                      className={`text-base ${isDark ? 'text-red-300' : 'text-red-600'}`}
                    >
                      {selectedIncident.kategori_insiden}
                    </strong>
                  </div>
                  <div className={`rounded-lg border p-3 ${cardBgClass}`}>
                    <span className={`text-[11px] block ${mutedTextClass}`}>Pelapor</span>
                    <strong className={`text-sm block ${headingTextClass}`}>
                      {selectedIncident.nama_pelapor || `Relawan #${selectedIncident.id_pelapor}`}
                    </strong>
                    {selectedIncident.nama_penangani && (
                      <span
                        className={`text-[11px] ${
                          isDark ? 'text-amber-300' : 'text-amber-700'
                        }`}
                      >
                        Ditangani: {selectedIncident.nama_penangani}
                      </span>
                    )}
                  </div>
                  <div className={`rounded-lg border p-3 ${cardBgClass}`}>
                    <span className={`text-[11px] block ${mutedTextClass}`}>Jarak Pos</span>
                    <strong
                      className={`text-sm ${
                        isDark ? 'text-emerald-300' : 'text-emerald-700'
                      }`}
                    >
                      &plusmn;{Number(selectedIncident.jarak_pos_meter).toFixed(0)} m dari{' '}
                      {selectedIncident.nama_pos_terdekat}
                    </strong>
                  </div>
                </div>

                {/* Bagan Alur Lini Masa Horizontal 3 Titik: NEW -> HANDLED -> RESOLVED */}
                <div className={`grid grid-cols-1 md:grid-cols-5 items-center gap-3 border rounded-xl p-4 ${cardBgClass}`}>
                  {/* Titik 1: STATUS: NEW (created_at) */}
                  <div
                    className={`rounded-xl border p-3 text-center ${
                      isDark
                        ? 'border-red-500/60 bg-red-950/30'
                        : 'border-red-400 bg-red-50'
                    }`}
                  >
                    <span className="inline-block px-2 py-0.5 rounded bg-red-600 text-white text-[10px] font-extrabold mb-1">
                      FASE 1
                    </span>
                    <div className={`font-bold text-xs ${headingTextClass}`}>
                      STATUS: NEW (created_at)
                    </div>
                    <div
                      className={`font-mono text-xs mt-1 ${
                        isDark ? 'text-red-300' : 'text-red-700'
                      }`}
                    >
                      {new Date(selectedIncident.created_at).toLocaleTimeString('id-ID')}
                    </div>
                  </div>

                  <div className={`hidden md:flex flex-col items-center justify-center text-[11px] ${mutedTextClass}`}>
                    <ArrowRight
                      className={`w-5 h-5 ${isDark ? 'text-amber-400' : 'text-amber-600'}`}
                    />
                    <span className="font-mono mt-0.5">
                      {selectedIncident.handled_at
                        ? formatDurationSeconds(
                            (new Date(selectedIncident.handled_at).getTime() -
                              new Date(selectedIncident.created_at).getTime()) /
                              1000
                          )
                        : 'Menunggu...'}
                    </span>
                  </div>

                  {/* Titik 2: STATUS: HANDLED (handled_at) */}
                  <div
                    className={`rounded-xl border p-3 text-center ${
                      selectedIncident.handled_at
                        ? isDark
                          ? 'border-amber-500/60 bg-amber-950/30'
                          : 'border-amber-400 bg-amber-50'
                        : `${subCardBgClass} opacity-60`
                    }`}
                  >
                    <span className="inline-block px-2 py-0.5 rounded bg-amber-400 text-slate-950 text-[10px] font-extrabold mb-1">
                      FASE 2
                    </span>
                    <div className={`font-bold text-xs ${headingTextClass}`}>
                      STATUS: HANDLED (handled_at)
                    </div>
                    <div
                      className={`font-mono text-xs mt-1 ${
                        isDark ? 'text-amber-300' : 'text-amber-700'
                      }`}
                    >
                      {selectedIncident.handled_at
                        ? new Date(selectedIncident.handled_at).toLocaleTimeString('id-ID')
                        : 'Belum Ditangani'}
                    </div>
                  </div>

                  <div className={`hidden md:flex flex-col items-center justify-center text-[11px] ${mutedTextClass}`}>
                    <ArrowRight
                      className={`w-5 h-5 ${
                        isDark ? 'text-emerald-400' : 'text-emerald-600'
                      }`}
                    />
                    <span className="font-mono mt-0.5">
                      {selectedIncident.resolved_at
                        ? formatDurationSeconds(
                            (new Date(selectedIncident.resolved_at).getTime() -
                              new Date(selectedIncident.created_at).getTime()) /
                              1000
                          )
                        : 'Menunggu...'}
                    </span>
                  </div>

                  {/* Titik 3: STATUS: RESOLVED (resolved_at) */}
                  <div
                    className={`rounded-xl border p-3 text-center ${
                      selectedIncident.resolved_at
                        ? isDark
                          ? 'border-emerald-500/60 bg-emerald-950/30'
                          : 'border-emerald-400 bg-emerald-50'
                        : `${subCardBgClass} opacity-60`
                    }`}
                  >
                    <span className="inline-block px-2 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-extrabold mb-1">
                      FASE 3
                    </span>
                    <div className={`font-bold text-xs ${headingTextClass}`}>
                      STATUS: RESOLVED (resolved_at)
                    </div>
                    <div
                      className={`font-mono text-xs mt-1 ${
                        isDark ? 'text-emerald-300' : 'text-emerald-700'
                      }`}
                    >
                      {selectedIncident.resolved_at
                        ? new Date(selectedIncident.resolved_at).toLocaleTimeString('id-ID')
                        : 'Belum Selesai'}
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <p className={`text-xs ${mutedTextClass}`}>
                Pilih salah satu baris insiden untuk meninjau detail pelacak waktu 3 fase.
              </p>
            )}
          </div>

          {/* SUB-SEKSI B: TABEL REKAPITULASI WAKTU RESPONS INSIDEN (8 KOLOM PERSIS) */}
          <div>
            <h3 className={`text-xs font-bold uppercase tracking-wider mb-3 ${labelTextClass}`}>
              Rekapitulasi Waktu Respons Insiden
            </h3>

            <div className={`overflow-x-auto rounded-xl border ${dividerClass}`}>
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr
                    className={`border-b ${
                      isDark
                        ? 'bg-slate-950 text-slate-300 border-slate-800'
                        : 'bg-slate-100 text-slate-700 border-slate-200'
                    }`}
                  >
                    <th className="py-3 px-3.5 font-bold">ID</th>
                    <th className="py-3 px-3.5 font-bold">Kategori</th>
                    <th className="py-3 px-3.5 font-bold">Pelapor &amp; Jarak Pos</th>
                    <th className="py-3 px-3.5 font-bold">Waktu Lapor (created_at)</th>
                    <th className="py-3 px-3.5 font-bold">Waktu Tanggap (handled_at)</th>
                    <th className="py-3 px-3.5 font-bold">Waktu Selesai (resolved_at)</th>
                    <th className="py-3 px-3.5 font-bold">Durasi Respons</th>
                    <th className="py-3 px-3.5 font-bold">Status</th>
                  </tr>
                </thead>
                <tbody
                  className={`divide-y ${
                    isDark ? 'divide-slate-800/80' : 'divide-slate-200'
                  }`}
                >
                  {incidents.length === 0 ? (
                    <tr>
                      <td colSpan={8} className={`py-6 text-center ${mutedTextClass}`}>
                        Belum ada data insiden terekam.
                      </td>
                    </tr>
                  ) : (
                    incidents.map((inc) => {
                      const createdMs = new Date(inc.created_at).getTime();
                      const handledSec = inc.handled_at
                        ? (new Date(inc.handled_at).getTime() - createdMs) / 1000
                        : null;
                      const resolvedSec = inc.resolved_at
                        ? (new Date(inc.resolved_at).getTime() - createdMs) / 1000
                        : null;

                      return (
                        <tr
                          key={inc.id}
                          onClick={() => setSelectedIncidentId(inc.id)}
                          className={`cursor-pointer transition ${
                            isDark ? 'hover:bg-slate-800/60' : 'hover:bg-slate-50'
                          } ${
                            selectedIncident?.id === inc.id
                              ? isDark
                                ? 'bg-indigo-950/30'
                                : 'bg-indigo-50/80'
                              : ''
                          }`}
                        >
                          {/* Kolom 1: ID */}
                          <td className={`py-3 px-3.5 font-mono font-bold ${headingTextClass}`}>
                            {formatIncidentCode(inc.id)}{' '}
                            <span className={`text-[10px] font-normal ${mutedTextClass}`}>
                              (#{inc.id})
                            </span>
                          </td>

                          {/* Kolom 2: Kategori */}
                          <td className={`py-3 px-3.5 font-semibold ${headingTextClass}`}>
                            {inc.kategori_insiden}
                          </td>

                          {/* Kolom 3: Pelapor & Jarak Pos */}
                          <td className="py-3 px-3.5">
                            <div className={`font-medium ${headingTextClass}`}>
                              {inc.nama_pelapor || `Relawan #${inc.id_pelapor}`}
                            </div>
                            <div
                              className={`text-[11px] ${
                                isDark ? 'text-emerald-400' : 'text-emerald-700'
                              }`}
                            >
                              &plusmn;{Number(inc.jarak_pos_meter).toFixed(0)} m dari{' '}
                              {inc.nama_pos_terdekat}
                            </div>
                          </td>

                          {/* Kolom 4: Waktu Lapor (created_at) */}
                          <td className={`py-3 px-3.5 font-mono ${labelTextClass}`}>
                            {new Date(inc.created_at).toLocaleTimeString('id-ID')}
                          </td>

                          {/* Kolom 5: Waktu Tanggap (handled_at) */}
                          <td
                            className={`py-3 px-3.5 font-mono ${
                              isDark ? 'text-amber-300' : 'text-amber-700'
                            }`}
                          >
                            {inc.handled_at
                              ? new Date(inc.handled_at).toLocaleTimeString('id-ID')
                              : '-'}
                          </td>

                          {/* Kolom 6: Waktu Selesai (resolved_at) */}
                          <td
                            className={`py-3 px-3.5 font-mono ${
                              isDark ? 'text-emerald-300' : 'text-emerald-700'
                            }`}
                          >
                            {inc.resolved_at
                              ? new Date(inc.resolved_at).toLocaleTimeString('id-ID')
                              : '-'}
                          </td>

                          {/* Kolom 7: Durasi Respons (Tanggap & Selesai dalam menit & detik) */}
                          <td className="py-3 px-3.5 font-mono text-[11px]">
                            <div>
                              <span className={mutedTextClass}>Tanggap: </span>
                              <strong
                                className={isDark ? 'text-amber-300' : 'text-amber-700'}
                              >
                                {formatDurationSeconds(handledSec)}
                              </strong>
                            </div>
                            <div>
                              <span className={mutedTextClass}>Selesai: </span>
                              <strong
                                className={
                                  isDark ? 'text-emerald-300' : 'text-emerald-700'
                                }
                              >
                                {formatDurationSeconds(resolvedSec)}
                              </strong>
                            </div>
                          </td>

                          {/* Kolom 8: Status */}
                          <td className="py-3 px-3.5">
                            <span
                              className={`px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase ${
                                inc.status_insiden === 'New'
                                  ? 'bg-red-600 text-white'
                                  : inc.status_insiden === 'Handled'
                                  ? 'bg-amber-400 text-slate-950'
                                  : 'bg-emerald-600 text-white'
                              }`}
                            >
                              {inc.status_insiden}
                            </span>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* SUB-SEKSI C: METRIK EVALUASI EMPIRIS SUBBAB 2.5 SEMINAR PROPOSAL */}
          <div className={`rounded-xl border p-4 ${subCardBgClass}`}>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h3 className={`text-xs font-bold uppercase tracking-wider ${labelTextClass}`}>
                Subbab 2.5 &bull; Metrik Evaluasi Empiris Sistem vs Baseline Observasi Februari 2026
              </h3>
              <span className={`text-[11px] font-mono ${mutedTextClass}`}>
                Log Lokasi Terekam: {locationLogStats.total_logs} baris
                {locationLogStats.avg_accuracy_meter !== null
                  ? ` • Rata-rata Akurasi GPS: ±${locationLogStats.avg_accuracy_meter} m`
                  : ''}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              {/* Metrik 1: Waktu Konfirmasi Kelengkapan Pos (T_konfirmasi) */}
              <div className={`rounded-lg border p-3.5 ${cardBgClass}`}>
                <span className={`text-[11px] font-semibold block ${mutedTextClass}`}>
                  1. Waktu Konfirmasi Pos (T_konfirmasi)
                </span>
                <strong className={`text-lg font-extrabold font-mono mt-1 block ${headingTextClass}`}>
                  {empiricalEvaluation.tKonfirmasiSec !== null
                    ? formatDurationSeconds(empiricalEvaluation.tKonfirmasiSec)
                    : 'Menunggu Check-In'}
                </strong>
                <div className={`mt-1.5 text-[11px] ${mutedTextClass}`}>
                  Pos Terisi:{' '}
                  <strong className={isDark ? 'text-emerald-300' : 'text-emerald-700'}>
                    {empiricalEvaluation.filledPostsCount} / {empiricalEvaluation.totalPostsCount} Titik Tugas
                  </strong>
                </div>
                <div className={`text-[10px] mt-0.5 ${mutedTextClass}`}>
                  Baseline Feb 2026 (Manual WA): &plusmn;30 menit
                </div>
              </div>

              {/* Metrik 2: Rata-rata Waktu Tanggap Awal (\overline{T}_{tanggap}) */}
              <div className={`rounded-lg border p-3.5 ${cardBgClass}`}>
                <span className={`text-[11px] font-semibold block ${mutedTextClass}`}>
                  2. Rata-Rata Waktu Tanggap (T_tanggap)
                </span>
                <strong
                  className={`text-lg font-extrabold font-mono mt-1 block ${
                    isDark ? 'text-amber-300' : 'text-amber-700'
                  }`}
                >
                  {empiricalEvaluation.avgTanggapSec !== null
                    ? formatDurationSeconds(empiricalEvaluation.avgTanggapSec)
                    : '-'}
                </strong>
                <div className={`mt-1.5 text-[11px] ${mutedTextClass}`}>
                  Rata-rata Selesai (T_selesai):{' '}
                  <strong className={isDark ? 'text-emerald-300' : 'text-emerald-700'}>
                    {empiricalEvaluation.avgSelesaiSec !== null
                      ? formatDurationSeconds(empiricalEvaluation.avgSelesaiSec)
                      : '-'}
                  </strong>
                </div>
                <div className={`text-[10px] mt-0.5 ${mutedTextClass}`}>
                  Target &lt; 120 dtk &bull; Baseline Feb 2026: &plusmn;8 menit
                </div>
              </div>

              {/* Metrik 3: Proporsi Waktu Status Unknown (P_unknown) */}
              <div className={`rounded-lg border p-3.5 ${cardBgClass}`}>
                <span className={`text-[11px] font-semibold block ${mutedTextClass}`}>
                  3. Proporsi Status Unknown (P_unknown)
                </span>
                <strong
                  className={`text-lg font-extrabold font-mono mt-1 block ${
                    empiricalEvaluation.proporsiUnknownPersen <= 15
                      ? isDark
                        ? 'text-emerald-300'
                        : 'text-emerald-700'
                      : isDark
                      ? 'text-orange-300'
                      : 'text-orange-700'
                  }`}
                >
                  {empiricalEvaluation.proporsiUnknownPersen.toFixed(2)}%
                </strong>
                <div className={`mt-1.5 text-[11px] ${mutedTextClass}`}>
                  Log Unknown: {locationLogStats.unknown_logs} / {locationLogStats.total_logs} siklus
                </div>
                <div className={`text-[10px] mt-0.5 ${mutedTextClass}`}>
                  Ambang Keberhasilan Proposal: &le; 15% durasi
                </div>
              </div>

              {/* Metrik 4: Latensi Transmisi Alert WebSocket (\Delta t_{latensi}) */}
              <div className={`rounded-lg border p-3.5 ${cardBgClass}`}>
                <span className={`text-[11px] font-semibold block ${mutedTextClass}`}>
                  4. Latensi Alert Socket.IO (&Delta;t_latensi)
                </span>
                <strong
                  className={`text-lg font-extrabold font-mono mt-1 block ${
                    isDark ? 'text-indigo-300' : 'text-indigo-700'
                  }`}
                >
                  {lastSocketLatencyMs !== null ? `${lastSocketLatencyMs} ms` : '< 250 ms (Siaga)'}
                </strong>
                <div className={`mt-1.5 text-[11px] ${mutedTextClass}`}>
                  Kanal: WebSocket Bidirectional (`send_alert` &rarr; `new_incident`)
                </div>
                <div className={`text-[10px] mt-0.5 ${mutedTextClass}`}>
                  Target Proposal (BB-05): &le; 2000 ms (2 detik)
                </div>
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
