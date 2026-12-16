import { useEffect, useRef, useState } from "react";
import { mediaUrl, mgLayerImage, mgTextUnits, type Asset, type MgComp } from "../../services/engine";
import { animated, counterTexts, pictureColors, pictureKey, unitsKey, type Pic, type Pics } from "./model";

const shared: Pics = new Map();      // pictures are kept across previews and pages (same text = same picture)
const order: string[] = [];
const MAX = 900;

function remember(key: string, pic: Pic) {
  shared.set(key, pic);
  order.push(key);
  while (order.length > MAX) shared.delete(order.shift()!);
}

/** Text and image pictures of a composition, drawn by the engine (correct Bangla shaping), fetched as needed.
 *  `version` changes whenever a new picture arrives; `missing` = characters the chosen fonts cannot draw. */
export function usePictures(comp: MgComp | null, delay = 120) {
  const [version, setVersion] = useState(0);
  const [missing, setMissing] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(new Set<string>());
  const failed = useRef(new Set<string>());  // not asked again (a missing image file), until the layer changes
  useEffect(() => {
    if (!comp) return;
    let stop = false;
    const want: [string, string, string | undefined, string | undefined][] = [];
    for (const l of comp.layers) {
      if (animated(l)) {   // the text animator's letters (cut by the engine: Bangla conjuncts stay whole)
        const k = unitsKey(l);
        if (!shared.has(k) && !busy.current.has(k) && !failed.current.has(k)) want.push([k, l.id, undefined, "\u0000units"]);
      }
      if (l.type === "shape" || l.type === "particles" || l.type === "video" || l.type === "audio" || (l.type === "image" && !l.image?.asset_id)) continue;
      const colors = l.type === "text" ? pictureColors(l) : [undefined];
      const texts = l.text?.counter ? counterTexts(l, comp.fps) : [undefined];   // a counter: one picture per number shown
      for (const c of colors) for (const tx of texts) {
        const k = pictureKey(l, c, tx);
        if (!shared.has(k) && !busy.current.has(k) && !failed.current.has(k)) want.push([k, l.id, c, tx]);
      }
    }
    if (!want.length) return;
    const timer = setTimeout(async () => {
      let miss = 0;
      let next = 0;
      const one = async ([k, id, c, tx]: (typeof want)[number]) => {
        if (stop || shared.has(k) || busy.current.has(k)) return;
        busy.current.add(k);
        try {
          if (tx === "\u0000units") {
            const r = await mgTextUnits(comp, id);
            const units = await Promise.all(r.units.map(async (u) => {
              const img = new Image(); img.src = "data:image/png;base64," + u.png; await img.decode();
              return { img, x: u.x, y: u.y, w: u.w, h: u.h };
            }));
            remember(k, { img: units[0]?.img ?? new Image(), w: r.w, h: r.h, scale: r.scale, units });
            return;
          }
          const src = tx === undefined ? comp : { ...comp, layers: comp.layers.map((l) => (l.id === id ? { ...l, text: { ...l.text!, text: tx, counter: null } } : l)) };
          const r = await mgLayerImage(src, id, c);
          const img = new Image();
          img.src = r.url;
          await img.decode();
          remember(k, { img, w: img.naturalWidth, h: img.naturalHeight, scale: r.scale });
          miss = Math.max(miss, r.missing);
          setError(null);
        } catch (e) { failed.current.add(k); setError(e instanceof Error ? e.message : String(e)); }
        finally { busy.current.delete(k); }
      };
      // at most 6 at once (a counter can need a hundred small pictures)
      await Promise.all(Array.from({ length: Math.min(6, want.length) }, async () => { while (!stop && next < want.length) await one(want[next++]); }));
      if (!stop) { setMissing(miss); setVersion((v) => v + 1); }
    }, delay);
    return () => { stop = true; clearTimeout(timer); };
  }, [comp, delay, version]);
  return { pics: shared, version, missing, error };
}

/** Video and audio layers in the editor: one <video>/<audio> per layer, kept at the playhead (seeking when paused,
 *  playing with sound when the editor plays). Video frames go into `pics` as `vid|<layer id>`. */
export function useMedia(comp: MgComp, t: number, playing: boolean, assets: Asset[] | null, pics: Pics, redraw: () => void) {
  const els = useRef(new Map<string, { el: HTMLVideoElement | HTMLAudioElement; src: string }>());
  useEffect(() => {
    const live = new Set<string>();
    for (const l of comp.layers) {
      const m = l.video ?? l.audio;
      if (!m) continue;
      const a = assets?.find((x) => x.id === m.asset_id);
      const src = mediaUrl(a?.urls.proxy ?? a?.urls.original);
      if (!a || !src) continue;
      live.add(l.id);
      let e = els.current.get(l.id);
      if (!e || e.src !== src) {
        e?.el.pause();
        const el = l.video ? document.createElement("video") : document.createElement("audio");
        el.preload = "auto"; el.src = src; el.crossOrigin = "anonymous";
        if (el instanceof HTMLVideoElement) {
          el.muted = true; el.playsInline = true;
          const put = () => { pics.set(`vid|${l.id}`, { img: el, w: a.width ?? el.videoWidth, h: a.height ?? el.videoHeight, scale: 1 }); redraw(); };
          el.addEventListener("loadeddata", put); el.addEventListener("seeked", put);
        }
        e = { el, src };
        els.current.set(l.id, e);
      }
      // keep it at the playhead
      const el = e.el, local = m.offset + t - l.start, on = !l.hidden && l.start <= t && t < l.end;
      el.volume = Math.min(1, m.volume);
      el.muted = !playing || (l.video ? l.video.muted : false);
      if (playing && on) {
        if (Math.abs(el.currentTime - local) > 0.25) el.currentTime = local;
        if (el.paused) el.play().catch(() => undefined);
      } else {
        if (!el.paused) el.pause();
        if (on && Math.abs(el.currentTime - local) > 0.02) el.currentTime = Math.max(0, local);
      }
    }
    for (const [id, e] of els.current) if (!live.has(id)) { e.el.pause(); els.current.delete(id); pics.delete(`vid|${id}`); }
  }, [comp, t, playing, assets, pics, redraw]);
  useEffect(() => () => { for (const e of els.current.values()) e.el.pause(); }, []);
}
