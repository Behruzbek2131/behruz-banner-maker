import React, { useCallback, useEffect, useRef, useState } from 'react';
import './Banner.css';

/* ---------- Constants ---------- */
// YouTube channel banner: upload size 2560x1440
const W = 2560;
const H = 1440;
// The on-screen editor renders at half size; export renders at full size.
const PW = 1280;
const PH = 720;
const K = PW / W;
// Official safe areas (all share the same height, centered vertically)
const SAFE_H = 423;
const SAFE_ALL = 1546; // visible on every device
const SAFE_TABLET = 1855;
const SAFE_DESKTOP = 2560;

const MIN_ZOOM = 1; // 1 = image just covers the banner
const MAX_ZOOM = 5;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/* ---------- Pure helpers ---------- */
// Scale at which the image exactly covers the banner, times zoom.
const getScale = (img, zoom) =>
  Math.max(W / img.naturalWidth, H / img.naturalHeight) * zoom;

// Keep the image covering the whole banner (never leaves empty edges).
const constrain = (img, v) => {
  const s = getScale(img, v.zoom);
  const hw = (img.naturalWidth * s) / 2;
  const hh = (img.naturalHeight * s) / 2;
  v.cx = clamp(v.cx, W - hw, hw);
  v.cy = clamp(v.cy, H - hh, hh);
};

// Client coordinates -> banner coordinates (2560x1440 space)
const toBanner = (el, clientX, clientY) => {
  const r = el.getBoundingClientRect();
  return [((clientX - r.left) / r.width) * W, ((clientY - r.top) / r.height) * H];
};

// Draws the banner at scale k onto ctx (k = 1 -> 2560x1440)
const drawBanner = (ctx, img, v, k, w, h, quality) => {
  const s = getScale(img, v.zoom) * k;
  const dw = img.naturalWidth * s;
  const dh = img.naturalHeight * s;
  ctx.fillStyle = '#ffffff'; // JPEG has no transparency
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = quality;
  ctx.drawImage(img, v.cx * k - dw / 2, v.cy * k - dh / 2, dw, dh);
};

const DEVICE_PREVIEW_W = 640;
const previewH = (safeW) => Math.round((DEVICE_PREVIEW_W * SAFE_H) / safeW);

/* ---------- Component ---------- */
const YoutubeBannerMaker = () => {
  const stageRef = useRef(null);
  const canvasRef = useRef(null);
  const deskRef = useRef(null);
  const tabRef = useRef(null);
  const mobRef = useRef(null);

  const imgRef = useRef(null);
  const viewRef = useRef({ zoom: 1, cx: W / 2, cy: H / 2 });
  const drawRaf = useRef(0);
  const zoomRaf = useRef(0);
  const pointers = useRef(new Map());

  const [hasImage, setHasImage] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [showSafe, setShowSafe] = useState(true);
  const [format, setFormat] = useState('jpg');
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [fileHover, setFileHover] = useState(false);
  const [exporting, setExporting] = useState(false);

  /* ----- Rendering (batched with requestAnimationFrame) ----- */
  const paint = useCallback(() => {
    drawRaf.current = 0;
    const img = imgRef.current;
    const canvas = canvasRef.current;
    if (!img || !canvas) return;

    drawBanner(canvas.getContext('2d'), img, viewRef.current, K, PW, PH, 'medium');

    // Live device previews: crops of the editor canvas
    const crops = [
      [deskRef.current, SAFE_DESKTOP],
      [tabRef.current, SAFE_TABLET],
      [mobRef.current, SAFE_ALL],
    ];
    for (const [c, safeW] of crops) {
      if (!c) continue;
      const cx = c.getContext('2d');
      cx.imageSmoothingQuality = 'medium';
      cx.drawImage(
        canvas,
        ((W - safeW) / 2) * K,
        ((H - SAFE_H) / 2) * K,
        safeW * K,
        SAFE_H * K,
        0,
        0,
        c.width,
        c.height
      );
    }
  }, []);

  const schedule = useCallback(() => {
    if (!drawRaf.current) drawRaf.current = requestAnimationFrame(paint);
  }, [paint]);

  // Device preview canvases mount after the first image is loaded
  useEffect(() => {
    if (hasImage) schedule();
  }, [hasImage, schedule]);

  // Cancel pending frames on unmount
  useEffect(
    () => () => {
      cancelAnimationFrame(drawRaf.current);
      cancelAnimationFrame(zoomRaf.current);
    },
    []
  );

  // A file dropped outside the editor must not make the browser open it
  useEffect(() => {
    const stop = (e) => {
      if (e.dataTransfer && e.dataTransfer.types.includes('Files')) e.preventDefault();
    };
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    return () => {
      window.removeEventListener('dragover', stop);
      window.removeEventListener('drop', stop);
    };
  }, []);

  /* ----- Loading ----- */
  const loadFile = useCallback(
    (file) => {
      if (!file) return;
      if (!file.type.startsWith('image/')) {
        setError('Iltimos, rasm faylini tanlang (JPG, PNG, WebP...).');
        return;
      }
      setError('');
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url); // free the blob, the decoded image stays
        if (!img.naturalWidth || !img.naturalHeight) {
          setError("Rasmni ochib bo'lmadi. Boshqa fayl tanlang.");
          return;
        }
        imgRef.current = img;
        viewRef.current = { zoom: 1, cx: W / 2, cy: H / 2 };
        setZoom(1);
        setHasImage(true);
        schedule();
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        setError("Rasmni ochib bo'lmadi. Boshqa fayl tanlang.");
      };
      img.src = url;
    },
    [schedule]
  );

  const onFileInput = (e) => {
    loadFile(e.target.files[0]);
    e.target.value = ''; // allow re-selecting the same file
  };

  /* ----- Zoom ----- */
  // Zoom around a focal point (banner coordinates) so it stays under the finger/cursor
  const applyZoom = useCallback(
    (nextZoom, fx = W / 2, fy = H / 2) => {
      const img = imgRef.current;
      if (!img) return;
      const v = viewRef.current;
      const z = clamp(nextZoom, MIN_ZOOM, MAX_ZOOM);
      const ratio = z / v.zoom;
      v.cx = fx + (v.cx - fx) * ratio;
      v.cy = fy + (v.cy - fy) * ratio;
      v.zoom = z;
      constrain(img, v);
      setZoom(z);
      schedule();
    },
    [schedule]
  );

  // Smooth eased zoom for buttons / keyboard
  const animateZoom = useCallback(
    (target) => {
      cancelAnimationFrame(zoomRaf.current);
      const to = clamp(target, MIN_ZOOM, MAX_ZOOM);
      const step = () => {
        const cur = viewRef.current.zoom;
        const diff = to - cur;
        if (Math.abs(diff) < 0.002) {
          applyZoom(to);
          zoomRaf.current = 0;
          return;
        }
        applyZoom(cur + diff * 0.2);
        zoomRaf.current = requestAnimationFrame(step);
      };
      zoomRaf.current = requestAnimationFrame(step);
    },
    [applyZoom]
  );

  const resetView = () => {
    cancelAnimationFrame(zoomRaf.current);
    viewRef.current = { zoom: 1, cx: W / 2, cy: H / 2 };
    setZoom(1);
    schedule();
  };

  // Mouse wheel zoom (needs a non-passive listener to prevent page scroll)
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e) => {
      if (!imgRef.current) return;
      e.preventDefault();
      cancelAnimationFrame(zoomRaf.current);
      const [fx, fy] = toBanner(el, e.clientX, e.clientY);
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      applyZoom(viewRef.current.zoom * Math.exp(-dy * 0.0015), fx, fy);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [applyZoom]);

  /* ----- Pointer gestures: drag (1 pointer), pinch + pan (2 pointers) ----- */
  const onPointerDown = (e) => {
    if (!imgRef.current) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    cancelAnimationFrame(zoomRaf.current);
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    setDragging(true);
  };

  const onPointerMove = (e) => {
    const img = imgRef.current;
    const last = pointers.current.get(e.pointerId);
    if (!img || !last) return;

    const v = viewRef.current;
    const f = W / stageRef.current.getBoundingClientRect().width;
    const before = [...pointers.current.values()];
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const now = [...pointers.current.values()];

    if (now.length === 1) {
      v.cx += (e.clientX - last.x) * f;
      v.cy += (e.clientY - last.y) * f;
      constrain(img, v);
      schedule();
    } else {
      const [a0, b0] = before;
      const [a1, b1] = now;
      const d0 = Math.hypot(a0.x - b0.x, a0.y - b0.y);
      const d1 = Math.hypot(a1.x - b1.x, a1.y - b1.y);
      const m0 = { x: (a0.x + b0.x) / 2, y: (a0.y + b0.y) / 2 };
      const m1 = { x: (a1.x + b1.x) / 2, y: (a1.y + b1.y) / 2 };
      v.cx += (m1.x - m0.x) * f;
      v.cy += (m1.y - m0.y) * f;
      if (d0 > 0) {
        const [fx, fy] = toBanner(stageRef.current, m1.x, m1.y);
        applyZoom((v.zoom * d1) / d0, fx, fy);
      } else {
        constrain(img, v);
        schedule();
      }
    }
  };

  const onPointerEnd = (e) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size === 0) setDragging(false);
  };

  // Keyboard accessibility: arrows move, +/- zoom
  const onKeyDown = (e) => {
    const img = imgRef.current;
    if (!img) return;
    const v = viewRef.current;
    const step = 24;
    const moves = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    if (moves[e.key]) {
      e.preventDefault();
      v.cx += moves[e.key][0];
      v.cy += moves[e.key][1];
      constrain(img, v);
      schedule();
    } else if (e.key === '+' || e.key === '=') {
      animateZoom(v.zoom * 1.25);
    } else if (e.key === '-') {
      animateZoom(v.zoom / 1.25);
    }
  };

  /* ----- Drag & drop a file onto the editor ----- */
  const onDragOver = (e) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    setFileHover(true);
  };
  const onDrop = (e) => {
    e.preventDefault();
    setFileHover(false);
    loadFile(e.dataTransfer.files[0]);
  };

  /* ----- Export at full 2560x1440 ----- */
  const handleDownload = async () => {
    const img = imgRef.current;
    if (!img || exporting) return;
    setExporting(true);
    try {
      const out = document.createElement('canvas');
      out.width = W;
      out.height = H;
      drawBanner(out.getContext('2d'), img, viewRef.current, 1, W, H, 'high');

      const mime = format === 'png' ? 'image/png' : 'image/jpeg';
      const blob = await new Promise((resolve) => out.toBlob(resolve, mime, 0.95));
      out.width = 0; // release the large bitmap
      out.height = 0;
      if (!blob) throw new Error('export failed');

      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.download = `youtube_banner_behruz_${Date.now()}.${format}`;
      link.href = url;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch {
      setError("Rasmni tayyorlashda xatolik yuz berdi. Qayta urinib ko'ring.");
    } finally {
      setExporting(false);
    }
  };

  const disabled = !hasImage;

  return (
    <div className="bm-page">
      <div className="bm-card">
        <h2 className="bm-title">YouTube Banner Maker</h2>
        <p className="bm-sub">
          Rasmni yuklang, joylashtiring va 2560×1440 o&apos;lchamda yuklab oling
        </p>

        {/* ---------- Editor stage ---------- */}
        <div
          ref={stageRef}
          className={`bm-stage${hasImage ? '' : ' empty'}${dragging ? ' dragging' : ''}${
            fileHover ? ' file-hover' : ''
          }`}
          tabIndex={hasImage ? 0 : -1}
          role="application"
          aria-label="Banner muharriri. Suring va masshtablang."
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
          onKeyDown={onKeyDown}
          onDragOver={onDragOver}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setFileHover(false);
          }}
          onDrop={onDrop}
        >
          <canvas ref={canvasRef} width={PW} height={PH} className="bm-canvas" />

          {/* Overlay lives in the DOM only: never part of the exported image */}
          <div className={`bm-safe${hasImage && showSafe ? ' on' : ''}`} aria-hidden="true">
            <div className="bm-zone bm-zone-desktop" />
            <div className="bm-zone bm-zone-tablet" />
            <div className="bm-zone bm-zone-all">
              <span>Xavfsiz hudud</span>
            </div>
          </div>

          {!hasImage && (
            <label className="bm-empty">
              <input
                type="file"
                accept="image/*"
                onChange={onFileInput}
                className="bm-file"
              />
              <span className="bm-empty-icon" aria-hidden="true">
                +
              </span>
              <strong>Rasmni bu yerga tashlang</strong>
              <span>yoki bosib tanlang</span>
            </label>
          )}
        </div>

        {hasImage && (
          <p className="bm-hint">
            Rasmni suring. Sichqoncha g&apos;ildiragi yoki ikki barmoq bilan masshtablang.
          </p>
        )}

        {error && (
          <p className="bm-error" role="alert">
            {error}
          </p>
        )}

        {/* ---------- Controls ---------- */}
        <div className="bm-controls">
          <div className="bm-zoom">
            <button
              type="button"
              className="bm-icon-btn"
              onClick={() => animateZoom(viewRef.current.zoom / 1.25)}
              disabled={disabled || zoom <= MIN_ZOOM}
              aria-label="Uzoqlashtirish"
              title="Uzoqlashtirish"
            >
              −
            </button>
            <input
              type="range"
              className="bm-slider"
              min={MIN_ZOOM}
              max={MAX_ZOOM}
              step="0.01"
              value={zoom}
              disabled={disabled}
              aria-label="Masshtab"
              onChange={(e) => {
                cancelAnimationFrame(zoomRaf.current);
                applyZoom(parseFloat(e.target.value));
              }}
              style={{ '--fill': `${((zoom - MIN_ZOOM) / (MAX_ZOOM - MIN_ZOOM)) * 100}%` }}
            />
            <button
              type="button"
              className="bm-icon-btn"
              onClick={() => animateZoom(viewRef.current.zoom * 1.25)}
              disabled={disabled || zoom >= MAX_ZOOM}
              aria-label="Yaqinlashtirish"
              title="Yaqinlashtirish"
            >
              +
            </button>
            <span className="bm-zoom-val">{Math.round(zoom * 100)}%</span>
          </div>

          <div className="bm-row">
            <label className="bm-switch">
              <input
                type="checkbox"
                checked={showSafe}
                disabled={disabled}
                onChange={(e) => setShowSafe(e.target.checked)}
              />
              <span className="bm-switch-track" aria-hidden="true" />
              <span>Xavfsiz hudud</span>
            </label>

            <button type="button" className="bm-btn" onClick={resetView} disabled={disabled}>
              Asl holatga
            </button>

            <label className={`bm-btn${disabled ? ' is-disabled' : ''}`}>
              <input
                type="file"
                accept="image/*"
                onChange={onFileInput}
                className="bm-file"
                disabled={disabled}
              />
              Rasmni almashtirish
            </label>
          </div>

          <div className="bm-row bm-export">
            <div className="bm-seg" role="radiogroup" aria-label="Format">
              {['jpg', 'png'].map((f) => (
                <button
                  key={f}
                  type="button"
                  role="radio"
                  aria-checked={format === f}
                  className={format === f ? 'active' : ''}
                  onClick={() => setFormat(f)}
                >
                  {f.toUpperCase()}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="bm-btn primary"
              onClick={handleDownload}
              disabled={disabled || exporting}
            >
              {exporting ? 'Tayyorlanmoqda…' : `Yuklab olish (${format.toUpperCase()})`}
            </button>
          </div>
        </div>

        {/* ---------- Live device previews ---------- */}
        {hasImage && (
          <div className="bm-devices">
            <figure>
              <canvas
                ref={deskRef}
                width={DEVICE_PREVIEW_W}
                height={previewH(SAFE_DESKTOP)}
              />
              <figcaption>Kompyuter · 2560×423</figcaption>
            </figure>
            <figure>
              <canvas
                ref={tabRef}
                width={DEVICE_PREVIEW_W}
                height={previewH(SAFE_TABLET)}
              />
              <figcaption>Planshet · 1855×423</figcaption>
            </figure>
            <figure>
              <canvas
                ref={mobRef}
                width={DEVICE_PREVIEW_W}
                height={previewH(SAFE_ALL)}
              />
              <figcaption>Telefon · 1546×423</figcaption>
            </figure>
          </div>
        )}

        {hasImage && showSafe && (
          <ul className="bm-legend">
            <li>
              <i className="sw sw-all" /> Barcha qurilmalarda ko&apos;rinadi (1546×423)
            </li>
            <li>
              <i className="sw sw-tablet" /> Planshet va kompyuterda (1855×423)
            </li>
            <li>
              <i className="sw sw-desktop" /> Kompyuterda (2560×423)
            </li>
            <li>
              <i className="sw sw-tv" /> Faqat televizorda
            </li>
          </ul>
        )}

        <div className="bm-foot">
          Format: <b>{format === 'jpg' ? 'JPEG' : 'PNG'}</b> | Hajm: <b>2560×1440 px</b>
        </div>
      </div>
    </div>
  );
};

export default YoutubeBannerMaker;
