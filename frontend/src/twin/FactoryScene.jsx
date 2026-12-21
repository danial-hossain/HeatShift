import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Html, Line, OrbitControls, PerspectiveCamera } from "@react-three/drei";
import {
  Camera, Coffee, Flame, Layers, Minus, Play, Plus, RotateCcw, ShieldCheck,
  Snowflake, Square, Thermometer,
} from "lucide-react";
import * as THREE from "three";
import { WorkerAvatar } from "../illustrations/index.jsx";

const REFERENCE_X = [-12, -7.2, -2.4, 3, 8.4, 13.2];
const ROLL_COLORS = ["#e11d48", "#2563eb", "#16a34a", "#f59e0b", "#7c3aed", "#0891b2"];
const STATUS_COLORS = {
  safe: "#22c55e",
  caution: "#eab308",
  danger: "#f97316",
  stopped: "#94a3b8",
};
const SHIRT_COLORS = ["#3b82f6", "#8b5cf6", "#f59e0b", "#ea580c", "#10b981", "#a16207"];

function colorForId(id) {
  let hash = 0;
  for (const char of String(id || "")) hash = ((hash << 5) - hash + char.charCodeAt(0)) | 0;
  return SHIRT_COLORS[Math.abs(hash) % SHIRT_COLORS.length];
}

function stationLabel(station) {
  return station?.name || String(station?.id || "")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function makeConcreteTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 512;
  const context = canvas.getContext("2d");
  context.fillStyle = "#b9bfc6";
  context.fillRect(0, 0, 512, 512);
  for (let index = 0; index < 1400; index += 1) {
    const shade = 90 + Math.random() * 60;
    context.fillStyle = `rgba(${shade | 0},${(shade + 4) | 0},${(shade + 9) | 0},.08)`;
    context.fillRect(Math.random() * 512, Math.random() * 512, 2, 2);
  }
  context.strokeStyle = "rgba(80,86,94,.22)";
  context.lineWidth = 1;
  for (let index = 0; index <= 512; index += 64) {
    context.beginPath();
    context.moveTo(index, 0);
    context.lineTo(index, 512);
    context.moveTo(0, index);
    context.lineTo(512, index);
    context.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(6, 4);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function makeGlowTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const context = canvas.getContext("2d");
  const gradient = context.createRadialGradient(64, 64, 2, 64, 64, 64);
  gradient.addColorStop(0, "rgba(255,80,20,.75)");
  gradient.addColorStop(0.45, "rgba(255,140,40,.4)");
  gradient.addColorStop(1, "rgba(255,140,40,0)");
  context.fillStyle = gradient;
  context.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(canvas);
}

function makeSteamTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const context = canvas.getContext("2d");
  const gradient = context.createRadialGradient(64, 64, 3, 64, 64, 64);
  gradient.addColorStop(0, "rgba(255,255,255,.82)");
  gradient.addColorStop(1, "rgba(255,255,255,0)");
  context.fillStyle = gradient;
  context.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(canvas);
}

function useReducedMotion() {
  const [reducedMotion, setReducedMotion] = useState(
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return reducedMotion;
}

function Box({ size, position, color, material = {}, castShadow = true, receiveShadow = true }) {
  return (
    <mesh position={position} castShadow={castShadow} receiveShadow={receiveShadow}>
      <boxGeometry args={size} />
      <meshStandardMaterial color={color} roughness={0.8} metalness={0.05} {...material} />
    </mesh>
  );
}

function ConcreteFloor({ texture }) {
  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
      <planeGeometry args={[80, 50]} />
      <meshStandardMaterial map={texture} roughness={0.95} />
    </mesh>
  );
}

function BackWall() {
  return (
    <group>
      <Box size={[80, 9, 0.4]} position={[0, 4.5, -14]} color="#e6e9ee" />
      {Array.from({ length: 7 }, (_, index) => {
        const x = -30 + index * 10;
        return <Box key={`column-${x}`} size={[0.7, 9, 0.7]} position={[x, 4.5, -13.5]} color="#9aa3ad" material={{ metalness: 0.4 }} />;
      })}
      {Array.from({ length: 9 }, (_, index) => {
        const x = -26 + index * 6;
        return <Box key={`window-${x}`} size={[4, 1.6, 0.1]} position={[x, 6.4, -13.75]} color="#a9c7e6" material={{ metalness: 0.2, roughness: 0.2, emissive: "#7fa6cf", emissiveIntensity: 0.25 }} />;
      })}
    </group>
  );
}

function FabricShelves() {
  return (
    <group>
      {Array.from({ length: 5 }, (_, rack) => {
        const x = -20 + rack * 6;
        return (
          <group key={rack}>
            {[0.6, 1.8, 3].map((y) => (
              <group key={y}>
                <Box size={[4.6, 0.08, 1.2]} position={[x, y, -11.5]} color="#6b7280" material={{ metalness: 0.5 }} />
                {Array.from({ length: 6 }, (_, roll) => (
                  <mesh key={roll} position={[x - 1.9 + roll * 0.75, y + 0.27, -11.5]} rotation={[Math.PI / 2, 0, 0]} castShadow>
                    <cylinderGeometry args={[0.22, 0.22, 1.1, 12]} />
                    <meshStandardMaterial color={ROLL_COLORS[(roll + rack) % ROLL_COLORS.length]} roughness={0.8} />
                  </mesh>
                ))}
              </group>
            ))}
            {[-2.3, 2.3].map((offset) => (
              <Box key={offset} size={[0.1, 3.4, 1.2]} position={[x + offset, 1.7, -11.5]} color="#4b5563" material={{ metalness: 0.5 }} />
            ))}
          </group>
        );
      })}
    </group>
  );
}

function LineConveyor() {
  return (
    <group>
      <Box size={[30, 0.12, 1]} position={[0.6, 0.95, -1.6]} color="#374151" material={{ metalness: 0.4 }} />
      {Array.from({ length: 11 }, (_, index) => {
        const x = -14 + index * 3;
        return (
          <group key={x}>
            <Box size={[0.1, 0.95, 0.1]} position={[x, 0.47, -1.2]} color="#4b5563" />
            <Box size={[0.1, 0.95, 0.1]} position={[x, 0.47, -2]} color="#4b5563" />
          </group>
        );
      })}
      {Array.from({ length: 18 }, (_, index) => (
        <Box key={index} size={[0.5, 0.08, 0.4]} position={[-13 + index * 1.6, 1.05, -1.6]} color="#f1f5f9" />
      ))}
    </group>
  );
}

function SewingStation({ position }) {
  const [x, , z] = position;
  return (
    <group>
      <Box size={[2.2, 0.08, 1.2]} position={[x, 1, z]} color="#d6c3a5" />
      {[-1, 1].flatMap((dx) => [-0.5, 0.5].map((dz) => (
        <Box key={`${dx}-${dz}`} size={[0.07, 1, 0.07]} position={[x + dx, 0.5, z + dz]} color="#6b7280" />
      )))}
      <Box size={[0.9, 0.35, 0.35]} position={[x - 0.1, 1.22, z - 0.1]} color="#f8fafc" material={{ roughness: 0.4 }} />
      <Box size={[0.25, 0.6, 0.35]} position={[x + 0.35, 1.33, z - 0.1]} color="#f8fafc" material={{ roughness: 0.4 }} />
      <Box size={[0.7, 0.25, 0.3]} position={[x - 0.2, 1.55, z - 0.1]} color="#e2e8f0" />
      <Box size={[0.6, 0.02, 0.5]} position={[x - 0.4, 1.06, z + 0.25]} color="#7c3aed" />
    </group>
  );
}

function Steam({ position, animate }) {
  const particles = useRef([]);
  const texture = useMemo(makeSteamTexture, []);
  const reducedMotion = useReducedMotion();
  const visible = animate && !reducedMotion;
  useFrame(({ clock }) => {
    if (!visible) return;
    particles.current.forEach((particle, index) => {
      if (!particle) return;
      particle.position.y = 1.45 + ((clock.elapsedTime * 0.38 + index * 0.19) % 1.8);
      particle.position.x = Math.sin(clock.elapsedTime + index) * 0.18;
      particle.material.opacity = 0.22 * (1 - ((particle.position.y - 1.45) / 1.8));
    });
  });
  return (
    <group position={position}>
      {Array.from({ length: 7 }, (_, index) => (
        <mesh key={index} ref={(element) => { particles.current[index] = element; }} position={[0, 1.45 + index * 0.24, 0]}>
          <planeGeometry args={[0.38 + index * 0.05, 0.38 + index * 0.05]} />
          <meshBasicMaterial map={texture} color="#fff" transparent opacity={visible ? 0.2 : 0} depthWrite={false} side={THREE.DoubleSide} />
        </mesh>
      ))}
    </group>
  );
}

function IroningStation({ position, hot }) {
  const [x, , z] = position;
  return (
    <group>
      <Box size={[2.6, 0.1, 1]} position={[x, 1, z]} color="#e5e7eb" />
      <Box size={[0.12, 1, 0.8]} position={[x, 0.5, z]} color="#6b7280" material={{ metalness: 0.4 }} />
      <Box size={[1.4, 1.1, 1]} position={[x + 1.6, 0.55, z]} color="#475569" material={{ metalness: 0.5, roughness: 0.4 }} />
      <Box size={[1.2, 0.25, 0.9]} position={[x + 1.6, 1.25, z]} color="#f97316" material={{ metalness: 0.3, roughness: 0.4 }} />
      <Box size={[0.45, 0.2, 0.28]} position={[x - 0.3, 1.15, z]} color="#f97316" />
      <Box size={[0.08, 0.18, 0.08]} position={[x - 0.3, 1.33, z]} color="#111" />
      <Steam position={[x + 1.6, 0, z]} animate={hot} />
    </group>
  );
}

function WorkerModel({ worker, position, rotation = Math.PI }) {
  const group = useRef(null);
  const initialPosition = useRef(position);
  const targetPosition = useRef(new THREE.Vector3(...position));
  useEffect(() => {
    targetPosition.current.set(...position);
  }, [position[0], position[1], position[2]]);
  useFrame(() => {
    if (!group.current) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      group.current.position.copy(targetPosition.current);
    } else {
      group.current.position.lerp(targetPosition.current, 0.08);
    }
  });
  const color = colorForId(worker?.id);
  return (
    <group ref={group} position={initialPosition.current} rotation={[0, rotation, 0]}>
      <mesh position={[0, 1.05, 0]} castShadow>
        <capsuleGeometry args={[0.28, 0.75, 4, 8]} />
        <meshStandardMaterial color={color} roughness={0.75} />
      </mesh>
      <mesh position={[0, 1.78, 0]} castShadow>
        <sphereGeometry args={[0.21, 12, 10]} />
        <meshStandardMaterial color="#9c6440" roughness={0.6} />
      </mesh>
      <mesh position={[0, 1.82, -0.02]}>
        <sphereGeometry args={[0.22, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2.2]} />
        <meshStandardMaterial color="#1a1210" />
      </mesh>
      <mesh position={[0, 0.35, 0]} castShadow>
        <cylinderGeometry args={[0.18, 0.2, 0.6, 8]} />
        <meshStandardMaterial color="#1f2937" />
      </mesh>
    </group>
  );
}

function RestRoom() {
  const glass = useMemo(() => new THREE.MeshStandardMaterial({
    color: "#93c5fd", transparent: true, opacity: 0.28, roughness: 0.1, metalness: 0.1,
  }), []);
  const x = -9.5;
  const z = 8.2;
  return (
    <group>
      <Box size={[7, 0.06, 5]} position={[x, 0.03, z]} color="#bfdbfe" />
      <mesh position={[x, 1.2, z - 2.5]}><boxGeometry args={[7, 2.4, 0.08]} /><primitive object={glass} attach="material" /></mesh>
      <mesh position={[x + 3.5, 1.2, z]}><boxGeometry args={[0.08, 2.4, 5]} /><primitive object={glass} attach="material" /></mesh>
      <mesh position={[x - 3.5, 1.2, z]}><boxGeometry args={[0.08, 2.4, 5]} /><primitive object={glass} attach="material" /></mesh>
      <Box size={[3, 0.45, 0.8]} position={[x - 1, 0.25, z + 1]} color="#64748b" />
      <Box size={[0.9, 0.9, 0.9]} position={[x + 2.2, 0.45, z - 1.6]} color="#e2e8f0" />
      <mesh position={[x + 2.2, 1.35, z - 1.6]}>
        <cylinderGeometry args={[0.25, 0.25, 0.9, 12]} />
        <meshStandardMaterial color="#38bdf8" transparent opacity={0.7} />
      </mesh>
    </group>
  );
}

function Trolleys() {
  return [0, 6, 11].map((x) => (
    <group key={x}>
      <Box size={[1.4, 0.6, 0.9]} position={[x, 0.4, 5.2]} color="#94a3b8" material={{ metalness: 0.5 }} />
      <Box size={[1.3, 0.3, 0.8]} position={[x, 0.85, 5.2]} color="#e5e7eb" />
    </group>
  ));
}

function HeatGlow({ position, intensity, texture }) {
  if (!intensity) return null;
  return (
    <mesh position={[position[0], 0.035, position[2]]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={1}>
      <planeGeometry args={[11, 8]} />
      <meshBasicMaterial map={texture} transparent opacity={Math.min(0.85, 0.2 + intensity * 0.65)} depthWrite={false} />
    </mesh>
  );
}

function StationHighlight({ position, station, status, onSelect }) {
  const color = STATUS_COLORS[status] || STATUS_COLORS.stopped;
  const ironing = station.zone === "ironing" || station.id === "ironing";
  const size = ironing ? [4.4, 2.4, 2.4] : [3, 2, 2.2];
  const edgeGeometry = useMemo(() => new THREE.EdgesGeometry(new THREE.BoxGeometry(...size)), [ironing]);
  useEffect(() => () => edgeGeometry.dispose(), [edgeGeometry]);
  return (
    <group position={[position[0], 0, position[2]]} onClick={(event) => {
      event.stopPropagation();
      onSelect?.(station.id);
    }}>
      <mesh position={[0, size[1] / 2, 0]}>
        <boxGeometry args={size} />
        <meshBasicMaterial color={color} transparent opacity={0.17} depthWrite={false} />
      </mesh>
      <lineSegments position={[0, size[1] / 2, 0]}>
        <primitive object={edgeGeometry} attach="geometry" />
        <lineBasicMaterial color={color} />
      </lineSegments>
    </group>
  );
}

function getWorkFraction(zone, intensity, method) {
  if (!zone) return null;
  const table = method?.work_rest_table?.[intensity] || [];
  for (const [threshold, fraction] of table) {
    if (Number(zone.wbgt_c) <= Number(threshold)) return Number(fraction);
  }
  return table.length ? 0 : null;
}

function getStationStatus(station, zone, method) {
  if (!zone) return "unknown";
  if (zone.online !== true && zone.simulated !== true) return "stopped";
  const fraction = getWorkFraction(zone, station.intensity, method);
  if (fraction == null) return "unknown";
  if (fraction <= 0) return "stopped";
  if (fraction < 0.5) return "danger";
  if (fraction < 1) return "caution";
  return "safe";
}

function getPlanCountdown(plan, slotMinutes, now) {
  const created = new Date(plan?.decision_created_at || "").getTime();
  if (!Number.isFinite(created) || !slotMinutes) return "—";
  const slotMs = slotMinutes * 60_000;
  const elapsed = Math.max(0, now - created);
  if (elapsed >= slotMs * (plan?.slots?.length || 1)) return "DONE";
  const remaining = slotMs - (elapsed % slotMs);
  const seconds = Math.floor(remaining / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function getPlanCountdownProgress(plan, slotMinutes, now) {
  const created = new Date(plan?.decision_created_at || "").getTime();
  if (!Number.isFinite(created) || !slotMinutes) return 0;
  const slotMs = slotMinutes * 60_000;
  const elapsed = Math.max(0, now - created);
  if (elapsed >= slotMs * (plan?.slots?.length || 1)) return 0;
  return 1 - ((elapsed % slotMs) / slotMs);
}

function Sparkline({ readings }) {
  const values = (readings || []).map((reading) => Number(reading.wbgt_c)).filter(Number.isFinite);
  if (values.length < 2) return <span className="twin-muted">No sensor history in the last 60 minutes.</span>;
  const low = Math.min(...values);
  const high = Math.max(...values);
  const spread = high - low || 1;
  const points = values.map((value, index) => {
    const x = (index / (values.length - 1)) * 100;
    const y = 30 - ((value - low) / spread) * 25;
    return `${x},${y}`;
  }).join(" ");
  return (
    <svg className="twin-sparkline" viewBox="0 0 100 34" role="img" aria-label="WBGT sensor history for the last 60 minutes">
      <polyline points={points} fill="none" stroke="#f97316" strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function RiskRing({ value, thresholds, status }) {
  const start = Number(thresholds?.[0]?.[0] ?? 15);
  const end = Number(thresholds?.[thresholds.length - 1]?.[0] ?? 40);
  const progress = Math.max(0, Math.min(1, (Number(value) - start) / Math.max(1, end - start)));
  const color = STATUS_COLORS[status] || STATUS_COLORS.stopped;
  const circumference = 2 * Math.PI * 25;
  return (
    <svg className="twin-risk-ring" viewBox="0 0 64 64" role="img" aria-label={`${Number(value).toFixed(1)} degrees WBGT`}>
      <circle cx="32" cy="32" r="25" fill="none" stroke="#cbd5e1" strokeWidth="6" />
      <circle
        cx="32" cy="32" r="25" fill="none" stroke={color} strokeWidth="6"
        strokeDasharray={`${circumference * progress} ${circumference}`}
        strokeLinecap="round" transform="rotate(-90 32 32)"
      />
      <text x="32" y="35" textAnchor="middle" fill="#0f172a" fontSize="12" fontWeight="800">
        {Number(value).toFixed(1)}°
      </text>
    </svg>
  );
}

function getSlotAssignment(plan, slotIndex, stationId) {
  const slot = plan?.slots?.[slotIndex];
  return slot?.assignments?.find((assignment) => assignment.station_id === stationId) || null;
}

function getRestDuration(plan, workerId, slotIndex, slotMinutes) {
  const laterAssignment = (plan?.slots || []).slice(slotIndex + 1).findIndex((slot) =>
    slot.assignments?.some((assignment) => assignment.worker_id === workerId),
  );
  if (laterAssignment < 0) return null;
  return (laterAssignment + 1) * slotMinutes;
}

const DEFAULT_CAMERA_POS = [0.6, 26, 35];
const DEFAULT_CAMERA_TARGET = [0.6, 0, 1.2];

function rectsOverlap(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function makeRect(cx, cy, width, height, pad = 0) {
  return {
    left: cx - width / 2 - pad,
    right: cx + width / 2 + pad,
    top: cy - height / 2 - pad,
    bottom: cy + height / 2 + pad,
  };
}

function clamp(value, min, max) {
  if (min > max) return (min + max) / 2;
  return Math.max(min, Math.min(max, value));
}

function ChipOverlayProjector({ entries, zonesOpen, containerRef, chipRefs, lineRefs }) {
  const topVec = useMemo(() => new THREE.Vector3(), []);
  const botVec = useMemo(() => new THREE.Vector3(), []);

  useFrame(({ camera, size }) => {
    const container = containerRef.current;
    if (!container || !size.width || !size.height) return;
    const containerRect = container.getBoundingClientRect();
    const toLocalRect = (selector, pad) => {
      const el = container.querySelector(selector);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return null;
      return {
        left: r.left - containerRect.left - pad,
        right: r.right - containerRect.left + pad,
        top: r.top - containerRect.top - pad,
        bottom: r.bottom - containerRect.top + pad,
      };
    };

    const alertRect = toLocalRect(".twin-alert-card", 10);
    const legendRect = toLocalRect(".twin-heat-legend", 8);
    const toolsRect = toLocalRect(".twin-tools", 8);
    const bottomDockRect = toLocalRect(".twin-bottom-dock", 8);

    const leftSafe = (zonesOpen && size.width >= 1219) ? 360 : 16;
    const rightSafe = toolsRect ? Math.min(size.width - 16, toolsRect.left) : size.width - 72;
    const topSafe = 74;
    const bottomSafe = bottomDockRect ? Math.min(size.height - 16, bottomDockRect.top) : size.height - 142;

    const placed = [];

    entries.forEach((entry) => {
      const el = chipRefs.current.get(entry.station.id);
      const line = lineRefs.current.get(entry.station.id);
      if (!el) return;

      topVec.set(entry.position[0], 2.25, entry.position[2] + 1.2).project(camera);
      botVec.set(entry.position[0], 0.25, entry.position[2] + 1.2).project(camera);

      if (topVec.z > 1) {
        el.style.opacity = "0";
        el.style.pointerEvents = "none";
        if (line) line.setAttribute("opacity", "0");
        return;
      }

      const sxTop = (topVec.x * 0.5 + 0.5) * size.width;
      const syTop = (-topVec.y * 0.5 + 0.5) * size.height;
      const sxBot = (botVec.x * 0.5 + 0.5) * size.width;
      const syBot = (-botVec.y * 0.5 + 0.5) * size.height;

      const w = el.offsetWidth || 168;
      const h = el.offsetHeight || 54;

      let cx = clamp(sxTop, leftSafe + w / 2, rightSafe - w / 2);
      const baseOffset = entry.index % 2 === 0 ? 48 : 106;
      let cy = clamp(syTop - baseOffset, topSafe + h / 2, bottomSafe - h / 2);
      let isBelow = false;

      if (alertRect && rectsOverlap(makeRect(cx, cy, w, h, 4), alertRect)) {
        isBelow = true;
        cy = clamp(syBot + 46, topSafe + h / 2, bottomSafe - h / 2);
        if (rectsOverlap(makeRect(cx, cy, w, h, 4), alertRect)) {
          cy = clamp(alertRect.bottom + h / 2 + 10, topSafe + h / 2, bottomSafe - h / 2);
        }
      }

      if (legendRect && rectsOverlap(makeRect(cx, cy, w, h, 4), legendRect)) {
        const belowLegend = clamp(legendRect.bottom + h / 2 + 8, topSafe + h / 2, bottomSafe - h / 2);
        if (!alertRect || !rectsOverlap(makeRect(cx, belowLegend, w, h, 4), alertRect)) {
          cy = belowLegend;
        } else {
          isBelow = true;
          cy = clamp(syBot + 46, topSafe + h / 2, bottomSafe - h / 2);
        }
      }

      for (let attempt = 0; attempt < 6; attempt += 1) {
        const rect = makeRect(cx, cy, w, h, 4);
        const blocker = placed.find((other) => rectsOverlap(rect, other));
        if (!blocker) break;
        if (!isBelow) {
          const higher = blocker.top - h / 2 - 6;
          if (higher >= topSafe + h / 2 && (!alertRect || !rectsOverlap(makeRect(cx, higher, w, h, 4), alertRect))) {
            cy = higher;
          } else {
            isBelow = true;
            cy = clamp(syBot + 46, topSafe + h / 2, bottomSafe - h / 2);
          }
        } else {
          const lower = blocker.bottom + h / 2 + 6;
          if (lower <= bottomSafe - h / 2) {
            cy = lower;
          } else {
            cx = clamp(cx + (attempt % 2 === 0 ? 26 : -26), leftSafe + w / 2, rightSafe - w / 2);
          }
        }
      }

      cx = clamp(cx, leftSafe + w / 2, rightSafe - w / 2);
      cy = clamp(cy, topSafe + h / 2, bottomSafe - h / 2);
      placed.push(makeRect(cx, cy, w, h, 4));

      el.style.transform = `translate3d(${cx.toFixed(1)}px, ${cy.toFixed(1)}px, 0) translate(-50%, -50%)`;
      el.style.opacity = "1";
      el.style.pointerEvents = "auto";

      if (line) {
        const anchorX = isBelow ? sxBot : sxTop;
        const anchorY = isBelow ? syBot : syTop;
        const targetY = isBelow ? cy - h / 2 : cy + h / 2;
        line.setAttribute("x1", anchorX.toFixed(1));
        line.setAttribute("y1", anchorY.toFixed(1));
        line.setAttribute("x2", cx.toFixed(1));
        line.setAttribute("y2", targetY.toFixed(1));
        line.setAttribute("opacity", "0.65");
      }
    });
  });

  return null;
}

function StationAlertCard({
  station, position, zone, worker, nextWorker, status, method, readings, plan,
  slotIndex, slotMinutes, now, adminKey, onAdminKeyChange, onApprove, approvalError,
  approvalMessage, approvalBusy,
}) {
  const [whyOpen, setWhyOpen] = useState(false);
  if (!station || !zone) return null;
  const fraction = getWorkFraction(zone, station.intensity, method) || 0;
  const thresholds = method?.work_rest_table?.[station.intensity] || [];
  const workerSkill = Number(worker?.skills?.[station.id] ?? 0);
  const rate = Number(station.rate || 0) * workerSkill * fraction;
  const countdown = getPlanCountdown(plan, slotMinutes, now);
  const countdownProgress = getPlanCountdownProgress(plan, slotMinutes, now);
  const isOffline = zone.online !== true && zone.simulated !== true;
  return (
    <group>
      <Line points={[[position[0], 2.4, position[2] + 1.2], [position[0], 5.6, position[2] - 0.8]]} color="#f97316" dashed dashSize={0.12} gapSize={0.08} lineWidth={1} transparent opacity={0.7} />
      <Html position={[position[0], 5.6, position[2] - 0.8]} center zIndexRange={[40, 0]}>
        <article className={`twin-alert-card ${status}`}>
          <header className="twin-alert-heading">
            <span className="twin-flame"><Flame size={18} /></span>
            <span><strong>{stationLabel(station)}</strong><small>{isOffline ? "SENSOR OFFLINE" : zone.simulated ? "SIMULATED" : "LIVE · ESP32 SENSOR"}</small></span>
            <b className={`twin-status-pill ${status}`}>{status.toUpperCase()}</b>
          </header>
          {isOffline && <p className="twin-offline-note">Live sensor is stale or offline. The fail-safe station status is shown.</p>}
          <div className="twin-risk-row">
            <RiskRing value={zone.wbgt_c} thresholds={thresholds} status={status} />
            <div className="twin-risk-detail">
                <small>WBGT · last 60 min</small>
              <Sparkline readings={readings} />
              <div><strong>{fraction > 0 ? `${Math.round(fraction * 60)}/${Math.round((1 - fraction) * 60)}` : "STOPPED"}</strong><span> work/rest min · </span><strong>{rate.toFixed(1)}</strong><span> pcs/h</span></div>
            </div>
          </div>
          <div className="twin-swap-row">
            <span className="twin-swap-person">
              {worker ? <WorkerAvatar id={worker.id} name={worker.display_name || worker.id} size={38} /> : <span className="twin-empty-avatar">?</span>}
              <strong>{worker?.display_name || worker?.id || "No worker"}</strong>
            </span>
            <span className="twin-swap-arrow">→</span>
            <span className="twin-swap-person">
              {nextWorker ? <WorkerAvatar id={nextWorker.id} name={nextWorker.display_name || nextWorker.id} size={38} /> : <span className="twin-empty-avatar">—</span>}
              <strong>{nextWorker?.display_name || nextWorker?.id || "No next worker"}</strong>
            </span>
            <span className="twin-countdown" style={{ "--countdown-progress": `${countdownProgress * 360}deg` }}><b>{countdown}</b><small>next slot</small></span>
          </div>
          {approvalError && <p className="twin-action-error" role="alert">{approvalError}</p>}
          {approvalMessage && <p className="twin-action-success" role="status">{approvalMessage}</p>}
          {approvalBusy && <p className="twin-muted" role="status">Approval in progress…</p>}
          <label className="twin-admin-key">Admin key
            <input type="password" autoComplete="current-password" value={adminKey} onChange={(event) => onAdminKeyChange(event.target.value)} placeholder="Enter for this session" />
          </label>
          <div className="twin-alert-actions">
            <button type="button" className="twin-approve-button" onClick={onApprove} disabled={!adminKey || !plan?.plan_id || slotIndex !== 0 || approvalBusy} title={slotIndex === 0 ? "Approve the proposed first-slot assignment" : "Preview the first slot to approve its assignments"}><ShieldCheck size={14} /> {approvalBusy ? "Approving…" : "Approve swap"}</button>
            <button type="button" className="twin-why-button" aria-expanded={whyOpen} onClick={() => setWhyOpen((value) => !value)}>Why?</button>
          </div>
          {whyOpen && <div className="twin-why-content">{(plan?.why || []).length ? plan.why.map((reason, index) => <p key={`${index}-${reason}`}>{reason}</p>) : <p>No plan rationale is available yet.</p>}</div>}
        </article>
      </Html>
    </group>
  );
}

function RestRoomCard({ position, workers, plan, slotIndex, slotMinutes }) {
  if (!workers.length) return null;
  const chipEntries = positions
    .map((entry, index) => ({
      ...entry,
      index,
      zone: zoneByName.get(entry.station.zone),
      status: stationStatus(entry.station),
    }))
    .filter((entry) => entry.zone && entry.status !== "unknown" && entry.station.id !== alertEntry?.station?.id);

  return (
    <>
      <ChipOverlayProjector
        entries={chipEntries}
        zonesOpen={zonesOpen}
        containerRef={containerRef}
        chipRefs={chipRefs}
        lineRefs={lineRefs}
      />
      <Line points={[[position[0], 2.2, position[2]], [position[0] + 2.6, 2.8, position[2] + 1.2]]} color="#334155" dashed dashSize={0.12} gapSize={0.08} lineWidth={1} transparent opacity={0.65} />
      <Html position={[position[0] + 2.6, 2.8, position[2] + 1.2]} center zIndexRange={[20, 0]}>
        <section className="twin-rest-card">
          <header><Snowflake size={20} /><div><strong>Cool rest room</strong><small>SIMULATED · paid rest</small></div></header>
          <div className="twin-rest-workers">
            {workers.map((worker) => {
              const remaining = getRestDuration(plan, worker.id, slotIndex, slotMinutes);
              const restHorizon = Math.max(1, (plan?.slots?.length || 1) - slotIndex - 1) * slotMinutes;
              const progress = remaining == null ? 0 : Math.max(0, Math.min(1, remaining / restHorizon));
              return (
                <div className="twin-rest-worker" key={worker.id}>
                  <span className="twin-rest-ring" style={{ "--rest-progress": `${progress * 360}deg` }}><WorkerAvatar id={worker.id} name={worker.display_name || worker.id} size={38} /></span>
                  <strong>{worker.display_name || worker.id}</strong>
                  <small>{remaining == null ? "Rest through horizon" : `${remaining} min left`}</small>
                </div>
              );
            })}
          </div>
        </section>
      </Html>
    </>
  );
}

function SewingAndPress({ position, isIroning, hot }) {
  return isIroning
    ? <IroningStation position={position} hot={hot} />
    : <SewingStation position={position} />;
}

function SceneContents({
  stations, zones, workers, plan, method, onStationSelect, heatOverlay,
  previewSlot, showArchitecture, readings, slotMinutes, now, adminKey,
  onAdminKeyChange, onApprove, approvalError, approvalMessage, approvalBusy,
  zonesOpen, containerRef, chipRefs, lineRefs,
}) {
  const floorTexture = useMemo(makeConcreteTexture, []);
  const glowTexture = useMemo(makeGlowTexture, []);
  const slotIndex = Math.min(previewSlot, Math.max(0, (plan?.slots?.length || 1) - 1));
  const currentSlot = plan?.slots?.[slotIndex];
  const assignments = new Map((currentSlot?.assignments || []).map((assignment) => [assignment.worker_id, assignment.station_id]));
  if (!currentSlot) {
    workers.forEach((worker) => {
      if (worker.current_station) assignments.set(worker.id, worker.current_station);
    });
  }
  const restingIds = new Set([
    ...(currentSlot?.rest || []),
    ...workers.filter((worker) => !assignments.has(worker.id)).map((worker) => worker.id),
  ]);
  const workerById = new Map(workers.map((worker) => [worker.id, worker]));
  const positions = stations.map((station, index) => ({
    station,
    position: [REFERENCE_X[index] ?? -12 + index * 4.8, 0, 1.2],
  }));
  const zoneByName = new Map(zones.map((zone) => [zone.zone, zone]));
  const stationStatus = (station) => getStationStatus(station, zoneByName.get(station.zone), method);
  const statusRank = { unknown: 0, safe: 1, caution: 2, danger: 3, stopped: 4 };
  const alertEntry = positions
    .map((entry) => ({ ...entry, status: stationStatus(entry.station) }))
    .filter((entry) => entry.status !== "safe" && entry.status !== "unknown")
    .sort((left, right) => statusRank[right.status] - statusRank[left.status])[0];
  const alertAssignment = alertEntry
    ? getSlotAssignment(plan, slotIndex, alertEntry.station.id)
    : null;
  const nextAssignment = alertEntry
    ? getSlotAssignment(plan, slotIndex + 1, alertEntry.station.id)
    : null;
  const restWorkers = [...restingIds].map((id) => workerById.get(id)).filter(Boolean);
  const restPositions = new Map(restWorkers.map((worker, index) => [
    worker.id, [-9.5 - 1.8 + index * 1.15, 0, 8.6],
  ]));
  const workerPositions = workers.map((worker, index) => {
    const stationId = assignments.get(worker.id);
    const stationEntry = positions.find((entry) => entry.station.id === stationId);
    if (stationEntry) {
      const offset = stationEntry.station.zone === "ironing" || stationEntry.station.id === "ironing" ? -0.6 : 0;
      return {
        worker,
        position: [stationEntry.position[0] + offset, 0, stationEntry.position[2] + 1.2],
        resting: false,
      };
    }
    if (restPositions.has(worker.id)) {
      return { worker, position: restPositions.get(worker.id), resting: true };
    }
    return { worker, position: [16.5, 0, 4.5 + index], resting: false, rotation: -Math.PI / 2 };
  });

  const chipEntries = positions
    .map((entry, index) => ({
      ...entry,
      index,
      zone: zoneByName.get(entry.station.zone),
      status: stationStatus(entry.station),
    }))
    .filter((entry) => entry.zone && entry.status !== "unknown" && entry.station.id !== alertEntry?.station?.id);

  return (
    <>
      <ChipOverlayProjector
        entries={chipEntries}
        zonesOpen={zonesOpen}
        containerRef={containerRef}
        chipRefs={chipRefs}
        lineRefs={lineRefs}
      />
      <fog attach="fog" args={["#d9dee5", 45, 95]} />
      <color attach="background" args={["#d9dee5"]} />
      <hemisphereLight args={["#ffffff", "#8a8f96", 1.1]} />
      <directionalLight
        castShadow
        position={[-12, 30, 16]}
        intensity={2}
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
        shadow-camera-left={-30}
        shadow-camera-right={30}
        shadow-camera-top={20}
        shadow-camera-bottom={-20}
      />
      <ConcreteFloor texture={floorTexture} />
      {showArchitecture && <BackWall />}
      {showArchitecture && <FabricShelves />}
      <LineConveyor />
      {[3.2, -3.6].map((z) => <Box key={z} size={[34, 0.02, 0.18]} position={[0.5, 0.01, z]} color="#eab308" castShadow={false} />)}
      {positions.map(({ station, position }) => {
        const status = stationStatus(station);
        const zone = zoneByName.get(station.zone);
        const heatThresholds = (method?.work_rest_table?.[station.intensity] || [])
          .map(([threshold]) => Number(threshold))
          .filter(Number.isFinite);
        const minHeat = Math.min(...heatThresholds);
        const maxHeat = Math.max(...heatThresholds);
        const wbgt = Number(zone?.wbgt_c);
        const heatLevel = zone && (zone.online === true || zone.simulated === true)
          && ["caution", "danger", "stopped"].includes(status)
          && Number.isFinite(wbgt) && Number.isFinite(minHeat) && Number.isFinite(maxHeat)
          ? Math.max(0.1, Math.min(1, (wbgt - minHeat) / Math.max(1, maxHeat - minHeat)))
          : 0;
        const isIroning = station.zone === "ironing" || station.id === "ironing";
        return (
          <group key={station.id}>
            <SewingAndPress position={[position[0] - (isIroning ? 0.6 : 0), 0, position[2]]} isIroning={isIroning} hot={status === "caution" || status === "danger"} />
            <StationHighlight station={station} position={position} status={status} onSelect={onStationSelect} />
            {heatOverlay && <HeatGlow position={position} intensity={heatLevel} texture={glowTexture} />}
          </group>
        );
      })}
      <RestRoom />
      <Trolleys />
      {workerPositions.map(({ worker, position, resting, rotation }) => (
        <WorkerModel key={worker.id} worker={worker} position={position} rotation={rotation} />
      ))}
      {restWorkers.length > 0 && <RestRoomCard position={[-9.5, 0, 8.2]} workers={restWorkers} plan={plan} slotIndex={slotIndex} slotMinutes={slotMinutes} />}
      {alertEntry && (
        <StationAlertCard
          station={alertEntry.station}
          position={alertEntry.position}
          zone={zoneByName.get(alertEntry.station.zone)}
          worker={alertAssignment ? workerById.get(alertAssignment.worker_id) : null}
          nextWorker={nextAssignment ? workerById.get(nextAssignment.worker_id) : null}
          status={alertEntry.status}
          method={method}
          readings={readings}
          plan={plan}
          slotIndex={slotIndex}
          slotMinutes={slotMinutes}
          now={now}
          adminKey={adminKey}
          onAdminKeyChange={onAdminKeyChange}
          onApprove={onApprove}
          approvalError={approvalError}
          approvalMessage={approvalMessage}
          approvalBusy={approvalBusy}
        />
      )}
    </>
  );
}

function CameraControlBridge({ onReady }) {
  const controls = useRef(null);
  useEffect(() => {
    const activeControls = controls.current;
    if (!activeControls) return undefined;
    onReady({
      reset() {
        activeControls.target.set(...DEFAULT_CAMERA_TARGET);
        activeControls.object.position.set(...DEFAULT_CAMERA_POS);
        activeControls.update();
      },
      zoom(factor) {
        const offset = activeControls.object.position.clone().sub(activeControls.target).multiplyScalar(factor);
        activeControls.object.position.copy(activeControls.target).add(offset);
        activeControls.update();
      },
    });
    return () => onReady(null);
  }, [onReady]);
  return (
    <OrbitControls
      ref={controls}
      makeDefault
      target={DEFAULT_CAMERA_TARGET}
      enableDamping={!useReducedMotion()}
      dampingFactor={0.08}
      minPolarAngle={Math.PI / 5}
      maxPolarAngle={Math.PI / 2.15}
      minDistance={18}
      maxDistance={64}
    />
  );
}

function ReferenceFraming({ zonesOpen }) {
  const { camera, size } = useThree();
  useLayoutEffect(() => {
    camera.position.set(...DEFAULT_CAMERA_POS);
    camera.lookAt(...DEFAULT_CAMERA_TARGET);
    const leftPanel = (zonesOpen && size.width >= 1219) ? 360 : 16;
    const rightMargin = 72;
    const shiftRightPx = (leftPanel - rightMargin) / 2;
    camera.setViewOffset(
      size.width,
      size.height,
      -shiftRightPx,
      -24,
      size.width,
      size.height,
    );
    camera.updateProjectionMatrix();
  }, [camera, size.width, size.height, zonesOpen]);
  return null;
}

function PlanPlayback({ plan, workers, station, slotIndex, onSlotChange, playing, onToggle, speed, onSpeedChange, slotMinutes }) {
  const slots = plan?.slots || [];
  const workerById = new Map(workers.map((worker) => [worker.id, worker]));
  const created = new Date(plan?.decision_created_at || "");
  const timeForSlot = (index) => {
    if (Number.isNaN(created.getTime())) return `Slot ${index + 1}`;
    return new Date(created.getTime() + index * slotMinutes * 60_000)
      .toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  };
  return (
    <section className="twin-playback" aria-label="Plan playback">
      <header className="twin-playback-heading">
        <button type="button" className="twin-play-button" aria-label={playing ? "Pause plan preview" : "Play plan preview"} onClick={onToggle}>
          {playing ? <Square size={13} /> : <Play size={14} fill="currentColor" />}
        </button>
        <div><strong>Plan playback · {station?.name || station?.id || "line"}</strong><small>Preview only · nothing is saved</small></div>
        <div className="twin-play-speeds" aria-label="Playback speed">
          {[1, 4, 16].map((rate) => (
            <button type="button" key={rate} className={speed === rate ? "active" : ""} aria-pressed={speed === rate} onClick={() => onSpeedChange(rate)}>{rate}×</button>
          ))}
        </div>
      </header>
      {slots.length ? (
        <div className="twin-play-track">
          <div className="twin-now-marker" style={{ left: `${((slotIndex + 0.5) / slots.length) * 100}%` }}><b>NOW</b></div>
          <div className="twin-play-slots">
            {slots.map((slot, index) => {
              const assignment = slot.assignments?.find((item) => item.station_id === station?.id);
              const worker = assignment && workerById.get(assignment.worker_id);
              const status = !assignment ? "rest" : Number(assignment.work_fraction) < 0.5 ? "danger" : Number(assignment.work_fraction) < 1 ? "caution" : "safe";
              const workerLabel = worker?.display_name || worker?.id || "Paid rest";
              const tooltip = `${timeForSlot(index)} · ${workerLabel}${worker ? ` (${status})` : ""}`;
              return (
                <button
                  type="button"
                  key={slot.slot ?? index}
                  className={`twin-play-slot ${status} ${index === slotIndex ? "current" : ""}`}
                  onClick={() => onSlotChange(index)}
                  title={tooltip}
                  aria-label={tooltip}
                >
                  {worker ? <WorkerAvatar id={worker.id} name={workerLabel} size={28} /> : <Coffee size={15} aria-hidden="true" />}
                </button>
              );
            })}
          </div>
          <div className="twin-time-ticks">{slots.map((slot, index) => <span key={slot.slot ?? index}>{timeForSlot(index)}</span>)}</div>
        </div>
      ) : <p className="twin-muted">Generate a plan to preview station coverage.</p>}
    </section>
  );
}

function TwinToolbar({ controls, heatOverlay, onHeatOverlayChange, showArchitecture, onArchitectureChange, onScreenshot, screenshotError }) {
  return (
    <div className="twin-tools-wrap">
      <div className="twin-heat-legend"><strong>Heat overlay</strong><span className="twin-heat-gradient" /><small><span>safe</span><span>caution</span><span>danger</span></small></div>
      <div className="twin-tools" aria-label="3D view controls">
        <button type="button" aria-label="Reset camera view" onClick={() => controls?.reset()}><RotateCcw size={17} /></button>
        <button type="button" aria-label="Zoom in" onClick={() => controls?.zoom(0.82)}><Plus size={17} /></button>
        <button type="button" aria-label="Zoom out" onClick={() => controls?.zoom(1.22)}><Minus size={17} /></button>
        <button type="button" aria-label="Toggle factory background layer" aria-pressed={showArchitecture} className={showArchitecture ? "active" : ""} onClick={onArchitectureChange}><Layers size={17} /></button>
        <button type="button" aria-label="Toggle heat overlay" aria-pressed={heatOverlay} className={heatOverlay ? "active" : ""} onClick={onHeatOverlayChange}><Flame size={17} /></button>
        <button type="button" aria-label="Download factory screenshot" onClick={onScreenshot}><Camera size={17} /></button>
      </div>
      {screenshotError && <span className="twin-screenshot-error" role="alert">{screenshotError}</span>}
    </div>
  );
}

function TwinKpis({ plan, method, slotMinutes, now }) {
  const floor = plan?.throughput_floor;
  const ratio = Number(floor?.baseline_bottleneck_rate_pieces_per_hour)
    ? Number(floor.actual_rate_pieces_per_hour) / Number(floor.baseline_bottleneck_rate_pieces_per_hour)
    : null;
  const limit = Number(method?.heat_limit_load || 0);
  const overLimit = Object.values(plan?.excess_exposure || {})
    .filter((worker) => Number(worker.max_window_load || 0) > limit)
    .reduce((sum, worker) => sum + Number(worker.excess_windows || 0) * slotMinutes, 0);
  return (
    <div className="twin-kpis">
      <article><span className="twin-kpi-icon indigo"><Thermometer size={18} /></span><span><small>Line output</small><strong>{ratio == null ? "—" : `${Math.round(ratio * 100)}%`}</strong><small>of baseline</small></span></article>
      <article><span className="twin-kpi-icon green"><ShieldCheck size={18} /></span><span><small>Over heat limit</small><strong>{plan ? `${overLimit} min` : "—"}</strong><small>rolling windows</small></span></article>
      <article><span className="twin-kpi-icon orange"><RotateCcw size={18} /></span><span><small>Next rotation</small><strong>{getPlanCountdown(plan, slotMinutes, now)}</strong><small>based on plan time</small></span></article>
    </div>
  );
}

function SelectedStationPanel({ station, zone, worker, status, onClose }) {
  if (!station) return null;
  return (
    <section className="twin-selected-panel">
      <button type="button" aria-label="Close station details" onClick={onClose}>×</button>
      <span className={`twin-status-dot ${status}`} />
      <div><strong>      {stationLabel(station)}</strong><small>{worker?.display_name || worker?.id || "Unassigned"} · {status.toUpperCase()}</small></div>
      {zone && <b>{Number(zone.wbgt_c).toFixed(1)}°C WBGT</b>}
    </section>
  );
}

export default function FactoryScene({
  stations = [], zones = [], workers = [], fallback = null, plan, method, readings = [],
  adminKey = "", onAdminKeyChange = () => {}, onApprove = () => {},
  approvalError = "", approvalMessage = "", approvalBusy = false, zonesOpen = true,
}) {
  const container = useRef(null);
  const chipRefs = useRef(new Map());
  const lineRefs = useRef(new Map());
  const [previewSlot, setPreviewSlot] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [heatOverlay, setHeatOverlay] = useState(true);
  const [showArchitecture, setShowArchitecture] = useState(true);
  const [selectedStationId, setSelectedStationId] = useState(null);
  const [controls, setControls] = useState(null);
  const [screenshotError, setScreenshotError] = useState("");
  const [now, setNow] = useState(Date.now());
  const slotMinutes = Number(method?.slot_minutes || 0);
  const slots = plan?.slots || [];
  const slotIndex = Math.min(previewSlot, Math.max(0, slots.length - 1));
  const currentSlot = slots[slotIndex];
  const selectedStation = stations.find((station) => station.id === selectedStationId);
  const zoneByName = new Map(zones.map((zone) => [zone.zone, zone]));
  const selectedStatus = selectedStation
    ? getStationStatus(selectedStation, zoneByName.get(selectedStation.zone), method)
    : null;
  const selectedAssignment = currentSlot?.assignments?.find((item) => item.station_id === selectedStationId);
  const selectedWorker = workers.find((worker) => (
    worker.id === selectedAssignment?.worker_id
    || (!currentSlot && worker.current_station === selectedStationId)
  ));
  const selectedZone = selectedStation && zoneByName.get(selectedStation.zone);
  const alertStation = stations
    .map((station) => ({ station, status: getStationStatus(station, zoneByName.get(station.zone), method) }))
    .filter((item) => item.status !== "safe" && item.status !== "unknown")
    .sort((left, right) => {
      const rank = { stopped: 4, danger: 3, caution: 2 };
      return rank[right.status] - rank[left.status];
    })[0]?.station;
  const onControlsReady = useCallback((value) => setControls(value), []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!playing || slots.length < 2 || !slotMinutes) return undefined;
    const timer = window.setInterval(() => {
      setPreviewSlot((current) => (current + 1) % slots.length);
    }, Math.max(500, (slotMinutes * 60_000) / speed));
    return () => window.clearInterval(timer);
  }, [playing, slots.length, slotMinutes, speed]);
  useEffect(() => {
    setPreviewSlot(0);
    setPlaying(false);
  }, [plan?.plan_id]);

  function downloadScreenshot() {
    const canvas = container.current?.querySelector("canvas");
    if (!canvas) {
      setScreenshotError("The 3D canvas is not available.");
      return;
    }
    try {
      const link = document.createElement("a");
      link.download = "heatshift-factory-floor.png";
      link.href = canvas.toDataURL("image/png");
      link.click();
      setScreenshotError("");
    } catch (error) {
      console.error("Could not export the factory screenshot.", error);
      setScreenshotError("Screenshot export failed in this browser.");
    }
  }

  const currentAssignment = alertStation ? getSlotAssignment(plan, slotIndex, alertStation.id) : null;
  const currentWorker = currentAssignment && workers.find((worker) => worker.id === currentAssignment.worker_id);
  const nextAssignment = alertStation ? getSlotAssignment(plan, slotIndex + 1, alertStation.id) : null;
  const nextWorker = nextAssignment && workers.find((worker) => worker.id === nextAssignment.worker_id);
  const restingIds = currentSlot?.rest || workers
    .filter((worker) => worker.current_status === "resting" || !worker.current_station)
    .map((worker) => worker.id);
  const restWorkers = restingIds.map((id) => workers.find((worker) => worker.id === id)).filter(Boolean);
  const playbackStation = alertStation || stations.find((station) => station.id === "ironing") || stations[0];

  const workerById = new Map(workers.map((worker) => [worker.id, worker]));
  const slotAssignmentsByStation = new Map();
  if (currentSlot?.assignments) {
    currentSlot.assignments.forEach((item) => slotAssignmentsByStation.set(item.station_id, item.worker_id));
  } else {
    workers.forEach((worker) => {
      if (worker.current_station) slotAssignmentsByStation.set(worker.current_station, worker.id);
    });
  }
  const visibleChipStations = stations
    .map((station) => ({
      station,
      zone: zoneByName.get(station.zone),
      status: getStationStatus(station, zoneByName.get(station.zone), method),
    }))
    .filter((item) => item.zone && item.status !== "unknown" && item.station.id !== alertStation?.id);

  return (
    <div className={`factory-scene ${zonesOpen ? "zones-open" : ""}`} ref={container}>
      <Canvas
        shadows
        dpr={[1, 1.5]}
        gl={{ antialias: true, preserveDrawingBuffer: true, powerPreference: "low-power" }}
        camera={{ position: DEFAULT_CAMERA_POS, fov: 40, near: 0.1, far: 300 }}
        fallback={fallback}
        aria-label="Interactive 3D garment factory digital twin"
      >
        <PerspectiveCamera makeDefault position={DEFAULT_CAMERA_POS} fov={40} near={0.1} far={300} />
        <ReferenceFraming zonesOpen={zonesOpen} />
        <CameraControlBridge onReady={onControlsReady} />
        <SceneContents
          stations={stations}
          zones={zones}
          workers={workers}
          plan={plan}
          method={method}
          previewSlot={slotIndex}
          onStationSelect={setSelectedStationId}
          heatOverlay={heatOverlay}
          showArchitecture={showArchitecture}
          readings={readings}
          slotMinutes={slotMinutes}
          now={now}
          adminKey={adminKey}
          onAdminKeyChange={onAdminKeyChange}
          onApprove={onApprove}
          approvalError={approvalError}
          approvalMessage={approvalMessage}
          approvalBusy={approvalBusy}
          zonesOpen={zonesOpen}
          containerRef={container}
          chipRefs={chipRefs}
          lineRefs={lineRefs}
        />
      </Canvas>
      <svg className="twin-leader-lines" aria-hidden="true">
        {visibleChipStations.map(({ station }) => (
          <line
            key={station.id}
            ref={(el) => {
              if (el) lineRefs.current.set(station.id, el);
              else lineRefs.current.delete(station.id);
            }}
            stroke="#334155"
            strokeWidth="1.25"
            strokeDasharray="4 3"
            opacity="0"
          />
        ))}
      </svg>
      <div className="twin-chips-layer">
        {visibleChipStations.map(({ station, zone, status }) => {
          const worker = workerById.get(slotAssignmentsByStation.get(station.id));
          const online = zone?.online === true;
          return (
            <button
              type="button"
              key={station.id}
              ref={(el) => {
                if (el) chipRefs.current.set(station.id, el);
                else chipRefs.current.delete(station.id);
              }}
              className={`twin-station-chip ${status}`}
              onClick={() => setSelectedStationId(station.id)}
            >
              <span className="twin-avatar-wrap">
                {worker ? <WorkerAvatar id={worker.id} name={worker.display_name || worker.id} size={32} /> : <span className="twin-empty-avatar">?</span>}
                <i className={`twin-online-dot ${online ? "online" : "simulated"}`} />
              </span>
              <span className="twin-chip-copy">
                <strong>{stationLabel(station)}</strong>
                <small>{worker?.display_name || worker?.id || "Unassigned"} · {Number(zone?.wbgt_c).toFixed(1)}°C</small>
              </span>
            </button>
          );
        })}
      </div>
      <TwinToolbar
        controls={controls}
        heatOverlay={heatOverlay}
        onHeatOverlayChange={() => setHeatOverlay((value) => !value)}
        showArchitecture={showArchitecture}
        onArchitectureChange={() => setShowArchitecture((value) => !value)}
        onScreenshot={downloadScreenshot}
        screenshotError={screenshotError}
      />
      <div className="twin-bottom-dock">
        <TwinKpis plan={plan} method={method} slotMinutes={slotMinutes} now={now} />
        <PlanPlayback
          plan={plan}
          workers={workers}
          station={playbackStation}
          slotIndex={slotIndex}
          onSlotChange={(index) => { setPreviewSlot(index); setPlaying(false); }}
          playing={playing}
          onToggle={() => setPlaying((value) => !value)}
          speed={speed}
          onSpeedChange={setSpeed}
          slotMinutes={slotMinutes}
        />
      </div>
      <SelectedStationPanel
        station={selectedStation}
        zone={selectedZone}
        worker={selectedWorker}
        status={selectedStatus}
        onClose={() => setSelectedStationId(null)}
      />
    </div>
  );
}

function PreviewCamera() {
  const { camera } = useThree();
  useLayoutEffect(() => {
    camera.position.set(4, 15, 22);
    camera.lookAt(1.5, 0.8, 1.2);
    camera.updateProjectionMatrix();
  }, [camera]);
  return null;
}

function PreviewSceneContents({ stations, zones, workers, plan, method }) {
  const floorTexture = useMemo(makeConcreteTexture, []);
  const glowTexture = useMemo(makeGlowTexture, []);
  const currentSlot = plan?.slots?.[0];
  const assignments = new Map((currentSlot?.assignments || []).map((assignment) => [assignment.worker_id, assignment.station_id]));
  if (!currentSlot) {
    workers.forEach((worker) => {
      if (worker.current_station) assignments.set(worker.id, worker.current_station);
    });
  }
  const restingIds = new Set([
    ...(currentSlot?.rest || []),
    ...workers.filter((worker) => !assignments.has(worker.id)).map((worker) => worker.id),
  ]);
  const workerById = new Map(workers.map((worker) => [worker.id, worker]));
  const positions = stations.map((station, index) => ({
    station,
    position: [REFERENCE_X[index] ?? -12 + index * 4.8, 0, 1.2],
  }));
  const zoneByName = new Map(zones.map((zone) => [zone.zone, zone]));
  const stationStatus = (station) => getStationStatus(station, zoneByName.get(station.zone), method);
  const restWorkers = [...restingIds].map((id) => workerById.get(id)).filter(Boolean);
  const restPositions = new Map(restWorkers.map((worker, index) => [
    worker.id, [-9.5 - 1.8 + index * 1.15, 0, 8.6],
  ]));
  const workerPositions = workers.map((worker, index) => {
    const stationId = assignments.get(worker.id);
    const stationEntry = positions.find((entry) => entry.station.id === stationId);
    if (stationEntry) {
      const offset = stationEntry.station.zone === "ironing" || stationEntry.station.id === "ironing" ? -0.6 : 0;
      return {
        worker,
        position: [stationEntry.position[0] + offset, 0, stationEntry.position[2] + 1.2],
      };
    }
    if (restPositions.has(worker.id)) {
      return { worker, position: restPositions.get(worker.id) };
    }
    return { worker, position: [16.5, 0, 4.5 + index], rotation: -Math.PI / 2 };
  });

  return (
    <>
      <fog attach="fog" args={["#d9dee5", 42, 90]} />
      <color attach="background" args={["#d9dee5"]} />
      <hemisphereLight args={["#ffffff", "#8a8f96", 1.15]} />
      <directionalLight castShadow position={[-12, 30, 16]} intensity={2} shadow-mapSize-width={512} shadow-mapSize-height={512} />
      <ConcreteFloor texture={floorTexture} />
      <BackWall />
      <FabricShelves />
      <LineConveyor />
      {[3.2, -3.6].map((z) => <Box key={z} size={[34, 0.02, 0.18]} position={[0.5, 0.01, z]} color="#eab308" castShadow={false} />)}
      {positions.map(({ station, position }) => {
        const status = stationStatus(station);
        const zone = zoneByName.get(station.zone);
        const heatThresholds = (method?.work_rest_table?.[station.intensity] || [])
          .map(([threshold]) => Number(threshold))
          .filter(Number.isFinite);
        const minHeat = Math.min(...heatThresholds);
        const maxHeat = Math.max(...heatThresholds);
        const wbgt = Number(zone?.wbgt_c);
        const heatLevel = zone && (zone.online === true || zone.simulated === true)
          && ["caution", "danger", "stopped"].includes(status)
          && Number.isFinite(wbgt) && Number.isFinite(minHeat) && Number.isFinite(maxHeat)
          ? Math.max(0.1, Math.min(1, (wbgt - minHeat) / Math.max(1, maxHeat - minHeat)))
          : 0;
        const isIroning = station.zone === "ironing" || station.id === "ironing";
        return (
          <group key={station.id}>
            <SewingAndPress position={[position[0] - (isIroning ? 0.6 : 0), 0, position[2]]} isIroning={isIroning} hot={status === "caution" || status === "danger"} />
            <StationHighlight station={station} position={position} status={status} />
            <HeatGlow position={position} intensity={heatLevel} texture={glowTexture} />
          </group>
        );
      })}
      <RestRoom />
      <Trolleys />
      {workerPositions.map(({ worker, position, rotation }) => (
        <WorkerModel key={worker.id} worker={worker} position={position} rotation={rotation} />
      ))}
    </>
  );
}

export function FactoryPreview({ stations = [], zones = [], workers = [], plan, method }) {
  return (
    <Canvas
      shadows
      dpr={[1, 1.5]}
      gl={{ antialias: true, powerPreference: "low-power" }}
      camera={{ position: [4, 15, 22], fov: 38, near: 0.1, far: 250 }}
      style={{ pointerEvents: "none", width: "100%", height: "100%", display: "block" }}
      aria-label="3D preview of the garment factory line"
    >
      <PreviewCamera />
      <PreviewSceneContents stations={stations} zones={zones} workers={workers} plan={plan} method={method} />
    </Canvas>
  );
}
