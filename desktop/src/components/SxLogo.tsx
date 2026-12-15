/** SX mark used in the sidebar. */
export function SxMark({ size = 44 }: { size?: number }) {
  return (
    <div
      className="grid place-items-center rounded-xl font-extrabold text-white shadow-lg shrink-0"
      style={{
        width: size, height: size, fontSize: size * 0.42,
        background: "linear-gradient(135deg, #7c3aed 0%, #c026d3 60%, #ec4899 100%)",
        boxShadow: "0 6px 20px rgba(168, 85, 247, 0.45)",
      }}
    >
      SX
    </div>
  );
}

/** Large 3D-style SX artwork for the welcome card (pure SVG, no image files). */
export function SxHeroArt() {
  return (
    <svg viewBox="0 0 420 260" className="w-full h-full" aria-hidden>
      <defs>
        <linearGradient id="cube" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#f0abfc" />
          <stop offset="0.45" stopColor="#a855f7" />
          <stop offset="1" stopColor="#4f46e5" />
        </linearGradient>
        <linearGradient id="side" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#7c3aed" />
          <stop offset="1" stopColor="#312e81" />
        </linearGradient>
        <linearGradient id="ring" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#ec4899" stopOpacity="0.2" />
          <stop offset="0.5" stopColor="#f0abfc" />
          <stop offset="1" stopColor="#60a5fa" stopOpacity="0.4" />
        </linearGradient>
        <linearGradient id="wave" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#6d28d9" stopOpacity="0" />
          <stop offset="0.5" stopColor="#8b5cf6" stopOpacity="0.55" />
          <stop offset="1" stopColor="#c026d3" stopOpacity="0.75" />
        </linearGradient>
        <filter id="glow" x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="8" result="b" />
          <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
      </defs>
      <path d="M0 230 C 90 170, 180 250, 280 200 S 400 150, 420 170 L420 260 L0 260Z" fill="url(#wave)" />
      <ellipse cx="225" cy="150" rx="185" ry="48" fill="none" stroke="url(#ring)" strokeWidth="10" transform="rotate(-12 225 150)" />
      <g filter="url(#glow)" transform="rotate(-10 225 115)">
        <path d="M160 40 h130 a26 26 0 0 1 26 26 v100 l-22 22 h-134 a26 26 0 0 1 -26 -26 v-96 z" fill="url(#side)" />
        <rect x="140" y="30" width="150" height="140" rx="30" fill="url(#cube)" />
        <rect x="150" y="38" width="130" height="40" rx="18" fill="white" opacity="0.18" />
        <text x="215" y="128" textAnchor="middle" fontSize="70" fontWeight="900" fill="white"
          fontFamily="Segoe UI, Inter, sans-serif" style={{ letterSpacing: -3 }}>SX</text>
      </g>
    </svg>
  );
}
