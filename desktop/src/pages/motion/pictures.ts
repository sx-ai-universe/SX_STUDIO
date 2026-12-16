import { useEffect, useRef, useState } from "react";
import { mgLayerImage, type MgComp } from "../../services/engine";
import { counterTexts, pictureColors, pictureKey, type Pic, type Pics } from "./model";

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
      if (l.type === "shape" || (l.type === "image" && !l.image?.asset_id)) continue;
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
