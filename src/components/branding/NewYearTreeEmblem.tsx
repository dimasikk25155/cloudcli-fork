import { useEffect, useRef } from 'react';

import { useTheme } from '../../contexts/ThemeContext';

interface EmblemLight {
  x: number;
  y: number;
  r: number;
  phase: number;
  color: string;
  halo: string;
}

const LIGHT_PALETTE = [
  { color: '#ffffff', halo: 'rgba(224, 242, 254, 0.56)' },
  { color: '#00e5ff', halo: 'rgba(0, 229, 255, 0.52)' },
  { color: '#ff2e63', halo: 'rgba(255, 46, 99, 0.52)' },
  { color: '#e879f9', halo: 'rgba(232, 121, 249, 0.50)' },
  { color: '#00f5a0', halo: 'rgba(0, 245, 160, 0.46)' },
  { color: '#ffd166', halo: 'rgba(255, 209, 102, 0.48)' },
];

const BAUBLE_PALETTE = [
  { light: '#fff0f5', mid: '#ff2e63', dark: '#6b0f2b' },
  { light: '#ffffff', mid: '#00e5ff', dark: '#0b4a6f' },
  { light: '#fdf4ff', mid: '#e879f9', dark: '#581c87' },
  { light: '#ecfdf5', mid: '#00f5a0', dark: '#064e3b' },
  { light: '#ffffff', mid: '#e2e8f0', dark: '#475569' },
];

function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function drawBauble(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  palette: (typeof BAUBLE_PALETTE)[number]
) {
  ctx.save();
  ctx.strokeStyle = 'rgba(224, 242, 254, 0.6)';
  ctx.lineWidth = 0.7;
  ctx.beginPath();
  ctx.moveTo(x, y - r - 2.5);
  ctx.lineTo(x, y - r);
  ctx.stroke();

  ctx.fillStyle = '#cbd5e1';
  ctx.fillRect(x - r * 0.28, y - r - 0.8, r * 0.56, Math.max(1.8, r * 0.32));

  const grad = ctx.createRadialGradient(x - r * 0.34, y - r * 0.34, r * 0.08, x, y, r);
  grad.addColorStop(0, palette.light);
  grad.addColorStop(0.42, palette.mid);
  grad.addColorStop(1, palette.dark);

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)';
  ctx.lineWidth = 0.6;
  ctx.stroke();

  ctx.fillStyle = 'rgba(255, 255, 255, 0.82)';
  ctx.beginPath();
  ctx.ellipse(x - r * 0.34, y - r * 0.34, r * 0.22, r * 0.12, -0.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function buildCompactTree(
  offCanvas: HTMLCanvasElement,
  width: number,
  height: number,
  dpr: number
): { lights: EmblemLight[]; cx: number; topY: number } {
  offCanvas.width = Math.round(width * dpr);
  offCanvas.height = Math.round(height * dpr);
  const ctx = offCanvas.getContext('2d');
  const cx = width / 2;
  const topY = Math.round(height * 0.14);
  const baseY = Math.round(height * 0.91);
  const treeH = baseY - topY;
  const treeW = Math.min(width * 0.86, treeH * 0.82);

  if (!ctx) return { lights: [], cx, topY };
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const rng = makeRng(2027);

  // Soft snow mound under the tree
  const driftGrad = ctx.createRadialGradient(cx, baseY + 3, 4, cx, baseY + 3, treeW * 0.62);
  driftGrad.addColorStop(0, 'rgba(224, 242, 254, 0.34)');
  driftGrad.addColorStop(0.55, 'rgba(56, 189, 248, 0.12)');
  driftGrad.addColorStop(1, 'rgba(3, 7, 18, 0)');
  ctx.fillStyle = driftGrad;
  ctx.beginPath();
  ctx.ellipse(cx, baseY + 3, treeW * 0.56, 9, 0, 0, Math.PI * 2);
  ctx.fill();

  // Pine trunk
  const trunkW = Math.max(6, treeW * 0.09);
  const trunkH = Math.max(10, treeH * 0.09);
  const trunkGrad = ctx.createLinearGradient(cx - trunkW, baseY - trunkH, cx + trunkW, baseY);
  trunkGrad.addColorStop(0, '#0b182c');
  trunkGrad.addColorStop(0.5, '#1f334f');
  trunkGrad.addColorStop(1, '#070f1d');
  ctx.fillStyle = trunkGrad;
  ctx.fillRect(cx - trunkW / 2, baseY - trunkH, trunkW, trunkH + 2);

  // 7 lush scalloped spruce tiers
  const tiers = 7;
  const tierColors = [
    '#072133',
    '#0a2d43',
    '#0e3a54',
    '#134866',
    '#19597b',
    '#216c91',
    '#2d82a8',
  ];
  const lights: EmblemLight[] = [];

  for (let i = 0; i < tiers; i += 1) {
    const progress = i / (tiers - 1);
    const tierY = baseY - trunkH * 0.6 - progress * (treeH * 0.86);
    const tierH = (treeH / tiers) * (1.46 - progress * 0.22);
    const halfW = (treeW * 0.52) * (1 - progress * 0.74) + 7;
    const tipY = tierY - tierH;

    const bGrad = ctx.createLinearGradient(cx, tipY, cx, tierY + 6);
    bGrad.addColorStop(0, tierColors[Math.min(tiers - 1, i + 1)]);
    bGrad.addColorStop(0.68, tierColors[i]);
    bGrad.addColorStop(1, '#041422');
    ctx.fillStyle = bGrad;

    ctx.beginPath();
    ctx.moveTo(cx, tipY);
    const scallops = Math.max(3, 6 - Math.floor(progress * 3));
    for (let s = 1; s <= scallops; s += 1) {
      const u = s / scallops;
      const bx = cx + halfW * u;
      const by = tipY + tierH * (0.28 + 0.72 * u);
      ctx.quadraticCurveTo(cx + halfW * (u - 0.5 / scallops) * 0.88, by - 4, bx, by);
    }
    const hemSteps = scallops * 2;
    for (let h = hemSteps - 1; h >= 0; h -= 1) {
      const u = h / hemSteps;
      const hx = cx - halfW + halfW * 2 * u;
      const hy = tierY + Math.sin(u * Math.PI) * 5 + (h % 2 === 0 ? -2.5 : 2.5);
      const nx = cx - halfW + halfW * 2 * ((h + 0.5) / hemSteps);
      const ny = tierY + Math.sin(((h + 0.5) / hemSteps) * Math.PI) * 5 + 3.5;
      ctx.quadraticCurveTo(nx, ny, hx, hy);
    }
    for (let s = scallops - 1; s >= 0; s -= 1) {
      const u = s / scallops;
      const bx = cx - halfW * u;
      const by = tipY + tierH * (0.28 + 0.72 * u);
      ctx.quadraticCurveTo(cx - halfW * (u + 0.5 / scallops) * 0.88, by + 2.5, bx, by);
    }
    ctx.closePath();
    ctx.fill();

    // Living pine needles
    const needleCount = Math.round(16 * (1 - progress * 0.45) + 6);
    ctx.lineWidth = 0.9;
    for (let n = 0; n < needleCount; n += 1) {
      const side = (rng() - 0.5) * 2;
      const span = 0.2 + rng() * 0.8;
      const nx = cx + side * halfW * span;
      const ny = tipY + tierH * (0.35 + span * 0.62) + (rng() - 0.5) * 4;
      const angle = (side >= 0 ? 0.45 : Math.PI - 0.45) + (rng() - 0.5) * 0.5;
      const len = 3 + rng() * 4;
      ctx.strokeStyle = rng() > 0.42 ? 'rgba(56, 152, 192, 0.5)' : 'rgba(224, 242, 254, 0.28)';
      ctx.beginPath();
      ctx.moveTo(nx, ny);
      ctx.lineTo(nx + Math.cos(angle) * len, ny + Math.sin(angle) * len);
      ctx.stroke();
    }

    // Soft snow dusting along branch tips
    const snowCount = Math.max(2, 4 - Math.floor(progress * 2));
    for (let p = 0; p < snowCount; p += 1) {
      const u = (p + 0.5) / snowCount;
      const sx = cx + (u - 0.5) * halfW * 1.62;
      const sy = tipY + tierH * (0.58 + Math.abs(u - 0.5) * 0.72);
      const sr = 3.2 + (1 - progress) * 3.5;
      const sGrad = ctx.createRadialGradient(sx, sy - 0.5, 0.5, sx, sy, sr);
      sGrad.addColorStop(0, 'rgba(248, 251, 255, 0.72)');
      sGrad.addColorStop(1, 'rgba(186, 230, 253, 0)');
      ctx.fillStyle = sGrad;
      ctx.beginPath();
      ctx.ellipse(sx, sy, sr * 1.2, sr * 0.5, (u - 0.5) * 0.3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 5 curved garlands across the tree
  const garlandCount = 5;
  for (let g = 0; g < garlandCount; g += 1) {
    const gt = (g + 0.75) / (garlandCount + 0.5);
    const gy = topY + treeH * (0.14 + gt * 0.74);
    const span = treeW * (0.14 + gt * 0.38);
    const lx = cx - span;
    const rx = cx + span;
    const sag = 6 + gt * 8;
    const tilt = (g % 2 === 0 ? 1 : -1) * 3;

    ctx.beginPath();
    ctx.moveTo(lx, gy - tilt);
    ctx.quadraticCurveTo(cx, gy + sag, rx, gy + tilt);
    ctx.strokeStyle = 'rgba(224, 242, 254, 0.5)';
    ctx.lineWidth = 1.1;
    ctx.stroke();

    const cnt = Math.round(5 + gt * 7);
    for (let l = 0; l < cnt; l += 1) {
      const u = (l + 0.35) / cnt;
      const omt = 1 - u;
      const px = omt * omt * lx + 2 * omt * u * cx + u * u * rx;
      const py = omt * omt * (gy - tilt) + 2 * omt * u * (gy + sag) + u * u * (gy + tilt);
      const pal = LIGHT_PALETTE[(g * 4 + l) % LIGHT_PALETTE.length] ?? LIGHT_PALETTE[0];
      lights.push({
        x: px,
        y: py,
        r: 1.55 + (l % 2) * 0.35,
        phase: g * 1.1 + l * 0.75,
        color: pal.color,
        halo: pal.halo,
      });
    }
  }

  // 15 glossy 3D glass ornaments
  for (let o = 0; o < 15; o += 1) {
    const ot = 0.19 + (o / 15) * 0.68;
    const oy = topY + treeH * ot;
    const ox = cx + Math.sin(o * 2.37) * 0.85 * treeW * (0.13 + ot * 0.34);
    const or = 2.6 + (o % 3) * 0.7;
    const pal = BAUBLE_PALETTE[o % BAUBLE_PALETTE.length] ?? BAUBLE_PALETTE[0];
    drawBauble(ctx, ox, oy, or, pal);
  }

  return { lights, cx, topY };
}

/**
 * Compact, lush decorated Christmas tree placed cleanly above the assistant
 * picker («Выберите вашего AI-ассистента») when the `newyear` theme is active.
 */
export default function NewYearTreeEmblem() {
  const { theme } = useTheme() as { theme: string };
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const active = theme === 'newyear';

  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const offscreen = document.createElement('canvas');
    let width = Math.max(96, canvas.clientWidth || 120);
    let height = Math.max(108, canvas.clientHeight || 136);
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let scene = buildCompactTree(offscreen, width, height, dpr);
    let rafId: number | null = null;

    const resize = () => {
      width = Math.max(96, canvas.clientWidth || 120);
      height = Math.max(108, canvas.clientHeight || 136);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      scene = buildCompactTree(offscreen, width, height, dpr);
    };

    resize();

    const drawFrame = (now: number) => {
      const t = now / 1000;
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(offscreen, 0, 0, width, height);

      for (const l of scene.lights) {
        const wave = 0.52 + 0.48 * Math.sin(t * 2.5 + l.phase);
        const wink = Math.pow(Math.max(0, Math.sin(t * 3.8 + l.phase * 1.7)), 6) * 0.36;
        const pulse = Math.min(1.22, wave + wink);
        const haloR = (5.0 + l.r) * (0.85 + 0.32 * pulse);
        const grad = ctx.createRadialGradient(l.x, l.y, 0.3, l.x, l.y, haloR);
        grad.addColorStop(0, l.color);
        grad.addColorStop(0.38, l.halo);
        grad.addColorStop(1, 'rgba(56, 189, 248, 0)');
        ctx.globalAlpha = Math.min(1, 0.72 + 0.28 * pulse);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(l.x, l.y, haloR, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = l.color;
        ctx.beginPath();
        ctx.arc(l.x, l.y, l.r * 0.78, 0, Math.PI * 2);
        ctx.fill();
      }

      // 8-point crystal star topper with subtle neon cyan + magenta ice halo
      const sx = scene.cx;
      const sy = scene.topY - 2;
      const starPulse = 0.82 + 0.18 * Math.sin(t * 2.2);
      const starGlow = ctx.createRadialGradient(sx, sy, 1, sx, sy, 17 * starPulse);
      starGlow.addColorStop(0, 'rgba(255, 255, 255, 0.96)');
      starGlow.addColorStop(0.36, 'rgba(0, 229, 255, 0.56)');
      starGlow.addColorStop(0.7, 'rgba(232, 121, 249, 0.24)');
      starGlow.addColorStop(1, 'rgba(56, 189, 248, 0)');
      ctx.globalAlpha = 1;
      ctx.fillStyle = starGlow;
      ctx.beginPath();
      ctx.arc(sx, sy, 15 * starPulse, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      for (let p = 0; p < 8; p += 1) {
        const ang = (p * Math.PI) / 4 - Math.PI / 2;
        const rad = p % 2 === 0 ? 8 : 2.8;
        const px = sx + Math.cos(ang) * rad;
        const py = sy + Math.sin(ang) * rad;
        if (p === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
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

    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
    observer?.observe(canvas);
    document.addEventListener('visibilitychange', onVisibilityChange);
    startLoop();

    return () => {
      stopLoop();
      observer?.disconnect();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [active]);

  if (!active) return null;

  return (
    <div className="mx-auto mb-2.5 flex justify-center" aria-hidden="true">
      <canvas ref={canvasRef} className="block h-[126px] w-[112px] sm:h-[144px] sm:w-[130px]" />
    </div>
  );
}
