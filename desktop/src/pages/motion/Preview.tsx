import { useEffect, useRef, useState } from "react";
import type { MgComp } from "../../services/engine";
import { drawFrame } from "./model";
import { usePictures } from "./pictures";

/** A small live preview of a composition: a still at 45%, playing while hovered (or always with `play`). */
export function Preview({ comp, play = false, className = "" }: { comp: MgComp; play?: boolean; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState(false);
  const [seen, setSeen] = useState(false);
  const { pics, version } = usePictures(seen ? comp : null, 250);
  useEffect(() => {   // pictures are asked for only once the card is on screen
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setSeen(true), { rootMargin: "200px" });
    if (box.current) io.observe(box.current);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    const c = ref.current;
    if (!c || !seen) return;
    const w = c.clientWidth || 300, dpr = window.devicePixelRatio || 1;
    const s = (w / comp.width) * dpr;
    c.width = Math.round(comp.width * s); c.height = Math.round(comp.height * s);
    const ctx = c.getContext("2d")!;
    if (!(hover || play)) { drawFrame(ctx, comp, comp.duration * 0.45, s, pics); return; }
    let raf = 0;
    const t0 = performance.now();
    const tick = () => { drawFrame(ctx, comp, ((performance.now() - t0) / 1000) % comp.duration, s, pics); raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [comp, hover, play, version, pics, seen]);
  return (
    <div ref={box} className={`checker relative overflow-hidden ${className}`} style={{ aspectRatio: `${comp.width}/${comp.height}` }}
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <canvas ref={ref} className="absolute inset-0 w-full h-full" />
    </div>
  );
}
