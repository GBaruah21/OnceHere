import React, { useEffect, useRef, useState } from 'react';

// Crop only on explicit Apply. Cancel never alters the selected file.
export function ImageCropPreview({ src, onApply, onClose }: { src: string; onApply: (src: string) => void; onClose: () => void }) {
  const img = useRef<HTMLImageElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    dialog.current?.querySelector<HTMLButtonElement>('button')?.focus();
    return () => previousFocus?.focus();
  }, []);
  const [ratio, setRatio] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [x, setX] = useState(50);
  const [y, setY] = useState(50);
  const [error, setError] = useState('');
  const [size, setSize] = useState({ width: 1, height: 1 });
  // Dragging and pinching the picture is what a thumb expects; the sliders stay
  // as the precise, accessible way to do the same thing.
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; px: number; py: number; x: number; y: number } | null>(null);
  const pinch = useRef<{ distance: number; zoom: number } | null>(null);
  const points = useRef(new Map<number, { x: number; y: number }>());
  const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    points.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (points.current.size === 2) {
      const [a, b] = [...points.current.values()];
      pinch.current = { distance: Math.hypot(a.x - b.x, a.y - b.y) || 1, zoom };
      drag.current = null;
      return;
    }
    drag.current = { id: event.pointerId, px: event.clientX, py: event.clientY, x, y };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!points.current.has(event.pointerId)) return;
    points.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinch.current && points.current.size >= 2) {
      const [a, b] = [...points.current.values()];
      const distance = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      setZoom(clamp(pinch.current.zoom * (distance / pinch.current.distance), 1, 3));
      return;
    }
    const current = drag.current;
    const frame = box.current?.getBoundingClientRect();
    if (!current || !frame || current.id !== event.pointerId) return;
    const spanX = Math.max(1, frame.width * (width - 100) / 100);
    const spanY = Math.max(1, frame.height * (height - 100) / 100);
    setX(clamp(current.x - (event.clientX - current.px) / spanX * 100, 0, 100));
    setY(clamp(current.y - (event.clientY - current.py) / spanY * 100, 0, 100));
  };
  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    points.current.delete(event.pointerId);
    if (points.current.size < 2) pinch.current = null;
    if (drag.current?.id === event.pointerId) drag.current = null;
  };
  const onWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (!event.ctrlKey && Math.abs(event.deltaY) < 4) return;
    setZoom((value) => clamp(value - event.deltaY / 500, 1, 3));
  };
  const reset = () => { setZoom(1); setX(50); setY(50); };
  const sourceRatio = size.width / size.height;
  const width = sourceRatio > ratio ? zoom * sourceRatio / ratio * 100 : zoom * 100;
  const height = sourceRatio > ratio ? zoom * 100 : zoom * ratio / sourceRatio * 100;
  const apply = () => {
    try {
      if (!img.current?.naturalWidth) throw new Error('Wait for the image to load.');
      const cropW = Math.min(size.width, size.height * ratio) / zoom;
      const cropH = cropW / ratio;
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(Math.min(cropW, 2048));
      canvas.height = Math.round(canvas.width / ratio);
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Cropping is unavailable in this browser.');
      context.drawImage(img.current, (size.width - cropW) * x / 100, (size.height - cropH) * y / 100, cropW, cropH, 0, 0, canvas.width, canvas.height);
      onApply(canvas.toDataURL('image/jpeg', 0.95));
      onClose();
    } catch {
      setError('Cannot crop this image. For external links, download the image and select the local file instead.');
    }
  };
  return <div ref={dialog} role="dialog" aria-modal="true" aria-label="Preview and crop image" onKeyDown={(event) => {
    if (event.key === 'Escape') { event.stopPropagation(); onClose(); }
    if (event.key === 'Tab') {
      const controls = dialog.current?.querySelectorAll<HTMLElement>('button, select, input');
      if (!controls?.length) return;
      const first = controls[0]; const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  }} className="fixed inset-0 z-[100] bg-black/90 flex items-center justify-center p-3">
    <div className="bg-neutral-900 text-white rounded-2xl w-full max-w-lg max-h-[94dvh] flex flex-col overflow-hidden">
      <div className="flex justify-between items-center gap-3 px-4 pt-4 pb-2 shrink-0"><h3 className="text-sm font-semibold tracking-wide">Preview and crop</h3><button autoFocus type="button" onClick={onClose} className="min-h-11 px-4 rounded-xl bg-white/10 border border-white/15 text-xs font-semibold">Cancel</button></div>
      <div className="flex-1 min-h-0 overflow-y-auto px-4 pb-2 space-y-3">
      <div
        ref={box}
        role="application"
        aria-label="Drag to move the photo, pinch or scroll to zoom"
        className="relative overflow-hidden bg-black mx-auto touch-none select-none cursor-grab active:cursor-grabbing"
        style={{ aspectRatio: ratio, width: `min(100%, ${34 * ratio}vh)` }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
      >
        <img ref={img} src={src} crossOrigin="anonymous" alt="Crop preview" onLoad={(event) => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} onError={() => setError('Image preview could not load. Try a local file.')} style={{ position: 'absolute', width: `${width}%`, height: `${height}%`, maxWidth: 'none', left: `${-(width - 100) * x / 100}%`, top: `${-(height - 100) * y / 100}%` }} />
      </div>
      <div className="flex items-center justify-between gap-2">
      <label className="block text-xs text-neutral-300">Shape <select value={ratio} onChange={(event) => setRatio(Number(event.target.value))} className="bg-neutral-800 border border-white/10 rounded-lg p-2 ml-2 text-xs text-white"><option value={1}>Square</option><option value={4 / 3}>Landscape 4:3</option><option value={16 / 9}>Wide 16:9</option><option value={3 / 4}>Portrait 3:4</option></select></label>
        <button type="button" onClick={reset} className="min-h-11 px-4 rounded-xl bg-neutral-800 border border-white/15 text-xs font-semibold">Reset</button>
      </div>
      {([{ name: 'Zoom', value: zoom, min: 1, max: 3, step: 0.01, set: setZoom }, { name: 'Horizontal position', value: x, min: 0, max: 100, step: 1, set: setX }, { name: 'Vertical position', value: y, min: 0, max: 100, step: 1, set: setY }]).map(control => <label key={control.name} className="block text-xs text-neutral-300">{control.name}<input className="block w-full min-h-11 accent-amber-400" type="range" min={control.min} max={control.max} step={control.step} value={control.value} onChange={event => control.set(Number(event.target.value))} /></label>)}
      {error && <p role="alert" className="text-rose-300">{error}</p>}
      </div>
      <div className="px-4 pt-2 pb-4 space-y-2 shrink-0 border-t border-white/10 bg-neutral-900">
        <button type="button" onClick={apply} className="w-full min-h-11 bg-amber-400 hover:brightness-110 text-black rounded-xl text-sm font-bold">Apply crop to selected image</button>
        <p className="text-[11px] leading-4 text-neutral-400">This changes the selection, not the original file on your device. Save the memory to keep this crop.</p>
      </div>
    </div>
  </div>;
}
