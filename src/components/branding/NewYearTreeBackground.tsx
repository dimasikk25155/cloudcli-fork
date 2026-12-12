import { useEffect, useRef } from 'react';

import { backgroundLayerClass } from './backgroundLayer';

interface BgStar {
  x: number;
  y: number;
  r: number;
  phase: number;
  cross: boolean;
  color: string;
}

interface BgSnowflake {
  x: number;
  y: number;
  r: number;
  vy: number;
  vx: number;
  phase: number;
  alpha: number;
}

function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/**
 * Serene dark space-navy midnight sky with twinkling distant frost stars and
 * gentle slow-drifting snow for the `newyear` theme. Keeps active chats and
 * code blocks crisp without overlapping foreground text.
 */
export default function NewYearTreeBackground({ contained = false }: { contained?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = Math.max(240, canvas.clientWidth || window.innerWidth);
    let height = Math.max(240, canvas.clientHeight || window.innerHeight);
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let bgStars: BgStar[] = [];
    let bgSnow: BgSnowflake[] = [];
    let rafId: number | null = null;
    let lastNow = performance.now();

    const rebuildScene = () => {
      width = Math.max(240, canvas.clientWidth || window.innerWidth);
      height = Math.max(240, canvas.clientHeight || window.innerHeight);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const rng = makeRng(909);
      const starCount = width < 640 ? 32 : 56;
      const starColors = ['#e0f2fe', '#00e5ff', '#f5d0fe', '#ffe4e6'];
      bgStars = Array.from({ length: starCount }, (_, i) => ({
        x: rng() * width,
        y: rng() * (height * 0.72),
        r: 0.7 + rng() * 1.25,
        phase: rng() * Math.PI * 2,
        cross: i % 8 === 0,
        color: i % 5 === 0 ? (starColors[i % starColors.length] ?? '#e0f2fe') : '#e0f2fe',
      }));

      const snowCount = width < 640 ? 22 : 34;
      bgSnow = Array.from({ length: snowCount }, () => ({
        x: rng() * width,
        y: rng() * height,
        r: 0.75 + rng() * 1.2,
        vy: 9 + rng() * 11,
        vx: 2.5 + rng() * 3.5,
        phase: rng() * Math.PI * 2,
        alpha: 0.14 + rng() * 0.24,
      }));
    };

    rebuildScene();

    const drawFrame = (now: number, advance: boolean) => {
      const dt = advance ? Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000)) : 0;
      lastNow = now;
      const t = now / 1000;

      ctx.clearRect(0, 0, width, height);

      // Subtle midnight radial polar sky glow in upper center
      const auraGrad = ctx.createRadialGradient(
        width * 0.5,
        height * 0.22,
        12,
        width * 0.5,
        height * 0.22,
        Math.max(width, height) * 0.55
      );
      auraGrad.addColorStop(0, 'rgba(0, 229, 255, 0.08)');
      auraGrad.addColorStop(0.45, 'rgba(217, 70, 239, 0.05)');
      auraGrad.addColorStop(1, 'rgba(3, 7, 18, 0)');
      ctx.fillStyle = auraGrad;
      ctx.fillRect(0, 0, width, height);

      // Distant twinkling frost stars
      for (const s of bgStars) {
        const tw = 0.28 + 0.72 * Math.sin(t * 1.5 + s.phase);
        ctx.globalAlpha = tw * 0.68;
        ctx.fillStyle = s.color;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fill();
        if (s.cross) {
          ctx.strokeStyle = 'rgba(224, 242, 254, 0.38)';
          ctx.lineWidth = 0.7;
          ctx.beginPath();
          ctx.moveTo(s.x - 3.5, s.y);
          ctx.lineTo(s.x + 3.5, s.y);
          ctx.moveTo(s.x, s.y - 3.5);
          ctx.lineTo(s.x, s.y + 3.5);
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;

      // Gentle slow-drifting background snow
      for (const f of bgSnow) {
        if (advance) {
          f.y += f.vy * dt;
          f.x += Math.sin(t * 0.75 + f.phase) * f.vx * dt;
          if (f.y > height + 4) {
            f.y = -4;
            f.x = Math.random() * width;
          }
          if (f.x < -4) f.x = width + 3;
          else if (f.x > width + 4) f.x = -3;
        }
        ctx.globalAlpha = f.alpha;
        ctx.fillStyle = '#e0f2fe';
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    };

    const reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (reducedMotion) {
      drawFrame(performance.now(), false);
      return;
    }

    const tick = (now: number) => {
      if (document.hidden) {
        rafId = null;
        return;
      }
      drawFrame(now, true);
      rafId = window.requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (rafId !== null || document.hidden) return;
      lastNow = performance.now();
      rafId = window.requestAnimationFrame(tick);
    };

    const stopLoop = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const onVisibilityChange = () => {
      if (document.hidden) stopLoop();
      else startLoop();
    };

    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(rebuildScene) : null;
    observer?.observe(canvas);
    document.addEventListener('visibilitychange', onVisibilityChange);
    startLoop();

    return () => {
      stopLoop();
      observer?.disconnect();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [contained]);

  return (
    <div aria-hidden="true" className={backgroundLayerClass(contained)}>
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  );
}
