import { useEffect, useRef } from 'react';

import { useTheme } from '../../contexts/ThemeContext';

interface HeaderBulb {
  x: number;
  y: number;
  phase: number;
  color: string;
  halo: string;
}

const BULB_PALETTE = [
  { color: '#00e5ff', halo: 'rgba(0, 229, 255, 0.52)' },
  { color: '#ff2e63', halo: 'rgba(255, 46, 99, 0.52)' },
  { color: '#ffffff', halo: 'rgba(224, 242, 254, 0.54)' },
  { color: '#e879f9', halo: 'rgba(232, 121, 249, 0.50)' },
  { color: '#00f5a0', halo: 'rgba(0, 245, 160, 0.46)' },
  { color: '#ffd166', halo: 'rgba(255, 209, 102, 0.48)' },
];

/**
 * Delicate festive neon fairy-light garland hanging strictly along the bottom
 * seam of the chat header bar (`top: 100%`) so bulbs never overlap buttons or text.
 */
export default function NewYearHeaderGarland() {
  const { theme } = useTheme() as { theme: string };
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const active = theme === 'newyear';

  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = Math.max(200, canvas.clientWidth || window.innerWidth);
    const height = 18;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let bulbs: HeaderBulb[] = [];
    let rafId: number | null = null;

    const rebuild = () => {
      width = Math.max(200, canvas.clientWidth || window.innerWidth);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const count = width < 520 ? 12 : Math.min(24, Math.max(14, Math.round(width / 46)));
      const waves = width < 520 ? 2 : 3;
      bulbs = Array.from({ length: count }, (_, i) => {
        const u = (i + 0.5) / count;
        const pal = BULB_PALETTE[i % BULB_PALETTE.length] ?? BULB_PALETTE[0];
        return {
          x: 12 + u * (width - 24),
          y: 2 + Math.abs(Math.sin(u * Math.PI * waves)) * 8.5,
          phase: i * 0.68,
          color: pal.color,
          halo: pal.halo,
        };
      });
    };

    rebuild();

    const drawFrame = (now: number) => {
      const t = now / 1000;
      ctx.clearRect(0, 0, width, height);
      if (bulbs.length === 0) return;

      ctx.beginPath();
      ctx.moveTo(0, 0);
      for (const b of bulbs) {
        ctx.lineTo(b.x, b.y);
      }
      ctx.lineTo(width, 0);
      ctx.strokeStyle = 'rgba(186, 230, 253, 0.34)';
      ctx.lineWidth = 1;
      ctx.stroke();

      for (const b of bulbs) {
        const wave = 0.52 + 0.48 * Math.sin(t * 2.1 + b.phase);
        const wink = Math.pow(Math.max(0, Math.sin(t * 3.4 + b.phase * 1.9)), 6) * 0.42;
        const pulse = Math.min(1.25, wave + wink);
        const glowR = 9.2 * pulse;
        const grad = ctx.createRadialGradient(b.x, b.y + 3.2, 0.3, b.x, b.y + 3.2, glowR);
        grad.addColorStop(0, b.color);
        grad.addColorStop(0.38, b.halo);
        grad.addColorStop(1, 'rgba(56, 189, 248, 0)');
        ctx.globalAlpha = Math.min(1, 0.78 * pulse);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(b.x, b.y + 3.2, glowR, 0, Math.PI * 2);
        ctx.fill();

        ctx.globalAlpha = 0.85;
        ctx.fillStyle = '#94a3b8';
        ctx.fillRect(b.x - 1.1, b.y - 0.8, 2.2, 1.8);

        ctx.globalAlpha = 0.94;
        ctx.fillStyle = b.color;
        ctx.beginPath();
        ctx.ellipse(b.x, b.y + 3.2, 1.9, 2.8, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    };

    const reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (reducedMotion) {
      drawFrame(performance.now());
      return;
    }

    const tick = (now: number) => {
      if (document.hidden) {
        rafId = null;
        return;
      }
      drawFrame(now);
      rafId = window.requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (rafId !== null || document.hidden) return;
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

    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(rebuild) : null;
    observer?.observe(canvas);
    window.addEventListener('resize', rebuild);
    document.addEventListener('visibilitychange', onVisibilityChange);
    startLoop();

    return () => {
      stopLoop();
      observer?.disconnect();
      window.removeEventListener('resize', rebuild);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [active]);

  if (!active) return null;

  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-full z-20 h-[20px] overflow-visible">
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  );
}
