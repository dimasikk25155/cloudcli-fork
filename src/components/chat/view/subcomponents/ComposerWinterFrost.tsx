import { useEffect, useRef } from 'react';

interface Snowflake {
  x: number;
  y: number;
  r: number;
  vy: number;
  vxDrift: number;
  phase: number;
  freq: number;
  alpha: number;
  color: string;
}

interface FrostSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  life: number;
  maxLife: number;
  color: string;
}

const SNOW_COLORS = ['#f5faff', '#d6ecff', '#e4dcff', '#c8e4ff'];
const SPARK_COLORS = ['#ffffff', '#00e5ff', '#ff2e63', '#e879f9', '#00f5a0', '#ffd166'];
const FALLBACK_CANVAS_HEIGHT = 220;
const MIN_CANVAS_HEIGHT = 96;
const FLAKES_PER_AREA_PX = 1650;
const MIN_FLAKES = 48;
const MAX_FLAKES = 115;

function targetFlakeCount(width: number, height: number): number {
  return Math.max(MIN_FLAKES, Math.min(MAX_FLAKES, Math.round((width * height) / FLAKES_PER_AREA_PX)));
}

function createSnowflake(width: number, height: number, randomY: boolean): Snowflake {
  const foreground = Math.random() < 0.42;
  return {
    x: Math.random() * width,
    y: randomY ? Math.random() * height : -2 - Math.random() * 12,
    r: foreground ? 1.05 + Math.random() * 0.95 : 0.6 + Math.random() * 0.55,
    vy: foreground ? 13 + Math.random() * 9 : 7 + Math.random() * 6,
    vxDrift: foreground ? 5 + Math.random() * 5 : 2.5 + Math.random() * 3.5,
    phase: Math.random() * Math.PI * 2,
    freq: 0.7 + Math.random() * 0.9,
    alpha: foreground ? 0.48 + Math.random() * 0.36 : 0.18 + Math.random() * 0.24,
    color: SNOW_COLORS[Math.floor(Math.random() * SNOW_COLORS.length)] ?? '#f5faff',
  };
}

/**
 * Antigravity-inspired winter frost layer for the chat composer:
 * multi-depth snowfall drifting above the card, an organic snowdrift ridge
 * along the upper edge, and a cool iridescent frosted rim.
 */
export default function ComposerWinterFrost() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = Math.max(160, canvas.clientWidth || 560);
    let height = Math.max(MIN_CANVAS_HEIGHT, canvas.clientHeight || FALLBACK_CANVAS_HEIGHT);
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let flakes: Snowflake[] = [];
    const sparks: FrostSpark[] = [];
    let rafId: number | null = null;
    let lastTime = performance.now();

    const spawnFrostSparks = () => {
      for (let i = 0; i < 22; i += 1) {
        const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.45;
        const speed = 38 + Math.random() * 68;
        const maxLife = 0.75 + Math.random() * 0.55;
        sparks.push({
          x: Math.max(24, width - 36 + (Math.random() - 0.5) * 28),
          y: height - 4,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          r: 1.2 + Math.random() * 1.5,
          life: maxLife,
          maxLife,
          color: SPARK_COLORS[i % SPARK_COLORS.length] ?? '#ffffff',
        });
      }
    };

    const resize = () => {
      const prevWidth = width;
      const prevHeight = height;
      width = Math.max(160, canvas.clientWidth || 560);
      height = Math.max(MIN_CANVAS_HEIGHT, canvas.clientHeight || FALLBACK_CANVAS_HEIGHT);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const desired = targetFlakeCount(width, height);
      if (flakes.length === 0) {
        flakes = Array.from({ length: desired }, () => createSnowflake(width, height, true));
        return;
      }

      if (prevWidth > 0 && prevWidth !== width) {
        const sx = width / prevWidth;
        for (const f of flakes) f.x *= sx;
      }
      if (prevHeight > 0 && prevHeight !== height) {
        const sy = height / prevHeight;
        for (const f of flakes) f.y *= sy;
      }
      while (flakes.length < desired) {
        flakes.push(createSnowflake(width, height, true));
      }
      if (flakes.length > desired) {
        flakes.length = desired;
      }
    };

    resize();

    const drawFrame = (now: number, advance: boolean) => {
      const dt = advance ? Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000)) : 0;
      lastTime = now;
      const elapsedSec = now / 1000;
      const topFadeDist = Math.min(54, height * 0.25);

      ctx.clearRect(0, 0, width, height);

      for (let i = 0; i < flakes.length; i += 1) {
        const f = flakes[i];
        if (advance) {
          f.y += f.vy * dt;
          f.x += Math.sin(elapsedSec * f.freq + f.phase) * f.vxDrift * dt;
          if (f.y > height + 3) {
            flakes[i] = createSnowflake(width, height, false);
            continue;
          }
          if (f.x < -4) f.x = width + 3;
          else if (f.x > width + 4) f.x = -3;
        }

        const topFade = Math.min(1, Math.max(0, f.y / topFadeDist));
        const bottomFade = Math.min(1, Math.max(0, (height - f.y) / 14));
        const edgeFade = Math.min(1, Math.max(0, Math.min(f.x, width - f.x) / 14));
        const opacity = f.alpha * topFade * bottomFade * edgeFade;
        if (opacity <= 0.01) continue;

        ctx.globalAlpha = opacity;
        ctx.fillStyle = f.color;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }

      if (sparks.length > 0) {
        for (let i = sparks.length - 1; i >= 0; i -= 1) {
          const s = sparks[i];
          if (advance) {
            s.life -= dt;
            if (s.life <= 0) {
              sparks.splice(i, 1);
              continue;
            }
            s.vy += 65 * dt;
            s.x += s.vx * dt;
            s.y += s.vy * dt;
          }
          const ratio = Math.max(0, s.life / s.maxLife);
          ctx.globalAlpha = ratio * 0.92;
          ctx.fillStyle = s.color;
          ctx.beginPath();
          ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    };

    const reducedMotion = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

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
      lastTime = performance.now();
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

    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
    observer?.observe(canvas);

    const promptRoot = canvas.closest('[data-slot="prompt-input"]');
    let prevStatus = promptRoot?.getAttribute('data-status') ?? null;
    const statusObserver = promptRoot && typeof MutationObserver === 'function'
      ? new MutationObserver(() => {
        const nextStatus = promptRoot.getAttribute('data-status');
        if (
          nextStatus === 'streaming' &&
          prevStatus !== 'streaming' &&
          document.documentElement.getAttribute('data-theme') === 'newyear'
        ) {
          spawnFrostSparks();
        }
        prevStatus = nextStatus;
      })
      : null;
    if (promptRoot && statusObserver) {
      statusObserver.observe(promptRoot, { attributes: true, attributeFilter: ['data-status'] });
    }

    document.addEventListener('visibilitychange', onVisibilityChange);
    startLoop();

    return () => {
      stopLoop();
      observer?.disconnect();
      statusObserver?.disconnect();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  return (
    <>
      <canvas ref={canvasRef} className="composer-snowfall-canvas" aria-hidden="true" />
      <div className="composer-snowdrift-cap" aria-hidden="true">
        <svg viewBox="0 0 800 18" preserveAspectRatio="none" className="composer-snowdrift-svg">
          <defs>
            <linearGradient id="neo3-snowdrift-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#ffffff" stopOpacity="0.96" />
              <stop offset="55%" stopColor="#e5f2ff" stopOpacity="0.88" />
              <stop offset="100%" stopColor="#cde3ff" stopOpacity="0.18" />
            </linearGradient>
          </defs>
          <path
            fill="url(#neo3-snowdrift-fill)"
            d="M0,18 C24,18 42,13 78,13 C112,13 136,8 182,9 C228,10 258,14 306,12 C348,10 388,6 436,7 C486,8 524,13 576,11 C624,9 662,5 708,8 C744,10 772,14 800,18 L0,18 Z"
          />
        </svg>
      </div>
      <div className="composer-frost-overlay" aria-hidden="true">
        <div className="composer-frost-sheen" />
        <div className="composer-frost-rim" />
      </div>
    </>
  );
}
