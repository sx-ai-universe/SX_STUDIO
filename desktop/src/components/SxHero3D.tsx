/** Welcome-card artwork: a real 3D SX block that spins inside tilted glowing orbit rings (CSS 3D, no images). */
const S = 128; // block edge in px
const FACES: { t: string; bg: string; label?: boolean }[] = [
  { t: `translateZ(${S / 2}px)`, bg: "linear-gradient(135deg,#f0abfc,#a855f7 45%,#4f46e5)", label: true },
  { t: `rotateY(180deg) translateZ(${S / 2}px)`, bg: "linear-gradient(135deg,#f0abfc,#a855f7 45%,#4f46e5)", label: true },
  { t: `rotateY(90deg) translateZ(${S / 2}px)`, bg: "linear-gradient(135deg,#c026d3,#6d28d9)" , label: true },
  { t: `rotateY(-90deg) translateZ(${S / 2}px)`, bg: "linear-gradient(135deg,#c026d3,#6d28d9)", label: true },
  { t: `rotateX(90deg) translateZ(${S / 2}px)`, bg: "linear-gradient(135deg,#fae8ff,#d8b4fe)" },
  { t: `rotateX(-90deg) translateZ(${S / 2}px)`, bg: "#312e81" },
];

function Ring({ size, tilt, speed, colors, dot, reverse }: { size: number; tilt: string; speed: number; colors: string; dot: string; reverse?: boolean }) {
  return (
    <div className="absolute left-1/2 top-1/2" style={{ width: size, height: size, marginLeft: -size / 2, marginTop: -size / 2, transform: tilt, transformStyle: "preserve-3d" }}>
      <div className="absolute inset-0 rounded-full" style={{
        transformStyle: "preserve-3d",
        animation: `sx-spin-z ${speed}s linear infinite ${reverse ? "reverse" : ""}`,
      }}>
        <div className="absolute inset-0 rounded-full" style={{
          background: `conic-gradient(${colors})`,
          WebkitMask: "radial-gradient(farthest-side, transparent calc(100% - 7px), #000 calc(100% - 6px))",
          mask: "radial-gradient(farthest-side, transparent calc(100% - 7px), #000 calc(100% - 6px))",
        }} />
        <div className="absolute left-1/2 -top-[7px] w-[18px] h-[18px] -ml-[9px] rounded-full"
          style={{ background: dot, boxShadow: `0 0 18px 6px ${dot}` }} />
      </div>
    </div>
  );
}

export function SxHero3D() {
  return (
    <div className="sx-anim sx-idle relative w-full h-full" style={{ perspective: "1100px" }} aria-hidden>
      {/* soft light + wave at the bottom */}
      <div className="absolute left-1/2 top-1/2 w-[420px] h-[260px] -ml-[210px] -mt-[110px] rounded-full bg-fuchsia-500/25 blur-3xl" />
      <svg viewBox="0 0 420 260" preserveAspectRatio="none" className="absolute inset-0 w-full h-full">
        <defs>
          <linearGradient id="hero-wave" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor="#6d28d9" stopOpacity="0" />
            <stop offset="0.5" stopColor="#8b5cf6" stopOpacity="0.5" />
            <stop offset="1" stopColor="#c026d3" stopOpacity="0.7" />
          </linearGradient>
        </defs>
        <path d="M0 235 C 90 180, 180 255, 280 210 S 400 165, 420 180 L420 260 L0 260Z" fill="url(#hero-wave)" />
      </svg>
      {/* one shared 3D space so the rings really pass in front of and behind the block */}
      <div className="absolute left-1/2 top-1/2 w-0 h-0" style={{ transformStyle: "preserve-3d", animation: "sx-bob 6s ease-in-out infinite" }}>
        <Ring size={330} tilt="rotateX(76deg) rotateY(-8deg)" speed={9}
          colors="#ec489933, #f0abfc, #60a5fa, #a855f7, #ec489933" dot="#f0abfc" />
        <Ring size={250} tilt="rotateX(70deg) rotateY(28deg)" speed={13} reverse
          colors="#60a5fa22, #22d3ee, #a78bfa, #60a5fa22" dot="#67e8f9" />
        {/* a fixed 3D angle, so it already looks 3D while standing still */}
        <div className="absolute" style={{ width: S, height: S, left: -S / 2, top: -S / 2, transformStyle: "preserve-3d", transform: "rotateY(-32deg)" }}>
        <div className="absolute inset-0" style={{ transformStyle: "preserve-3d", animation: "sx-spin-y 14s linear infinite" }}>
          {FACES.map((f, i) => (
            <div key={i} className="absolute inset-0 rounded-[26px] grid place-items-center border border-white/30"
              style={{ transform: f.t, background: f.bg, boxShadow: "inset 0 0 30px rgba(255,255,255,.25), inset 0 -10px 30px rgba(49,46,129,.45)" }}>
              {f.label && (
                <span className="font-black text-white select-none" style={{
                  fontSize: 58, letterSpacing: -3, fontFamily: "Segoe UI, Inter, sans-serif",
                  textShadow: "1px 1px 0 #e9d5ff, 2px 2px 0 #c4b5fd, 3px 3px 0 #a78bfa, 4px 4px 0 #8b5cf6, 5px 5px 0 #7c3aed, 6px 6px 0 #6d28d9, 10px 12px 18px rgba(30,0,60,.55)",
                }}>SX</span>
              )}
              <span className="absolute top-2 left-3 right-3 h-8 rounded-2xl bg-white/20" />
            </div>
          ))}
        </div>
        </div>
      </div>
    </div>
  );
}
