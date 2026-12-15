import { useMemo } from "react";

const avatarBackgrounds = ["#173C2A", "#12263A", "#3A1E10", "#292044", "#3D2433", "#263A20"];
const skinTones = ["#F2C6A0", "#D99B6C", "#A96D48", "#754B3A", "#E0AE83"];
const clothingTones = ["#5CBF91", "#8CC3F2", "#FF8A3D", "#9B86DB", "#C8F169", "#E07E8A"];

function hashString(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function WorkerAvatar({ id, name, size = 40 }) {
  const hash = useMemo(() => hashString(String(id || name || "sample")), [id, name]);
  const background = avatarBackgrounds[hash % avatarBackgrounds.length];
  const skin = skinTones[(hash >>> 3) % skinTones.length];
  const shirt = clothingTones[(hash >>> 6) % clothingTones.length];
  const scarf = (hash >>> 9) % 4 === 0;
  return (
    <svg
      role="img"
      aria-label={name || "Sample worker"}
      width={size}
      height={size}
      viewBox="0 0 48 48"
      className="worker-avatar"
    >
      <circle cx="24" cy="24" r="24" fill={background} />
      <path d="M7 48c1-10 7-15 17-15s16 5 17 15" fill={shirt} />
      {scarf && <path d="M12 19c0-10 5-15 12-15s12 5 12 15v7H12z" fill="#8068B9" />}
      <path d="M16 20c0-7 3-11 8-11s8 4 8 11v4c0 6-4 10-8 10s-8-4-8-10z" fill={skin} />
      {!scarf && <path d="M15 20c0-10 4-15 10-15 6 0 10 5 9 14-2-2-4-5-5-8-3 4-8 6-14 6z" fill="#2A211E" />}
      {scarf && <path d="M15 22c1-9 4-14 9-14s8 5 9 14c-2-4-5-6-9-6s-7 2-9 6" fill="#B5A2E7" />}
      <path d="M19 30h10v7H19z" fill={skin} />
    </svg>
  );
}

export function StationIllustration({ station, hot = false }) {
  const id = typeof station === "string" ? station : station?.id;
  const common = { viewBox: "0 0 140 100", role: "img", "aria-label": `${id || "Sewing"} station illustration` };
  if (id === "collar") return <svg {...common}><path fill="#56A9E8" d="M38 20 57 10l13 9 13-9 20 10 20 17-13 13-10-9v48H42V41l-10 9-12-13z" /><path fill="#F5F7F1" d="m57 10 13 9 13-9-13 25z" /><path fill="#D9F0FF" d="M68 35h5v44h-5z" /><circle cx="70" cy="51" r="2.5" fill="#fff" /><circle cx="70" cy="65" r="2.5" fill="#fff" /></svg>;
  if (id === "sleeve") return <svg {...common}><path fill="#9A86DD" d="M28 15h62l25 42-19 12-18-29-1 48H34V34z" /><path d="M74 42 61 85" fill="none" stroke="#E8E2FF" strokeDasharray="4 4" strokeWidth="3" /><path fill="#D7CEFF" d="M36 13h26v6H36z" /></svg>;
  if (id === "button") return <svg {...common}><circle cx="54" cy="50" r="34" fill="#F2C14E" /><circle cx="54" cy="50" r="26" fill="none" stroke="#D39D26" strokeWidth="5" /><g fill="#8A661B"><circle cx="44" cy="40" r="4" /><circle cx="64" cy="40" r="4" /><circle cx="44" cy="60" r="4" /><circle cx="64" cy="60" r="4" /></g><path d="m93 19 29 60" fill="none" stroke="#CFD9D3" strokeLinecap="round" strokeWidth="6" /><circle cx="91" cy="17" r="7" fill="none" stroke="#CFD9D3" strokeWidth="4" /></svg>;
  if (id === "ironing") return <svg {...common}><path d="M42 25c-8-8 7-11 0-20m22 20c-8-8 7-11 0-20m22 20c-8-8 7-11 0-20" fill="none" stroke="#FFB27A" strokeLinecap="round" strokeWidth="4" className={hot ? "steam steam-hot" : "steam"} /><path d="M23 63c5-18 17-27 40-27h30c12 0 19 9 20 22v13H23z" fill="#FF8A3D" /><path d="M51 36c1-12 10-19 25-19h17c10 0 16 6 18 17" fill="none" stroke="#273B32" strokeLinecap="round" strokeWidth="8" /><path d="M18 72h99c8 0 11 9 4 12H27c-11 0-16-6-9-12" fill="#CCD6D0" /><circle cx="86" cy="51" r="6" fill="#FFE4C9" /></svg>;
  if (id === "finishing") return <svg {...common}><rect x="17" y="71" width="106" height="16" rx="5" fill="#358D67" /><path d="M35 67 52 27l20 16 20-16 17 40z" fill="#F2F4EE" /><path d="m52 27 20 16 20-16" fill="none" stroke="#4DAA7E" strokeWidth="4" /><circle cx="101" cy="27" r="10" fill="none" stroke="#D6E4DC" strokeWidth="4" /><path d="m92 35 25-27m-20 1 16 22" fill="none" stroke="#D6E4DC" strokeLinecap="round" strokeWidth="4" /></svg>;
  if (id === "packing") return <svg {...common}><path d="m26 35 43-22 44 22v48L69 96 26 74z" fill="#C99458" /><path d="m26 35 43 23 44-23M69 58v38" fill="none" stroke="#E0B77F" strokeWidth="4" /><path d="m50 23 43 24v21" fill="none" stroke="#F0D8B1" strokeWidth="8" /></svg>;
  return <svg {...common}><rect x="25" y="29" width="78" height="48" rx="8" fill="#4B705B" /><path d="M17 79h102v9H17z" fill="#96AB9D" /><path d="M48 29V17h36v12M59 43h19" fill="none" stroke="#D7E4DC" strokeWidth="5" /><circle cx="91" cy="43" r="5" fill="#C8F169" /></svg>;
}

function SvgFrame({ label, children }) {
  return <svg viewBox="0 0 120 90" role="img" aria-label={label}>{children}</svg>;
}

export function Esp32Board() {
  return <SvgFrame label="ESP32 and DHT22 sensor"><rect x="15" y="18" width="66" height="54" rx="5" fill="#17261F" stroke="#C8F169" strokeWidth="2" /><rect x="27" y="30" width="42" height="28" rx="3" fill="#8FA99B" /><text x="48" y="48" textAnchor="middle" fill="#0A1311" fontSize="10">ESP32</text><rect x="87" y="31" width="17" height="30" rx="2" fill="#E9F1EC" /><path d="M91 37h9m-9 5h9m-9 5h9m-9 5h9" stroke="#43594D" /><path d="M21 12v-5m10 5V7m10 5V7m10 5V7m10 5V7m10 5V7M21 78v5m10-5v5m10-5v5m10-5v5m10-5v5m10-5v5" stroke="#F2C14E" strokeWidth="2" /></SvgFrame>;
}

export function CloudMqtt() {
  return <SvgFrame label="MQTT message broker"><path d="M32 66h55a17 17 0 0 0 1-34 25 25 0 0 0-48-2A18 18 0 0 0 32 66z" fill="#23496A" stroke="#8CC3F2" strokeWidth="3" /><text x="58" y="53" textAnchor="middle" fill="#E9F1EC" fontSize="13" fontWeight="700">MQTT</text></SvgFrame>;
}

export function ServerStack() {
  return <SvgFrame label="FastAPI server"><g fill="#13221D" stroke="#5ED494" strokeWidth="3"><rect x="22" y="15" width="76" height="20" rx="5" /><rect x="22" y="39" width="76" height="20" rx="5" /><rect x="22" y="63" width="76" height="15" rx="5" /></g><g fill="#5ED494"><circle cx="33" cy="25" r="3" /><circle cx="33" cy="49" r="3" /><circle cx="33" cy="71" r="3" /></g><path d="M45 25h39m-39 24h39m-39 22h39" stroke="#527A63" strokeWidth="4" strokeLinecap="round" /></SvgFrame>;
}

export function OptimizerGear() {
  return <SvgFrame label="Heat-aware optimizer"><circle cx="60" cy="45" r="24" fill="none" stroke="#C8F169" strokeWidth="5" /><circle cx="60" cy="45" r="8" fill="#C8F169" />{Array.from({ length: 8 }, (_, index) => <rect key={index} x="57" y="8" width="6" height="13" rx="2" fill="#C8F169" transform={`rotate(${index * 45} 60 45)`} />)}</SvgFrame>;
}

export function DatabaseCylinder() {
  return <SvgFrame label="Neon Postgres database"><path d="M27 21c0-9 66-9 66 0v48c0 9-66 9-66 0z" fill="#272044" stroke="#A996EA" strokeWidth="3" /><ellipse cx="60" cy="21" rx="33" ry="10" fill="#34295D" stroke="#A996EA" strokeWidth="3" /><path d="M27 44c0 10 66 10 66 0m-66 17c0 10 66 10 66 0" fill="none" stroke="#A996EA" strokeWidth="3" /></SvgFrame>;
}

export function LaptopDashboard() {
  return <SvgFrame label="Supervisor dashboard"><rect x="23" y="12" width="74" height="52" rx="5" fill="#101C18" stroke="#E9F1EC" strokeWidth="3" /><rect x="31" y="20" width="58" height="36" rx="2" fill="#173C2A" /><rect x="36" y="25" width="48" height="7" rx="2" fill="#3A1E10" /><rect x="36" y="36" width="28" height="15" rx="2" fill="#C8F169" /><rect x="69" y="36" width="15" height="15" rx="2" fill="#8CC3F2" /><path d="M13 68h94l-9 8H22z" fill="#AEBEB5" /></SvgFrame>;
}

export function HeatGauge({ value = 0, thresholds = [], label = "WBGT" }) {
  const sorted = [...thresholds].sort((a, b) => a[0] - b[0]);
  const low = Math.min(20, sorted[0]?.[0] ?? 24);
  const high = Math.max(40, (sorted.at(-1)?.[0] ?? 32) + 8);
  const boundaries = [low, ...sorted.map(([threshold]) => threshold), high]
    .filter((point, index, list) => index === 0 || point > list[index - 1]);
  const colors = ["var(--safe)", "var(--caution)", "var(--danger)", "var(--extreme)"];
  const point = (angle, radius = 82) => ({
    x: 110 + radius * Math.cos((angle * Math.PI) / 180),
    y: 112 + radius * Math.sin((angle * Math.PI) / 180),
  });
  const arcs = boundaries.slice(0, -1).map((from, index) => {
    const to = boundaries[index + 1];
    const startAngle = 180 + ((from - low) / (high - low)) * 180;
    const endAngle = 180 + ((to - low) / (high - low)) * 180;
    const start = point(startAngle);
    const end = point(endAngle);
    return {
      d: `M ${start.x} ${start.y} A 82 82 0 0 1 ${end.x} ${end.y}`,
      color: colors[Math.min(index, colors.length - 1)],
    };
  });
  const clamped = Math.min(high, Math.max(low, Number(value) || low));
  const angle = 180 + ((clamped - low) / (high - low)) * 180;
  const needle = point(angle, 61);
  return (
    <div className="gauge-wrap">
      <svg viewBox="0 0 220 145" role="img" aria-label={`${label} ${Number(value).toFixed(1)} degrees`}>
        {arcs.map((arc, index) => <path key={index} d={arc.d} fill="none" stroke={arc.color} strokeWidth="17" strokeLinecap="butt" />)}
        {sorted.map(([threshold], index) => {
          const tickAngle = 180 + ((threshold - low) / (high - low)) * 180;
          const inner = point(tickAngle, 88);
          const outer = point(tickAngle, 97);
          const text = point(tickAngle, 108);
          return <g key={`${threshold}-${index}`}><path d={`M${inner.x} ${inner.y}L${outer.x} ${outer.y}`} stroke="var(--muted)" strokeWidth="2" /><text x={text.x} y={text.y} fill="var(--muted)" fontSize="9" textAnchor="middle">{threshold}</text></g>;
        })}
        <path d={`M110 112L${needle.x} ${needle.y}`} stroke="var(--text)" strokeWidth="4" strokeLinecap="round" />
        <circle cx="110" cy="112" r="7" fill="var(--text)" />
      </svg>
      <div className="gauge-value">{Number(value).toFixed(1)}°</div>
      <div className="gauge-caption">{label} · thresholds from backend work/rest table</div>
    </div>
  );
}
