import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { MapContainer, TileLayer, Marker, Popup, Circle, Polyline, useMap } from 'react-leaflet';
import L from 'leaflet';
import {
  MapPin,
  ShieldAlert,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Navigation,
  Moon,
  Sun,
  Eye,
  Smartphone,
  Activity,
  Send,
  RefreshCw,
  UserCheck,
  Lock,
  BatteryCharging,
} from 'lucide-react';
import {
  Checkpoint,
  EventData,
  Incident,
  IncidentCategory,
  Volunteer,
  VolunteerRole,
} from '../types';
import { calculateHaversineDistance } from '../utils/haversine';
import {
  DEFAULT_CHECKPOINTS,
  buildOrderedRoutePolyline,
  buildMarshalBluePolyline,
} from '../utils/defaultCheckpoints';
import { socket, API_BASE_URL } from '../socket';
import { useTheme } from '../context/ThemeContext';

const DEFAULT_UNIFORM_PIN = '202601';

// Konfigurasi ikon standar Leaflet agar tampil sempurna di Vite
const incidentPinIcon = new L.DivIcon({
  className: 'custom-incident-pin',
  html: `<div style="background-color:#ef4444;width:24px;height:24px;border-radius:9999px;border:3px solid #ffffff;box-shadow:0 0 10px rgba(239,68,68,0.9);display:flex;align-items:center;justify-content:center;color:white;font-weight:bold;font-size:12px;">!</div>`,
  iconSize: [24, 24],
  iconAnchor: [12, 12],
});

const checkpointPinIcon = new L.DivIcon({
  className: 'custom-cp-pin',
  html: `<div style="background-color:#10b981;width:20px;height:20px;border-radius:9999px;border:2px solid #ffffff;box-shadow:0 0 6px rgba(16,185,129,0.8);"></div>`,
  iconSize: [20, 20],
  iconAnchor: [10, 10],
});

function createMiniMapMarshalIcon(label: string) {
  return new L.DivIcon({
    className: 'custom-mini-marshal-pin',
    html: `<div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-85%);">
      <div style="background:#1d4ed8;color:#ffffff;padding:1px 6px;border-radius:9999px;border:2px solid #93c5fd;font-size:9px;font-weight:800;white-space:nowrap;box-shadow:0 2px 6px rgba(37,99,235,0.75);">🚩 ${label}</div>
      <div style="width:11px;height:11px;border-radius:9999px;background:#3b82f6;border:2px solid #ffffff;box-shadow:0 0 6px #2563eb;margin-top:1px;"></div>
    </div>`,
    iconSize: [0, 0],
  });
}

function MiniMapBoundsUpdater({ checkpoints }: { checkpoints: Checkpoint[] }) {
  const map = useMap();
  useEffect(() => {
    if (!checkpoints || checkpoints.length === 0) return;
    const bounds = L.latLngBounds(
      checkpoints.map((cp) => [Number(cp.latitude), Number(cp.longitude)] as [number, number])
    );
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [24, 24], maxZoom: 16 });
    }
  }, [checkpoints, map]);
  return null;
}

const ALL_ROLES: VolunteerRole[] = [
  'Water Station',
  'Medis Pos',
  'Marshal',
  'Pacer',
  'Tim Medis Mobile',
];

const INCIDENT_CATEGORIES: IncidentCategory[] = [
  'Kram Otot / Spray',
  'Pelari Kolaps',
  'Peserta Tersesat',
  'Stok Air Menipis',
];

export default function VolunteerPortal() {
  const { isDark, toggleTheme, setTheme } = useTheme();

  // Data Inisialisasi dari Server (dengan fallback awal 8 titik Checkpoints agar dropdown tidak pernah kosong)
  const [eventData, setEventData] = useState<EventData | null>(null);
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>(DEFAULT_CHECKPOINTS);
  const [incidents, setIncidents] = useState<Incident[]>([]);

  // Form Self-Onboarding & Check-In (Panel Kiri - UC-01, UC-02, UC-03)
  // Kode PIN Acara otomatis terisi dengan PIN seragam '202601'
  const [namaRelawan, setNamaRelawan] = useState<string>('');
  const [selectedRole, setSelectedRole] = useState<VolunteerRole>('Water Station');
  const [selectedCheckpointId, setSelectedCheckpointId] = useState<number | ''>('');
  const [namaPosMarshal, setNamaPosMarshal] = useState<string>('');
  const [pinAcara, setPinAcara] = useState<string>(DEFAULT_UNIFORM_PIN);
  const [isCheckingIn, setIsCheckingIn] = useState<boolean>(false);

  // State Hasil Check-In & Alert Detail Haversine + Accuracy
  const [checkinFeedback, setCheckinFeedback] = useState<{
    type: 'success' | 'error';
    title: string;
    message: string;
    distanceMeters?: number | null;
    accuracyMeters?: number | null;
  } | null>(null);

  // State Relawan Aktif (Setelah Check-In)
  const [activeVolunteer, setActiveVolunteer] = useState<Volunteer | null>(() => {
    try {
      const saved = sessionStorage.getItem('unai_active_volunteer');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  // Informasi Sensor & Periodic Polling (UC-04)
  const [currentDistanceMeters, setCurrentDistanceMeters] = useState<number | null>(null);
  const [currentAccuracyMeters, setCurrentAccuracyMeters] = useState<number | null>(null);
  const [lastPollTime, setLastPollTime] = useState<string | null>(null);
  const [pollCountdown, setPollCountdown] = useState<number>(60);
  const [pollNotice, setPollNotice] = useState<string | null>(null);

  // Browser APIs: Screen Wake Lock API & Low-Power Dark Display + Page Visibility API
  const [lowPowerMode, setLowPowerMode] = useState<boolean>(true);
  const [wakeLockActive, setWakeLockActive] = useState<boolean>(false);
  const [visibilityStatus, setVisibilityStatus] = useState<string>(
    typeof document !== 'undefined' ? document.visibilityState : 'visible'
  );
  const wakeLockSentinelRef = useRef<WakeLockSentinel | null>(null);

  // Mode Simulasi Uji Sensor GPS (Opsional untuk pengujian di PC / skenario skripsi)
  const [gpsSimulationMode, setGpsSimulationMode] = useState<
    'real' | 'inside_post' | 'outside_post' | 'poor_accuracy'
  >('real');

  // State Pelaporan Insiden SOS (Panel Kanan - UC-05)
  const [selectedCategory, setSelectedCategory] = useState<IncidentCategory>('Kram Otot / Spray');
  const [catatanInsiden, setCatatanInsiden] = useState<string>('');
  const [isSendingSos, setIsSendingSos] = useState<boolean>(false);
  const [isPollingLocation, setIsPollingLocation] = useState<boolean>(false);
  const [updatingIncidentId, setUpdatingIncidentId] = useState<number | null>(null);
  const [myLatestIncidentId, setMyLatestIncidentId] = useState<number | null>(null);
  const [statusFeedbackMsg, setStatusFeedbackMsg] = useState<string | null>(null);

  // Pilihan insiden yang sedang dilihat di Peta Mini (UC-06)
  const [focusedIncidentId, setFocusedIncidentId] = useState<number | null>(null);

  // Refs untuk menjaga stabilitas listener Socket.IO dan kunci anti double-click
  const activeVolunteerRef = useRef<Volunteer | null>(activeVolunteer);
  const myLatestIncidentIdRef = useRef<number | null>(myLatestIncidentId);
  const checkingInLockRef = useRef<boolean>(false);
  const pollingLockRef = useRef<boolean>(false);
  const sendingSosLockRef = useRef<boolean>(false);
  const updatingStatusLockRef = useRef<number | null>(null);

  useEffect(() => {
    activeVolunteerRef.current = activeVolunteer;
  }, [activeVolunteer]);

  useEffect(() => {
    myLatestIncidentIdRef.current = myLatestIncidentId;
  }, [myLatestIncidentId]);

  // Filter otomatis Dropdown Titik Pos Tugas untuk Water Station & Medis Pos (Pos 1, Pos 2, Pos 3)
  const filteredCheckpoints = useMemo(() => {
    if (selectedRole === 'Water Station' || selectedRole === 'Medis Pos') {
      return checkpoints.filter(
        (cp) =>
          cp.nama_pos.toLowerCase().startsWith('pos 1') ||
          cp.nama_pos.toLowerCase().startsWith('pos 2') ||
          cp.nama_pos.toLowerCase().startsWith('pos 3') ||
          cp.radius_checkin === 50
      );
    }
    return [];
  }, [checkpoints, selectedRole]);

  const isMobileRoleSelected =
    selectedRole === 'Pacer' || selectedRole === 'Tim Medis Mobile';
  const isMarshalRoleSelected = selectedRole === 'Marshal';

  // Otomatis sesuaikan pilihan default pos saat berganti peran
  useEffect(() => {
    if (isMobileRoleSelected || isMarshalRoleSelected) {
      setSelectedCheckpointId('');
    } else if (filteredCheckpoints.length > 0) {
      const exists = filteredCheckpoints.some((cp) => cp.id === Number(selectedCheckpointId));
      if (!exists) {
        setSelectedCheckpointId(filteredCheckpoints[0].id);
      }
    }
  }, [selectedRole, filteredCheckpoints, isMobileRoleSelected, isMarshalRoleSelected, selectedCheckpointId]);

  // Ambil data awal dari /api/init
  const fetchInitData = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/init`);
      const data = await res.json();
      if (data.success) {
        setEventData(data.event);
        if (data.event?.pin_acara) {
          setPinAcara((prev) => (prev.trim() ? prev : String(data.event.pin_acara)));
        }
        if (data.checkpoints && data.checkpoints.length > 0) {
          setCheckpoints(data.checkpoints);
        }
        setIncidents(data.incidents || []);
        if (data.incidents && data.incidents.length > 0) {
          setFocusedIncidentId((prev) => prev ?? data.incidents[0].id);
        }
        const currentVol = activeVolunteerRef.current;
        if (currentVol) {
          const found = (data.volunteers || []).find(
            (v: Volunteer) => v.id === currentVol.id
          );
          if (found) {
            setActiveVolunteer(found);
            sessionStorage.setItem('unai_active_volunteer', JSON.stringify(found));
          }
        }
      }
    } catch (err) {
      console.error('[VolunteerPortal] Gagal memuat /api/init:', err);
    }
  }, []);

  useEffect(() => {
    fetchInitData();
  }, [fetchInitData]);

  // Fungsi Pelepasan Screen Wake Lock API
  const releaseScreenWakeLock = useCallback(async () => {
    if (wakeLockSentinelRef.current) {
      try {
        await wakeLockSentinelRef.current.release();
      } catch {
        // ignore
      } finally {
        wakeLockSentinelRef.current = null;
        setWakeLockActive(false);
      }
    }
  }, []);

  // Fungsi Akuisisi Screen Wake Lock API (Subbab 2.1)
  const requestScreenWakeLock = useCallback(async () => {
    try {
      if (typeof navigator !== 'undefined' && 'wakeLock' in navigator && navigator.wakeLock) {
        if (wakeLockSentinelRef.current && !wakeLockSentinelRef.current.released) {
          setWakeLockActive(true);
          return;
        }
        const sentinel = await navigator.wakeLock.request('screen');
        wakeLockSentinelRef.current = sentinel;
        setWakeLockActive(true);
        sentinel.onrelease = () => {
          setWakeLockActive(false);
        };
      }
    } catch (err) {
      console.warn('[WakeLock API] Tidak dapat mengunci layar:', (err as Error).message);
      setWakeLockActive(false);
    }
  }, []);

  // Cleanup WakeLock saat komponen unmount
  useEffect(() => {
    return () => {
      if (wakeLockSentinelRef.current) {
        wakeLockSentinelRef.current.release().catch(() => {});
        wakeLockSentinelRef.current = null;
      }
    };
  }, []);

  // Helper pembungkus navigator.geolocation.getCurrentPosition(..., { enableHighAccuracy: true })
  const acquireGpsCoordinates = useCallback(
    (targetCheckpoint?: Checkpoint | null): Promise<{
      latitude: number;
      longitude: number;
      accuracy: number;
    }> => {
      return new Promise((resolve, reject) => {
        if ('geolocation' in navigator) {
          navigator.geolocation.getCurrentPosition(
            (position) => {
              if (gpsSimulationMode !== 'real') {
                const refLat = targetCheckpoint ? Number(targetCheckpoint.latitude) : -6.817893;
                const refLng = targetCheckpoint ? Number(targetCheckpoint.longitude) : 107.587672;
                if (gpsSimulationMode === 'inside_post') {
                  return resolve({
                    latitude: refLat + 0.00008,
                    longitude: refLng + 0.00005,
                    accuracy: 12.5,
                  });
                }
                if (gpsSimulationMode === 'outside_post') {
                  return resolve({
                    latitude: refLat + 0.0028,
                    longitude: refLng + 0.0018,
                    accuracy: 15.0,
                  });
                }
                if (gpsSimulationMode === 'poor_accuracy') {
                  return resolve({
                    latitude: refLat,
                    longitude: refLng,
                    accuracy: 78.4,
                  });
                }
              }

              resolve({
                latitude: position.coords.latitude,
                longitude: position.coords.longitude,
                accuracy: position.coords.accuracy,
              });
            },
            (geoError) => {
              if (gpsSimulationMode !== 'real') {
                const refLat = targetCheckpoint ? Number(targetCheckpoint.latitude) : -6.817893;
                const refLng = targetCheckpoint ? Number(targetCheckpoint.longitude) : 107.587672;
                if (gpsSimulationMode === 'inside_post') {
                  return resolve({
                    latitude: refLat + 0.00008,
                    longitude: refLng + 0.00005,
                    accuracy: 12.5,
                  });
                }
                if (gpsSimulationMode === 'outside_post') {
                  return resolve({
                    latitude: refLat + 0.0028,
                    longitude: refLng + 0.0018,
                    accuracy: 15.0,
                  });
                }
                if (gpsSimulationMode === 'poor_accuracy') {
                  return resolve({
                    latitude: refLat,
                    longitude: refLng,
                    accuracy: 78.4,
                  });
                }
              }
              reject(
                new Error(
                  `Gagal membaca Web Geolocation API (${geoError.message}). Pastikan izin lokasi aktif atau gunakan Mode Simulasi Koordinat Pos untuk pengujian di PC.`
                )
              );
            },
            {
              enableHighAccuracy: true,
              timeout: 12000,
              maximumAge: 0,
            }
          );
        } else {
          reject(new Error('Peramban ini tidak mendukung Web Geolocation API.'));
        }
      });
    },
    [gpsSimulationMode]
  );

  // Fungsi Pengiriman Lokasi Berkala (UC-04: Periodic Polling tiap 60 detik)
  const executePeriodicPoll = useCallback(
    async (volunteerToPoll?: Volunteer | null) => {
      const vol = volunteerToPoll || activeVolunteerRef.current;
      if (!vol || pollingLockRef.current) return;

      pollingLockRef.current = true;
      setIsPollingLocation(true);
      const assignedCp = checkpoints.find((c) => c.id === vol.id_checkpoint) || null;

      try {
        const coords = await acquireGpsCoordinates(assignedCp);
        setCurrentAccuracyMeters(Number(coords.accuracy.toFixed(1)));

        if (assignedCp) {
          const dist = calculateHaversineDistance(
            coords.latitude,
            coords.longitude,
            Number(assignedCp.latitude),
            Number(assignedCp.longitude)
          );
          setCurrentDistanceMeters(Number(dist.toFixed(1)));
        }

        const res = await fetch(`${API_BASE_URL}/api/volunteers/poll`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id_volunteer: vol.id,
            latitude: coords.latitude,
            longitude: coords.longitude,
            accuracy_meter: coords.accuracy,
          }),
        });

        const data = await res.json();
        if (res.status === 404) {
          sessionStorage.removeItem('unai_active_volunteer');
          setActiveVolunteer(null);
          setPollNotice('Sesi relawan tidak ditemukan di server. Silakan lakukan Check-In ulang.');
          return;
        }
        if (data.success && data.volunteer) {
          setActiveVolunteer(data.volunteer);
          sessionStorage.setItem('unai_active_volunteer', JSON.stringify(data.volunteer));
          if (data.jarak_ke_pos_meter !== null && data.jarak_ke_pos_meter !== undefined) {
            setCurrentDistanceMeters(Number(data.jarak_ke_pos_meter));
          }
          setLastPollTime(new Date().toLocaleTimeString('id-ID'));
          setPollCountdown(60);
          setPollNotice(data.message || null);
        } else if (data.message) {
          setPollNotice(data.message);
        }
      } catch (err) {
        console.warn('[Periodic Poll 60s] Gagal mengambil lokasi:', (err as Error).message);
        setPollNotice(`Peringatan Polling: ${(err as Error).message}`);
      } finally {
        pollingLockRef.current = false;
        setIsPollingLocation(false);
      }
    },
    [checkpoints, acquireGpsCoordinates]
  );

  // Timer Hitung Mundur 60 Detik (Murni tanpa efek samping di dalam state updater)
  useEffect(() => {
    if (!activeVolunteer) return;

    requestScreenWakeLock();

    const countdownTimer = setInterval(() => {
      setPollCountdown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);

    return () => clearInterval(countdownTimer);
  }, [activeVolunteer, requestScreenWakeLock]);

  // Eksekusi Periodic Poll saat hitung mundur mencapai 0
  useEffect(() => {
    if (activeVolunteer && pollCountdown === 0) {
      setPollCountdown(60);
      executePeriodicPoll(activeVolunteer);
    }
  }, [activeVolunteer, pollCountdown, executePeriodicPoll]);

  // Integrasi Page Visibility API (Subbab 2.1):
  // Saat layar ponsel kembali aktif (visibilityState === 'visible'), langsung picu pengiriman lokasi berkala
  // dan aktifkan kembali Screen Wake Lock API.
  useEffect(() => {
    const handleVisibilityChange = () => {
      setVisibilityStatus(document.visibilityState);
      if (document.visibilityState === 'visible' && activeVolunteerRef.current) {
        requestScreenWakeLock();
        executePeriodicPoll(activeVolunteerRef.current);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [executePeriodicPoll, requestScreenWakeLock]);

  // Listener Real-Time Socket.IO (Terdaftar stabil satu kali tanpa duplikasi listener)
  useEffect(() => {
    const onConnect = () => {
      fetchInitData();
    };

    const onVolunteerUpdated = (updatedVol: Volunteer) => {
      const currentVol = activeVolunteerRef.current;
      if (currentVol && updatedVol.id === currentVol.id) {
        setActiveVolunteer(updatedVol);
        sessionStorage.setItem('unai_active_volunteer', JSON.stringify(updatedVol));
      }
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
      setIncidents((prev) => {
        const exists = prev.some((i) => i.id === newInc.id);
        if (exists) {
          return prev.map((i) => (i.id === newInc.id ? newInc : i));
        }
        return [newInc, ...prev];
      });
      setFocusedIncidentId((prev) => prev ?? newInc.id);
    };

    const onStatusUpdated = (updatedInc: Incident) => {
      setIncidents((prev) =>
        prev.map((inc) => (inc.id === updatedInc.id ? updatedInc : inc))
      );
      const currentVol = activeVolunteerRef.current;
      const latestId = myLatestIncidentIdRef.current;
      if (
        (currentVol && updatedInc.id_pelapor === currentVol.id) ||
        updatedInc.id === latestId
      ) {
        setStatusFeedbackMsg(
          `Status Laporan #${updatedInc.id} diperbarui secara real-time menjadi: ${updatedInc.status_insiden.toUpperCase()}${
            updatedInc.nama_penangani ? ` (oleh ${updatedInc.nama_penangani})` : ''
          }`
        );
      }
    };

    const onStatusUpdateRejected = (payload: { incident_id?: number; message: string }) => {
      window.alert(payload.message);
      setStatusFeedbackMsg(payload.message);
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

  // Handler Check-In Kehadiran (Ambil GPS) (UC-01, UC-02, UC-03)
  const handleCheckInSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (checkingInLockRef.current || isCheckingIn) return;
    setCheckinFeedback(null);

    const sanitizedName = namaRelawan
      .replace(/[<>"`]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 100);

    if (sanitizedName.length < 2 || !/[\p{L}\p{N}]/u.test(sanitizedName)) {
      window.alert('Nama Relawan wajib diisi minimal 2 karakter huruf/angka yang valid.');
      return;
    }

    const effectivePin = pinAcara.trim() || DEFAULT_UNIFORM_PIN;

    const targetCheckpoint =
      !isMobileRoleSelected && !isMarshalRoleSelected
        ? checkpoints.find((cp) => cp.id === Number(selectedCheckpointId)) || null
        : null;

    if (!isMobileRoleSelected && !isMarshalRoleSelected && !targetCheckpoint) {
      window.alert('Silakan pilih Titik Pos Tugas terlebih dahulu.');
      return;
    }

    checkingInLockRef.current = true;
    setIsCheckingIn(true);

    try {
      const coords = await acquireGpsCoordinates(targetCheckpoint);
      const clientAccuracy = Number(coords.accuracy.toFixed(1));

      let clientHaversineMeters: number | null = isMarshalRoleSelected ? 0 : null;
      if (targetCheckpoint) {
        clientHaversineMeters = Number(
          calculateHaversineDistance(
            coords.latitude,
            coords.longitude,
            Number(targetCheckpoint.latitude),
            Number(targetCheckpoint.longitude)
          ).toFixed(1)
        );
      }

      const response = await fetch(`${API_BASE_URL}/api/volunteers/checkin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nama_relawan: sanitizedName,
          role: selectedRole,
          id_checkpoint:
            isMobileRoleSelected || isMarshalRoleSelected ? null : Number(selectedCheckpointId),
          nama_pos_marshal: isMarshalRoleSelected ? namaPosMarshal.trim() || undefined : undefined,
          pin_acara: effectivePin,
          latitude: coords.latitude,
          longitude: coords.longitude,
          accuracy_meter: coords.accuracy,
          id_event: eventData?.id,
        }),
      });

      const result = await response.json();
      if (result.checkpoint) {
        setCheckpoints((prev) => {
          const exists = prev.some((cp) => cp.id === result.checkpoint.id);
          return exists
            ? prev.map((cp) => (cp.id === result.checkpoint.id ? result.checkpoint : cp))
            : [...prev, result.checkpoint];
        });
      }
      const reportedDist =
        result.jarak_ke_pos_meter !== undefined && result.jarak_ke_pos_meter !== null
          ? Number(result.jarak_ke_pos_meter)
          : clientHaversineMeters;

      if (!response.ok || !result.success) {
        const rejectSummary =
          reportedDist !== null
            ? `${result.message}\n\n• Jarak Haversine (d): ${reportedDist.toFixed(
                1
              )} meter\n• Akurasi Sensor (coords.accuracy): ${clientAccuracy.toFixed(1)} meter`
            : `${result.message}\n\n• Akurasi Sensor (coords.accuracy): ${clientAccuracy.toFixed(
                1
              )} meter`;

        setCheckinFeedback({
          type: 'error',
          title: 'Presensi Check-In Ditolak',
          message: result.message,
          distanceMeters: reportedDist,
          accuracyMeters: clientAccuracy,
        });
        window.alert(rejectSummary);
        return;
      }

      // Check-In Diterima
      const registeredVol: Volunteer = result.volunteer;
      setNamaRelawan(sanitizedName);
      setActiveVolunteer(registeredVol);
      sessionStorage.setItem('unai_active_volunteer', JSON.stringify(registeredVol));
      setCurrentDistanceMeters(reportedDist);
      setCurrentAccuracyMeters(clientAccuracy);
      setLastPollTime(new Date().toLocaleTimeString('id-ID'));
      setPollCountdown(60);

      await requestScreenWakeLock();

      const acceptSummary =
        reportedDist !== null
          ? `${result.message}\n\n• Jarak Haversine (d): ${reportedDist.toFixed(
              1
            )} meter\n• Akurasi Sensor (coords.accuracy): ${clientAccuracy.toFixed(1)} meter`
          : `${result.message}\n\n• Status: Active (Mobile)\n• Akurasi Sensor (coords.accuracy): ${clientAccuracy.toFixed(
              1
            )} meter`;

      setCheckinFeedback({
        type: 'success',
        title: 'Presensi Check-In Diterima',
        message: result.message,
        distanceMeters: reportedDist,
        accuracyMeters: clientAccuracy,
      });
      window.alert(acceptSummary);
    } catch (err) {
      const errMsg = (err as Error).message;
      setCheckinFeedback({
        type: 'error',
        title: 'Gagal Mengambil Koordinat GPS',
        message: errMsg,
      });
      window.alert(errMsg);
    } finally {
      checkingInLockRef.current = false;
      setIsCheckingIn(false);
    }
  };

  // Handler Pengiriman Laporan Darurat SOS (UC-05: Langkah 1–2 Sequence Diagram)
  const handleSendSosAlert = async () => {
    if (sendingSosLockRef.current || isSendingSos) return;
    if (!activeVolunteer) {
      window.alert('Silakan lakukan Check-In Kehadiran terlebih dahulu sebelum mengirim SOS.');
      return;
    }

    const sanitizedNote = catatanInsiden
      .replace(/[<>"`]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 500);

    sendingSosLockRef.current = true;
    setIsSendingSos(true);

    const sendViaHttpFallback = async (alertPayload: Record<string, unknown>) => {
      const res = await fetch(`${API_BASE_URL}/api/incidents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(alertPayload),
      });
      const data = await res.json();
      if (data.success && data.incident) {
        setMyLatestIncidentId(data.incident.id);
        setFocusedIncidentId(data.incident.id);
        setCatatanInsiden('');
        setStatusFeedbackMsg(
          `SOS Terkirim! ID Laporan #${data.incident.id} (${data.incident.kategori_insiden}) — ±${Number(
            data.incident.jarak_pos_meter
          ).toFixed(0)} m dari ${data.incident.nama_pos_terdekat}`
        );
      } else {
        window.alert(`Gagal mengirim SOS: ${data.message || 'Terjadi kesalahan.'}`);
      }
    };

    try {
      const assignedCp =
        checkpoints.find((cp) => cp.id === activeVolunteer.id_checkpoint) ||
        checkpoints[0] ||
        null;

      const coords = await acquireGpsCoordinates(assignedCp);
      const alertPayload = {
        kategori: selectedCategory,
        lat: coords.latitude,
        lng: coords.longitude,
        catatan: sanitizedNote || null,
        id_pelapor: activeVolunteer.id,
        id_event: activeVolunteer.id_event || eventData?.id,
        client_timestamp: Date.now(),
      };

      if (socket.connected) {
        socket.timeout(8000).emit(
          'send_alert',
          alertPayload,
          async (
            err: Error | null,
            ack?: { success: boolean; incident?: Incident; message?: string }
          ) => {
            try {
              if (err) {
                await sendViaHttpFallback(alertPayload);
                return;
              }
              if (ack && ack.success && ack.incident) {
                setMyLatestIncidentId(ack.incident.id);
                setFocusedIncidentId(ack.incident.id);
                setCatatanInsiden('');
                setStatusFeedbackMsg(
                  `SOS Terkirim! ID Laporan #${ack.incident.id} (${ack.incident.kategori_insiden}) — ±${Number(
                    ack.incident.jarak_pos_meter
                  ).toFixed(0)} m dari ${ack.incident.nama_pos_terdekat}`
                );
              } else if (ack && !ack.success) {
                window.alert(`Gagal mengirim SOS: ${ack.message}`);
              }
            } finally {
              sendingSosLockRef.current = false;
              setIsSendingSos(false);
            }
          }
        );
      } else {
        await sendViaHttpFallback(alertPayload);
        sendingSosLockRef.current = false;
        setIsSendingSos(false);
      }
    } catch (err) {
      sendingSosLockRef.current = false;
      setIsSendingSos(false);
      window.alert(`Gagal mengambil lokasi GPS untuk SOS: ${(err as Error).message}`);
    }
  };

  // Handler Pembaruan Status Lapangan (UC-06: Langkah 7 & Langkah 11 Sequence Diagram)
  const handleFieldStatusUpdate = async (incidentId: number, nextStatus: 'Handled' | 'Resolved') => {
    if (updatingStatusLockRef.current !== null || updatingIncidentId !== null) return;
    if (!activeVolunteer) {
      window.alert('Anda harus Check-In terlebih dahulu untuk memperbarui status penanganan.');
      return;
    }

    updatingStatusLockRef.current = incidentId;
    setUpdatingIncidentId(incidentId);

    const payload = {
      incident_id: incidentId,
      id_penangani: activeVolunteer.id,
      status: nextStatus,
      client_timestamp: Date.now(),
    };

    const updateViaHttpFallback = async () => {
      const res = await fetch(`${API_BASE_URL}/api/incidents/${incidentId}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok && data.message) {
        window.alert(data.message);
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
              window.alert(ack.message);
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

  // Laporan terbaru milik relawan yang sedang login
  const myLatestIncident = useMemo(() => {
    if (myLatestIncidentId) {
      const byId = incidents.find((i) => i.id === myLatestIncidentId);
      if (byId) return byId;
    }
    if (activeVolunteer) {
      return incidents.find((i) => i.id_pelapor === activeVolunteer.id) || null;
    }
    return null;
  }, [incidents, myLatestIncidentId, activeVolunteer]);

  // Insiden yang ditampilkan pada peta mini UC-06
  const focusedIncident = useMemo(() => {
    if (focusedIncidentId) {
      const found = incidents.find((i) => i.id === focusedIncidentId);
      if (found) return found;
    }
    return incidents[0] || null;
  }, [incidents, focusedIncidentId]);

  const dynamicRoutePositions = useMemo<[number, number][]>(() => {
    return buildOrderedRoutePolyline(
      checkpoints,
      activeVolunteer ? [activeVolunteer] : undefined
    );
  }, [checkpoints, activeVolunteer]);

  const marshalBluePositions = useMemo<[number, number][]>(() => {
    return buildMarshalBluePolyline(
      checkpoints,
      activeVolunteer ? [activeVolunteer] : undefined
    );
  }, [checkpoints, activeVolunteer]);

  const dynamicMapCenter = useMemo<[number, number]>(() => {
    if (!checkpoints || checkpoints.length === 0) {
      return [-6.814834, 107.582814];
    }
    const sumLat = checkpoints.reduce((acc, cp) => acc + Number(cp.latitude), 0);
    const sumLng = checkpoints.reduce((acc, cp) => acc + Number(cp.longitude), 0);
    return [sumLat / checkpoints.length, sumLng / checkpoints.length];
  }, [checkpoints]);

  // Badge Warna & Label Indikator Status Lokasi (Kontras tinggi untuk Dark & Light Mode)
  const getLocationBadgeProps = () => {
    if (!activeVolunteer) {
      return {
        label: 'BELUM CHECK-IN (MENUNGGU PRESENSI)',
        bgClass: isDark
          ? 'bg-slate-800 border-slate-600 text-slate-200'
          : 'bg-slate-200 border-slate-400 text-slate-800',
        dotClass: 'bg-slate-500',
      };
    }
    const status = activeVolunteer.status_lokasi;
    if (status === 'Active') {
      return {
        label: 'STATUS: ACTIVE (<= 100m Pos / <= 50m Marshal)',
        bgClass: isDark
          ? 'bg-emerald-950/90 border-emerald-500 text-emerald-300'
          : 'bg-emerald-100 border-emerald-600 text-emerald-900',
        dotClass: 'bg-emerald-500 animate-pulse',
      };
    }
    if (status === 'Active (Mobile)') {
      return {
        label: 'STATUS: ACTIVE (MOBILE)',
        bgClass: isDark
          ? 'bg-blue-950/90 border-blue-500 text-blue-300'
          : 'bg-blue-100 border-blue-600 text-blue-900',
        dotClass: 'bg-blue-500 animate-pulse',
      };
    }
    if (status === 'Out of Area') {
      return {
        label: 'STATUS: OUT OF AREA',
        bgClass: isDark
          ? 'bg-orange-950/90 border-orange-500 text-orange-300'
          : 'bg-orange-100 border-orange-600 text-orange-900',
        dotClass: 'bg-orange-500 animate-ping',
      };
    }
    return {
      label: 'STATUS: UNKNOWN (> 180s)',
      bgClass: isDark
        ? 'bg-slate-800/95 border-slate-500 text-slate-300'
        : 'bg-slate-200 border-slate-500 text-slate-800',
      dotClass: 'bg-slate-500',
    };
  };

  const badgeProps = getLocationBadgeProps();

  // Kelas permukaan responsif berdasarkan Tema (Dark + OLED Low-Power vs Dark Standar vs Light Mode)
  const pageBgClass = isDark
    ? lowPowerMode
      ? 'bg-black text-slate-100'
      : 'bg-slate-950 text-slate-100'
    : 'bg-slate-100 text-slate-900';

  const headerBgClass = isDark
    ? lowPowerMode
      ? 'bg-zinc-950 border-zinc-800'
      : 'bg-slate-900 border-slate-800'
    : 'bg-white border-slate-200 shadow-sm';

  const cardBgClass = isDark
    ? lowPowerMode
      ? 'bg-zinc-950 border-zinc-800'
      : 'bg-slate-900 border-slate-800'
    : 'bg-white border-slate-200 shadow-sm';

  const subCardBgClass = isDark
    ? 'bg-slate-900/90 border-slate-800'
    : 'bg-slate-50 border-slate-200';

  const inputBgClass = isDark
    ? 'bg-slate-900 border-slate-700 text-white placeholder-slate-500 focus:border-emerald-500'
    : 'bg-white border-slate-300 text-slate-900 placeholder-slate-400 focus:border-emerald-600';

  const headingTextClass = isDark ? 'text-white' : 'text-slate-900';
  const labelTextClass = isDark ? 'text-slate-300' : 'text-slate-700';
  const mutedTextClass = isDark ? 'text-slate-400' : 'text-slate-600';
  const dividerClass = isDark ? 'border-slate-800' : 'border-slate-200';

  return (
    <div className={`min-h-screen overflow-x-hidden transition-colors duration-200 ${pageBgClass}`}>
      {/* Top Bar Navigasi & Switcher Peran Ganda (Pacer/Relawan <-> Koordinator) */}
      <header className={`border-b px-3 sm:px-4 py-2.5 sticky top-0 z-30 backdrop-blur ${headerBgClass}`}>
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                className={`w-9 h-9 sm:w-10 sm:h-10 shrink-0 rounded-lg border flex items-center justify-center font-bold text-sm ${
                  isDark
                    ? 'bg-emerald-600/20 border-emerald-500/40 text-emerald-400'
                    : 'bg-emerald-100 border-emerald-300 text-emerald-700'
                }`}
              >
                FR
              </div>
              <div className="min-w-0">
                <h1 className={`text-sm sm:text-lg font-bold tracking-tight truncate ${headingTextClass}`}>
                  Portal Relawan — {eventData?.nama_event || 'UNAI Fun Run 2026'}
                </h1>
                <p className={`text-[11px] sm:text-xs truncate ${mutedTextClass}`}>
                  Geofencing, Periodic Polling 60s &amp; Real-Time SOS
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between sm:justify-end gap-1.5 sm:gap-2">
            {/* Tombol Navigasi Cepat Peran Ganda (Relawan / Pacer <-> Koordinator) */}
            <div
              className={`inline-flex rounded-lg p-0.5 border text-xs font-bold ${
                isDark ? 'bg-slate-900 border-slate-700' : 'bg-slate-100 border-slate-300'
              }`}
            >
              <Link
                to="/relawan"
                className="px-2.5 py-1 rounded-md bg-emerald-600 text-white shadow-sm"
              >
                Portal Relawan
              </Link>
              <Link
                to="/dashboard"
                className={`px-2.5 py-1 rounded-md transition ${
                  isDark
                    ? 'text-indigo-300 hover:bg-slate-800'
                    : 'text-indigo-700 hover:bg-white'
                }`}
              >
                Dashboard Koordinator
              </Link>
            </div>

            <div className="flex items-center gap-1.5">
              {/* Tombol Toggle Dark / Light Mode (Tersimpan di localStorage) */}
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
                <span className="hidden xs:inline">{isDark ? 'Light' : 'Dark'}</span>
              </button>

              {/* Tombol Toggle Low-Power Dark Display (Screen Wake Lock API UI) */}
              <button
                type="button"
                onClick={() => {
                  if (!isDark) {
                    setTheme('dark');
                    setLowPowerMode(true);
                  } else {
                    setLowPowerMode((prev) => !prev);
                  }
                  requestScreenWakeLock();
                }}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border flex items-center gap-1 transition ${
                  isDark && lowPowerMode
                    ? 'bg-zinc-900 border-emerald-500/60 text-emerald-300'
                    : isDark
                    ? 'bg-slate-800 border-slate-700 text-slate-300'
                    : 'bg-emerald-50 border-emerald-300 text-emerald-800'
                }`}
                title="Mode Layar Gelap Hemat Daya (OLED Low-Power Dark Display) & Screen Wake Lock"
              >
                <BatteryCharging className="w-3.5 h-3.5" />
                <span>OLED: {isDark && lowPowerMode ? 'ON' : 'OFF'}</span>
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content Grid: Persis Tata Letak Wireframe Gambar 5 (Panel Kiri & Panel Kanan) */}
      <main className="max-w-7xl mx-auto p-4 md:p-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* ===================================================================
            PANEL KIRI: FORM SELF-ONBOARDING & CHECK-IN (UC-01, UC-02, UC-03)
        =================================================================== */}
        <section
          className={`lg:col-span-5 rounded-xl border p-5 flex flex-col justify-between ${cardBgClass}`}
        >
          <div>
            <div className={`flex items-center justify-between border-b pb-3 mb-4 ${dividerClass}`}>
              <div>
                <span
                  className={`text-[11px] uppercase tracking-wider font-semibold ${
                    isDark ? 'text-emerald-400' : 'text-emerald-700'
                  }`}
                >
                  UC-01 &bull; UC-02 &bull; UC-03
                </span>
                <h2 className={`text-base font-bold mt-0.5 ${headingTextClass}`}>
                  Form Self-Onboarding &amp; Check-In
                </h2>
              </div>
              <UserCheck
                className={`w-5 h-5 ${isDark ? 'text-emerald-400' : 'text-emerald-600'}`}
              />
            </div>

            <form onSubmit={handleCheckInSubmit} className="space-y-4">
              {/* 1. Input Nama Relawan */}
              <div>
                <label className={`block text-xs font-semibold mb-1.5 ${labelTextClass}`}>
                  Nama Relawan
                </label>
                <input
                  type="text"
                  value={namaRelawan}
                  onChange={(e) => setNamaRelawan(e.target.value)}
                  placeholder="Masukkan nama lengkap Anda"
                  className={`w-full rounded-lg border px-3.5 py-2.5 text-sm focus:outline-none ${inputBgClass}`}
                  required
                />
              </div>

              {/* 2. Dropdown Kategori Peran */}
              <div>
                <label className={`block text-xs font-semibold mb-1.5 ${labelTextClass}`}>
                  Kategori Peran Tugas
                </label>
                <select
                  value={selectedRole}
                  onChange={(e) => setSelectedRole(e.target.value as VolunteerRole)}
                  className={`w-full rounded-lg border px-3.5 py-2.5 text-sm focus:outline-none ${inputBgClass}`}
                >
                  {ALL_ROLES.map((role) => (
                    <option key={role} value={role}>
                      {role}{' '}
                      {role === 'Water Station' || role === 'Medis Pos'
                        ? '(Pos Utama - Radius Check-In <= 50m)'
                        : role === 'Marshal'
                        ? '(Tetapkan Titik Pos Sendiri via GPS Saat Check-In)'
                        : '(Relawan Bergerak / Mobile)'}
                    </option>
                  ))}
                </select>
              </div>

              {/* 3. Titik Pos Tugas (Dinamis untuk Marshal, Dropdown 3 Pos Utama untuk WS/Medis Pos, Disabled untuk Mobile) */}
              <div>
                <label className={`block text-xs font-semibold mb-1.5 ${labelTextClass}`}>
                  {isMarshalRoleSelected
                    ? 'Nama / Label Titik Pos Marshal (Dibuat dari GPS Anda Saat Ini)'
                    : 'Titik Pos Tugas'}
                </label>
                {isMarshalRoleSelected ? (
                  <>
                    <input
                      type="text"
                      value={namaPosMarshal}
                      onChange={(e) => setNamaPosMarshal(e.target.value)}
                      placeholder={
                        namaRelawan.trim()
                          ? `Otomatis: Pos Marshal - ${namaRelawan.trim()} (Atau ketik nama simpang)`
                          : 'Contoh: Simpang Gerbang Barat (Opsional, otomatis jika kosong)'
                      }
                      className={`w-full rounded-lg border px-3.5 py-2.5 text-sm focus:outline-none ${inputBgClass}`}
                    />
                    <p
                      className={`text-[11px] mt-1.5 rounded-lg border px-2.5 py-1.5 ${
                        isDark
                          ? 'bg-blue-950/50 border-blue-700/50 text-blue-200'
                          : 'bg-blue-50 border-blue-200 text-blue-800'
                      }`}
                    >
                      Titik pos Marshal Anda akan <strong>otomatis dibuat pada koordinat GPS Anda saat menekan tombol Check-In</strong> dan langsung muncul di peta Dashboard Koordinator (Radius Check-In 100 m / Pemantauan 300 m).
                    </p>
                  </>
                ) : (
                  <>
                    <select
                      value={isMobileRoleSelected ? '' : selectedCheckpointId}
                      onChange={(e) =>
                        setSelectedCheckpointId(e.target.value ? Number(e.target.value) : '')
                      }
                      disabled={isMobileRoleSelected}
                      className={`w-full rounded-lg border px-3.5 py-2.5 text-sm focus:outline-none ${
                        isMobileRoleSelected
                          ? isDark
                            ? 'bg-slate-900/40 border-slate-800 text-slate-500 cursor-not-allowed'
                            : 'bg-slate-100 border-slate-300 text-slate-400 cursor-not-allowed'
                          : inputBgClass
                      }`}
                    >
                      {isMobileRoleSelected ? (
                        <option value="">
                          Tidak memerlukan pos statis (Relawan Bergerak: {selectedRole})
                        </option>
                      ) : (
                        filteredCheckpoints.map((cp) => (
                          <option key={cp.id} value={cp.id}>
                            {cp.nama_pos} — Radius Check-In &le; {cp.radius_checkin}m / Pantau &le;{' '}
                            {cp.radius_monitoring}m
                          </option>
                        ))
                      )}
                    </select>
                    <p className={`text-[11px] mt-1 ${mutedTextClass}`}>
                      {selectedRole === 'Water Station' || selectedRole === 'Medis Pos'
                        ? 'Menampilkan 3 Pos Utama (Water Station & Medis Pos: Check-In <= 50 m).'
                        : 'Peran bergerak langsung mengaktifkan status Active (Mobile) tanpa batas radius pos statis.'}
                    </p>
                  </>
                )}
              </div>

              {/* 4. Input Kode PIN Acara (6 Digit - Terisi Otomatis '202601') */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className={`block text-xs font-semibold ${labelTextClass}`}>
                    Kode PIN Acara (6 Digit)
                  </label>
                  <span
                    className={`text-[10px] font-semibold px-2 py-0.5 rounded ${
                      isDark
                        ? 'bg-emerald-950 text-emerald-300 border border-emerald-700/50'
                        : 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                    }`}
                  >
                    Auto-Fill PIN Seragam: 202601
                  </span>
                </div>
                <input
                  type="text"
                  maxLength={6}
                  value={pinAcara}
                  onChange={(e) => setPinAcara(e.target.value)}
                  placeholder="202601"
                  className={`w-full rounded-lg border px-3.5 py-2.5 text-sm font-mono tracking-widest focus:outline-none ${inputBgClass}`}
                  required
                />
              </div>

              {/* Opsi Bantu Simulasi Sensor GPS untuk Pengujian di PC/Laptop */}
              <div className={`rounded-lg border p-3 ${subCardBgClass}`}>
                <label
                  className={`block text-[11px] font-semibold mb-1 ${
                    isDark ? 'text-amber-400' : 'text-amber-700'
                  }`}
                >
                  Mode Pembacaan Sensor GPS (`navigator.geolocation`)
                </label>
                <select
                  value={gpsSimulationMode}
                  onChange={(e) =>
                    setGpsSimulationMode(
                      e.target.value as 'real' | 'inside_post' | 'outside_post' | 'poor_accuracy'
                    )
                  }
                  className={`w-full rounded border px-2.5 py-1.5 text-xs ${inputBgClass}`}
                >
                  <option value="real">
                    Sensor GPS Asli Perangkat (enableHighAccuracy: true)
                  </option>
                  <option value="inside_post">
                    Simulasi Di Dalam Radius Pos (&plusmn;10 m, Akurasi 12.5 m &rarr; Diterima)
                  </option>
                  <option value="outside_post">
                    Simulasi Di Luar Radius Pos (&plusmn;180 m, Akurasi 15.0 m &rarr; Ditolak / Out of Area)
                  </option>
                  <option value="poor_accuracy">
                    Simulasi Galat Sensor Tinggi (Akurasi 78.4 m &gt; 50 m &rarr; Ditolak / Diabaikan)
                  </option>
                </select>
              </div>

              {/* 5. Tombol Check-In Kehadiran (Ambil GPS) */}
              <button
                type="submit"
                disabled={isCheckingIn}
                className="w-full rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:bg-emerald-800 text-white font-bold py-3 px-4 text-sm shadow-lg shadow-emerald-950/30 flex items-center justify-center gap-2 transition"
              >
                <Navigation className="w-4 h-4" />
                <span>
                  {isCheckingIn
                    ? 'Mengambil Koordinat GPS & Memvalidasi Geofencing...'
                    : 'Check-In Kehadiran (Ambil GPS)'}
                </span>
              </button>
            </form>

            {/* Kotak Alert Detail Jarak Haversine & coords.accuracy */}
            {checkinFeedback && (
              <div
                className={`mt-4 rounded-xl border p-3.5 text-xs ${
                  checkinFeedback.type === 'success'
                    ? isDark
                      ? 'bg-emerald-950/60 border-emerald-500/60 text-emerald-200'
                      : 'bg-emerald-50 border-emerald-500 text-emerald-900'
                    : isDark
                    ? 'bg-red-950/60 border-red-500/60 text-red-200'
                    : 'bg-red-50 border-red-500 text-red-900'
                }`}
              >
                <div className="font-bold text-sm mb-1 flex items-center gap-1.5">
                  {checkinFeedback.type === 'success' ? (
                    <CheckCircle2
                      className={`w-4 h-4 shrink-0 ${
                        isDark ? 'text-emerald-400' : 'text-emerald-600'
                      }`}
                    />
                  ) : (
                    <AlertTriangle
                      className={`w-4 h-4 shrink-0 ${
                        isDark ? 'text-red-400' : 'text-red-600'
                      }`}
                    />
                  )}
                  <span>{checkinFeedback.title}</span>
                </div>
                <p className="leading-relaxed mb-2">{checkinFeedback.message}</p>
                <div
                  className={`grid grid-cols-2 gap-2 pt-2 border-t font-mono text-[11px] ${
                    isDark ? 'border-white/10' : 'border-slate-300'
                  }`}
                >
                  <div>
                    <span className={`block ${mutedTextClass}`}>Jarak Haversine (d):</span>
                    <strong className={headingTextClass}>
                      {checkinFeedback.distanceMeters !== null &&
                      checkinFeedback.distanceMeters !== undefined
                        ? `${checkinFeedback.distanceMeters.toFixed(1)} meter`
                        : 'Mobile (Tanpa Pos Statis)'}
                    </strong>
                  </div>
                  <div>
                    <span className={`block ${mutedTextClass}`}>coords.accuracy:</span>
                    <strong className={headingTextClass}>
                      {checkinFeedback.accuracyMeters !== null &&
                      checkinFeedback.accuracyMeters !== undefined
                        ? `±${checkinFeedback.accuracyMeters.toFixed(1)} meter`
                        : '-'}
                    </strong>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Info Sesi Relawan Aktif */}
          {activeVolunteer && (
            <div className={`mt-5 pt-4 border-t text-xs space-y-1.5 ${dividerClass}`}>
              <div className="flex items-center justify-between">
                <span className={mutedTextClass}>Relawan Aktif:</span>
                <strong className={headingTextClass}>
                  {activeVolunteer.nama_relawan} (#{activeVolunteer.id})
                </strong>
              </div>
              <div className="flex items-center justify-between">
                <span className={mutedTextClass}>Peran &amp; Pos Tugas:</span>
                <span
                  className={`font-medium ${
                    isDark ? 'text-emerald-300' : 'text-emerald-700'
                  }`}
                >
                  {activeVolunteer.role}{' '}
                  {activeVolunteer.nama_pos ? `— ${activeVolunteer.nama_pos}` : '(Mobile)'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className={mutedTextClass}>Waktu Check-In:</span>
                <span className="font-mono">
                  {activeVolunteer.check_in_time
                    ? new Date(activeVolunteer.check_in_time).toLocaleTimeString('id-ID')
                    : '-'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  sessionStorage.removeItem('unai_active_volunteer');
                  setActiveVolunteer(null);
                  setCheckinFeedback(null);
                  setPinAcara(DEFAULT_UNIFORM_PIN);
                  releaseScreenWakeLock();
                }}
                className={`w-full mt-2 py-1.5 rounded border text-xs font-medium transition ${
                  isDark
                    ? 'border-slate-700 hover:bg-slate-800 text-slate-300'
                    : 'border-slate-300 hover:bg-slate-100 text-slate-700'
                }`}
              >
                Ganti Akun / Check-In Relawan Lain
              </button>
            </div>
          )}
        </section>

        {/* ===================================================================
            PANEL KANAN: PANEL AKTIF PERIODIC POLLING & SOS (UC-04, UC-05, UC-06)
        =================================================================== */}
        <section className="lg:col-span-7 space-y-5">
          {/* 1. BADGE INDIKATOR BESAR STATUS LOKASI & PERIODIC POLLING (UC-04) */}
          <div className={`rounded-xl border p-5 ${cardBgClass}`}>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <span
                className={`text-[11px] uppercase tracking-wider font-semibold ${
                  isDark ? 'text-emerald-400' : 'text-emerald-700'
                }`}
              >
                Panel Aktif Periodic Polling &amp; SOS (UC-04 &bull; UC-05)
              </span>
              <div className={`flex items-center gap-2 text-[11px] ${mutedTextClass}`}>
                <span className="flex items-center gap-1">
                  <Smartphone
                    className={`w-3.5 h-3.5 ${
                      isDark ? 'text-emerald-400' : 'text-emerald-600'
                    }`}
                  />
                  WakeLock:{' '}
                  <strong className={headingTextClass}>
                    {wakeLockActive ? 'Aktif' : 'Siaga'}
                  </strong>
                </span>
                <span>&bull;</span>
                <span className="flex items-center gap-1">
                  <Eye
                    className={`w-3.5 h-3.5 ${isDark ? 'text-blue-400' : 'text-blue-600'}`}
                  />
                  Layar: <strong className={headingTextClass}>{visibilityStatus}</strong>
                </span>
              </div>
            </div>

            {/* Badge Status Besar */}
            <div
              className={`rounded-xl border-2 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 ${badgeProps.bgClass}`}
            >
              <div className="flex items-center gap-3">
                <span className={`w-3.5 h-3.5 rounded-full shrink-0 ${badgeProps.dotClass}`} />
                <span className="font-extrabold text-sm md:text-base tracking-wide">
                  {badgeProps.label}
                </span>
              </div>

              {activeVolunteer && (
                <button
                  type="button"
                  disabled={isPollingLocation}
                  onClick={() => executePeriodicPoll(activeVolunteer)}
                  className={`px-2.5 py-1 rounded text-xs font-semibold flex items-center gap-1 transition disabled:opacity-50 ${
                    isDark
                      ? 'bg-white/10 hover:bg-white/20 text-white'
                      : 'bg-slate-900/10 hover:bg-slate-900/20 text-slate-900'
                  }`}
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isPollingLocation ? 'animate-spin' : ''}`} />
                  <span>{isPollingLocation ? 'Mengirim...' : 'Kirim Lokasi Sekarang'}</span>
                </button>
              )}
            </div>

            {/* Baris Metrik Jarak Haversine, coords.accuracy, dan Hitung Mundur Periodic Polling */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-3 text-xs">
              <div className={`rounded-lg border p-3 ${subCardBgClass}`}>
                <span className={`block text-[11px] ${mutedTextClass}`}>
                  Jarak Haversine Saat Ini (d)
                </span>
                <strong className={`text-sm font-mono ${headingTextClass}`}>
                  {currentDistanceMeters !== null
                    ? `${currentDistanceMeters.toFixed(1)} m`
                    : activeVolunteer?.status_lokasi === 'Active (Mobile)'
                    ? 'Mobile (Dinamis)'
                    : '-'}
                </strong>
              </div>
              <div className={`rounded-lg border p-3 ${subCardBgClass}`}>
                <span className={`block text-[11px] ${mutedTextClass}`}>
                  Akurasi Sensor (coords.accuracy)
                </span>
                <strong className={`text-sm font-mono ${headingTextClass}`}>
                  {currentAccuracyMeters !== null ? `±${currentAccuracyMeters.toFixed(1)} m` : '-'}
                </strong>
              </div>
              <div className={`rounded-lg border p-3 ${subCardBgClass}`}>
                <span className={`block text-[11px] ${mutedTextClass}`}>
                  Siklus Polling Berikutnya
                </span>
                <strong
                  className={`text-sm font-mono ${
                    isDark ? 'text-emerald-400' : 'text-emerald-700'
                  }`}
                >
                  {activeVolunteer ? `${pollCountdown} detik` : 'Menunggu Check-In'}
                </strong>
              </div>
            </div>

            <div
              className={`mt-2.5 flex flex-wrap items-center justify-between text-[11px] gap-2 ${mutedTextClass}`}
            >
              <span>
                Periodic Polling: Tiap 60 detik (Timeout &gt; 180s = Unknown | Filter Akurasi &le; 50m)
              </span>
              {lastPollTime && <span>Update Terakhir: {lastPollTime}</span>}
            </div>

            {pollNotice && (
              <p
                className={`mt-2 text-[11px] border rounded px-2.5 py-1 ${
                  isDark
                    ? 'text-amber-300 bg-amber-950/40 border-amber-800/50'
                    : 'text-amber-900 bg-amber-50 border-amber-300'
                }`}
              >
                {pollNotice}
              </p>
            )}
          </div>

          {/* 2. FORM KIRIM LAPORAN INCIDENT ALERT (SOS & GPS) (UC-05) */}
          <div className={`rounded-xl border p-5 ${cardBgClass}`}>
            <div className="flex items-center justify-between mb-3">
              <div>
                <span
                  className={`text-[11px] uppercase tracking-wider font-semibold ${
                    isDark ? 'text-red-400' : 'text-red-600'
                  }`}
                >
                  UC-05 &bull; Real-Time Incident Alert
                </span>
                <h3 className={`text-base font-bold ${headingTextClass}`}>
                  Kirim Laporan Incident Alert (SOS &amp; GPS)
                </h3>
              </div>
              <ShieldAlert className="w-5 h-5 text-red-500" />
            </div>

            {/* 4 Tombol Pilihan Kategori Insiden */}
            <label className={`block text-xs font-semibold mb-2 ${labelTextClass}`}>
              Pilih Kategori Insiden:
            </label>
            <div className="grid grid-cols-2 gap-2.5 mb-4">
              {INCIDENT_CATEGORIES.map((kategori) => {
                const isSelected = selectedCategory === kategori;
                return (
                  <button
                    key={kategori}
                    type="button"
                    onClick={() => setSelectedCategory(kategori)}
                    className={`p-3 rounded-xl border text-left text-xs font-bold transition flex items-center justify-between ${
                      isSelected
                        ? isDark
                          ? 'bg-red-950/80 border-red-500 text-red-200 ring-2 ring-red-500/30'
                          : 'bg-red-50 border-red-600 text-red-900 ring-2 ring-red-500/20'
                        : isDark
                        ? 'bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-700'
                        : 'bg-slate-50 border-slate-300 text-slate-700 hover:border-slate-400'
                    }`}
                  >
                    <span>{kategori}</span>
                    <span
                      className={`w-2.5 h-2.5 rounded-full ${
                        isSelected ? 'bg-red-500' : isDark ? 'bg-slate-700' : 'bg-slate-300'
                      }`}
                    />
                  </button>
                );
              })}
            </div>

            {/* Input Catatan Insiden */}
            <div className="mb-4">
              <label className={`block text-xs font-semibold mb-1.5 ${labelTextClass}`}>
                Catatan Insiden (Opsional)
              </label>
              <input
                type="text"
                value={catatanInsiden}
                onChange={(e) => setCatatanInsiden(e.target.value)}
                placeholder="Tulis catatan insiden..."
                className={`w-full rounded-lg border px-3.5 py-2.5 text-sm focus:outline-none ${inputBgClass}`}
              />
            </div>

            {/* Tombol Merah Mencolok KIRIM INCIDENT ALERT (SOS) */}
            <button
              type="button"
              disabled={isSendingSos}
              onClick={handleSendSosAlert}
              className="w-full rounded-xl bg-red-600 hover:bg-red-500 disabled:bg-red-900 text-white font-extrabold py-3.5 px-4 text-sm tracking-wide shadow-lg shadow-red-950/40 flex items-center justify-center gap-2 transition"
            >
              <Send className="w-4 h-4" />
              <span>
                {isSendingSos
                  ? 'MENGAMBIL KOORDINAT GPS & MENGIRIM SOS...'
                  : 'KIRIM INCIDENT ALERT (SOS)'}
              </span>
            </button>

            {/* Kotak Status Real-Time di Bawah Tombol SOS */}
            <div className={`mt-4 rounded-xl border px-4 py-3 text-xs ${subCardBgClass}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className={`font-semibold ${labelTextClass}`}>
                  Status Laporan Anda:{' '}
                  {myLatestIncident ? (
                    <strong
                      className={
                        myLatestIncident.status_insiden === 'New'
                          ? isDark
                            ? 'text-red-400'
                            : 'text-red-600'
                          : myLatestIncident.status_insiden === 'Handled'
                          ? isDark
                            ? 'text-amber-400'
                            : 'text-amber-700'
                          : isDark
                          ? 'text-emerald-400'
                          : 'text-emerald-700'
                      }
                    >
                      {myLatestIncident.status_insiden === 'New' && 'NEW'}
                      {myLatestIncident.status_insiden === 'Handled' &&
                        `HANDLED oleh ${myLatestIncident.nama_penangani || 'Petugas'}`}
                      {myLatestIncident.status_insiden === 'Resolved' && 'RESOLVED'}
                    </strong>
                  ) : (
                    <strong className={mutedTextClass}>NEW / HANDLED / RESOLVED</strong>
                  )}{' '}
                  <span className={mutedTextClass}>(Real-Time via Socket.IO)</span>
                </span>

                {myLatestIncident && (
                  <span className={`font-mono text-[11px] ${mutedTextClass}`}>
                    #{myLatestIncident.id} &bull; &plusmn;
                    {Number(myLatestIncident.jarak_pos_meter).toFixed(0)} m dari{' '}
                    {myLatestIncident.nama_pos_terdekat}
                  </span>
                )}
              </div>
              {statusFeedbackMsg && (
                <p
                  className={`mt-1.5 text-[11px] font-medium ${
                    isDark ? 'text-emerald-300' : 'text-emerald-700'
                  }`}
                >
                  {statusFeedbackMsg}
                </p>
              )}
            </div>
          </div>

          {/* 3. SEKSI LIHAT TITIK INSIDEN & PERBARUI STATUS LAPANGAN (UC-06) */}
          <div className={`rounded-xl border p-5 ${cardBgClass}`}>
            <div className="flex items-center justify-between mb-3">
              <div>
                <span
                  className={`text-[11px] uppercase tracking-wider font-semibold ${
                    isDark ? 'text-amber-400' : 'text-amber-700'
                  }`}
                >
                  UC-06 &bull; Respons Petugas Lapangan &amp; Medis
                </span>
                <h3 className={`text-base font-bold ${headingTextClass}`}>
                  Lihat Titik Insiden &amp; Perbarui Status Lapangan
                </h3>
              </div>
              <Activity
                className={`w-5 h-5 ${isDark ? 'text-amber-400' : 'text-amber-600'}`}
              />
            </div>

            {/* Peta Mini Lokasi Insiden & Patokan Pos Terdekat */}
            <div
              className={`h-56 w-full rounded-xl overflow-hidden border mb-4 relative z-0 ${dividerClass}`}
            >
              <MapContainer
                center={
                  focusedIncident
                    ? [Number(focusedIncident.incident_lat), Number(focusedIncident.incident_lng)]
                    : dynamicMapCenter
                }
                zoom={15}
                style={{ height: '100%', width: '100%' }}
              >
                <TileLayer
                  attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
                  url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                />
                <MiniMapBoundsUpdater checkpoints={checkpoints} />
                {dynamicRoutePositions.length > 1 && (
                  <Polyline
                    positions={dynamicRoutePositions}
                    pathOptions={{
                      color: '#6366f1',
                      weight: 3,
                      opacity: 0.8,
                      dashArray: '6, 6',
                    }}
                  />
                )}
                {marshalBluePositions.length > 1 && (
                  <Polyline
                    positions={marshalBluePositions}
                    pathOptions={{
                      color: '#3b82f6',
                      weight: 2.5,
                      opacity: 0.9,
                      dashArray: '4, 5',
                    }}
                  />
                )}
                {checkpoints.map((cp) => {
                  const lowerName = cp.nama_pos.toLowerCase();
                  const isMainPost =
                    lowerName.startsWith('pos 1') ||
                    lowerName.startsWith('pos 2') ||
                    lowerName.startsWith('pos 3');
                  return (
                    <React.Fragment key={cp.id}>
                      <Marker
                        position={[Number(cp.latitude), Number(cp.longitude)]}
                        icon={isMainPost ? checkpointPinIcon : createMiniMapMarshalIcon(cp.nama_pos)}
                      >
                        <Popup>
                          <strong>{cp.nama_pos}</strong>
                          <br />
                          Radius Check-In: {cp.radius_checkin}m / Pantau: {cp.radius_monitoring}m
                        </Popup>
                      </Marker>
                      <Circle
                        center={[Number(cp.latitude), Number(cp.longitude)]}
                        radius={cp.radius_monitoring}
                        pathOptions={{
                          color: isMainPost ? '#10b981' : '#3b82f6',
                          fillOpacity: 0.08,
                          weight: 1,
                        }}
                      />
                    </React.Fragment>
                  );
                })}
                {incidents.map((inc) => (
                  <Marker
                    key={inc.id}
                    position={[Number(inc.incident_lat), Number(inc.incident_lng)]}
                    icon={incidentPinIcon}
                  >
                    <Popup>
                      <div className="text-xs">
                        <strong>
                          #{inc.id} - {inc.kategori_insiden}
                        </strong>
                        <br />
                        Patokan: &plusmn;{Number(inc.jarak_pos_meter).toFixed(0)} m dari{' '}
                        {inc.nama_pos_terdekat}
                        <br />
                        Status: <strong>{inc.status_insiden}</strong>
                      </div>
                    </Popup>
                  </Marker>
                ))}
              </MapContainer>
            </div>

            {/* Daftar Insiden Aktif Beserta Patokan Jarak Pos Terdekat & Tombol Tangani / Selesai */}
            {incidents.length === 0 ? (
              <div
                className={`rounded-lg border p-4 text-center text-xs ${subCardBgClass} ${mutedTextClass}`}
              >
                Belum ada laporan insiden darurat yang masuk.
              </div>
            ) : (
              <div className="space-y-3 max-h-80 overflow-y-auto pr-1">
                {incidents.map((inc) => {
                  const isLockedByOther =
                    inc.id_penangani !== null &&
                    activeVolunteer &&
                    inc.id_penangani !== activeVolunteer.id;

                  return (
                    <div
                      key={inc.id}
                      onClick={() => setFocusedIncidentId(inc.id)}
                      className={`rounded-xl border p-3.5 text-xs transition cursor-pointer ${
                        inc.status_insiden === 'New'
                          ? isDark
                            ? 'bg-red-950/30 border-red-500/50'
                            : 'bg-red-50 border-red-300'
                          : inc.status_insiden === 'Handled'
                          ? isDark
                            ? 'bg-amber-950/30 border-amber-500/50'
                            : 'bg-amber-50 border-amber-300'
                          : subCardBgClass
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                        <div className="flex items-center gap-2">
                          <span className={`font-mono font-bold ${headingTextClass}`}>
                            #{inc.id}
                          </span>
                          <span className={`font-bold text-sm ${headingTextClass}`}>
                            {inc.kategori_insiden}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                              inc.status_insiden === 'New'
                                ? 'bg-red-600 text-white'
                                : inc.status_insiden === 'Handled'
                                ? 'bg-amber-500 text-slate-950'
                                : 'bg-emerald-600 text-white'
                            }`}
                          >
                            {inc.status_insiden}
                          </span>
                        </div>
                        <span
                          className={`text-[11px] font-mono flex items-center gap-1 ${mutedTextClass}`}
                        >
                          <Clock className="w-3 h-3" />
                          {new Date(inc.created_at).toLocaleTimeString('id-ID')}
                        </span>
                      </div>

                      <div
                        className={`font-semibold mb-1 flex items-center gap-1 ${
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

                      <div
                        className={`flex flex-wrap items-center justify-between gap-2 text-[11px] mb-2.5 ${mutedTextClass}`}
                      >
                        <span>
                          Pelapor:{' '}
                          <strong className={headingTextClass}>
                            {inc.nama_pelapor || `#${inc.id_pelapor}`}
                          </strong>
                        </span>
                        <span>
                          Penangani:{' '}
                          <strong
                            className={isDark ? 'text-amber-300' : 'text-amber-700'}
                          >
                            {inc.nama_penangani ? (
                              <span className="inline-flex items-center gap-1">
                                <Lock className="w-3 h-3" />
                                {inc.nama_penangani}
                              </span>
                            ) : (
                              'Belum Dikunci'
                            )}
                          </strong>
                        </span>
                      </div>

                      {/* Tombol Aksi Lapangan UC-06: Tangani (Set Handled) & Selesai (Set Resolved) */}
                      <div
                        className={`flex flex-wrap items-center gap-2 pt-2 border-t ${
                          isDark ? 'border-white/10' : 'border-slate-200'
                        }`}
                      >
                        <button
                          type="button"
                          disabled={inc.status_insiden !== 'New' || updatingIncidentId === inc.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleFieldStatusUpdate(inc.id, 'Handled');
                          }}
                          className={`px-3 py-1.5 rounded-lg font-bold text-xs transition ${
                            inc.status_insiden === 'New' && updatingIncidentId !== inc.id
                              ? 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                              : isDark
                              ? 'bg-slate-800 text-slate-500 cursor-not-allowed'
                              : 'bg-slate-200 text-slate-400 cursor-not-allowed'
                          }`}
                        >
                          {updatingIncidentId === inc.id
                            ? 'Memproses...'
                            : inc.status_insiden === 'New'
                            ? 'Tangani (Set Handled)'
                            : isLockedByOther
                            ? `Dikunci oleh ${inc.nama_penangani}`
                            : 'Sudah Handled'}
                        </button>

                        <button
                          type="button"
                          disabled={inc.status_insiden === 'Resolved' || updatingIncidentId === inc.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleFieldStatusUpdate(inc.id, 'Resolved');
                          }}
                          className={`px-3 py-1.5 rounded-lg font-bold text-xs transition ${
                            inc.status_insiden !== 'Resolved' && updatingIncidentId !== inc.id
                              ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                              : isDark
                              ? 'bg-slate-800 text-slate-500 cursor-not-allowed'
                              : 'bg-slate-200 text-slate-400 cursor-not-allowed'
                          }`}
                        >
                          {updatingIncidentId === inc.id
                            ? 'Memproses...'
                            : inc.status_insiden === 'Resolved'
                            ? 'Sudah Resolved'
                            : 'Selesai (Set Resolved)'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
