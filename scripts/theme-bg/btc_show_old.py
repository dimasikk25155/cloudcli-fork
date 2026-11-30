#!/usr/bin/env python3
"""Живые обои «Биткоин-шоу (старое)» для темы «Оранжевая» — первая версия 25.11.

Монета ₿ в круге — один неподвижный слой, одинаковый во всех кадрах. Вокруг неё
по очереди сменяются эффекты (вихрь, салют, золотые огни, молнии, капли, пульс,
лава, конфетти, пламя, дым), соседние сцены плавно перетекают.

30.11 Дима убрал сцены с лучами вокруг монеты — орбиты с «планетами», блокчейн-сеть,
протуберанцы-петли и гиперпрыжок с отстрелом лучей — и попросил пять новых, на них
не похожих. Новая версия шоу (без круга) — btc_show.py.

Кадр — чистая функция времени: рендер идёт параллельно, а длина ролика кратна
периоду фона, поэтому последний кадр стыкуется с первым без шва.

  python3 btc_show_old.py --size 1920x1080 --out ember-show.mp4
  python3 btc_show_old.py --size 1080x1920 --out ember-show-tall.mp4
  python3 btc_show_old.py --size 1920x1080 --sheet 3,16,29 --out sheet.jpg   # контрольные кадры
"""
import argparse
import math
import os
import subprocess
import sys
from multiprocessing import Pool

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

FPS = 24
SLOT = 13.0  # длительность сцены без перехода, с
XF = 2.5  # перекрытие соседних сцен, с
FONT = os.environ.get("BTC_SHOW_FONT", "/System/Library/Fonts/SFNS.ttf")

ORANGE = np.array([1.0, 0.42, 0.08], np.float32)
GOLD = np.array([1.0, 0.62, 0.20], np.float32)
HOT = np.array([1.0, 0.80, 0.52], np.float32)
RED = np.array([1.0, 0.24, 0.04], np.float32)
EMBER = np.array([0.85, 0.16, 0.02], np.float32)


def smooth(e0, e1, x):
    t = np.clip((np.asarray(x, np.float64) - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def hash01(a):
    return np.abs(np.modf(np.sin(np.asarray(a, np.float64) * 12.9898 + 78.233) * 43758.5453)[0])


class Ctx:
    def __init__(self, W, H):
        self.W, self.H = W, H
        self.cx, self.cy = W / 2.0, H / 2.0
        m = min(W, H)
        self.s = m / 1080.0
        self.R = 0.21 * m
        self.Rmax = math.hypot(W, H) / 2.0
        # растяжка вдоль длинной стороны кадра: сеть и орбиты занимают весь экран
        self.ex = math.sqrt(W / m)
        self.ey = math.sqrt(H / m)


class Canvas:
    """Собирает всё, что нарисовано за кадр, и разом раскладывает в буфер энергии."""

    def __init__(self, ctx):
        self.ctx = ctx
        self.px, self.py, self.pc = [], [], []
        self.gx, self.gy, self.gc = [], [], []
        self.fields = []

    @staticmethod
    def _colors(w, col):
        col = np.asarray(col, np.float32)
        w = np.asarray(w, np.float32)
        return w[:, None] * (col[None, :] if col.ndim == 1 else col)

    def pts(self, x, y, w, col):
        x = np.asarray(x, np.float32).ravel()
        y = np.asarray(y, np.float32).ravel()
        w = np.broadcast_to(np.asarray(w, np.float32), x.shape).ravel()
        col = np.asarray(col, np.float32)
        if col.ndim == 2:
            col = col.reshape(-1, 3)
        self.px.append(x)
        self.py.append(y)
        self.pc.append(self._colors(w, col))

    def glow(self, x, y, w, col):
        x = np.atleast_1d(np.asarray(x, np.float32))
        y = np.atleast_1d(np.asarray(y, np.float32))
        w = np.broadcast_to(np.asarray(w, np.float32), x.shape)
        self.gx.append(x)
        self.gy.append(y)
        self.gc.append(self._colors(w, col))

    def segs(self, x0, y0, x1, y1, w, col, step=0.75):
        """Отрезки; w — энергия на пиксель длины (скаляр или по отрезку)."""
        x0 = np.asarray(x0, np.float32).ravel()
        y0 = np.asarray(y0, np.float32).ravel()
        x1 = np.asarray(x1, np.float32).ravel()
        y1 = np.asarray(y1, np.float32).ravel()
        if x0.size == 0:
            return
        w = np.broadcast_to(np.asarray(w, np.float32), x0.shape).ravel()
        col = np.asarray(col, np.float32)
        L = np.hypot(x1 - x0, y1 - y0)
        n = np.maximum(1, np.ceil(L / step)).astype(np.int64)
        n = np.minimum(n, 4000)
        idx = np.repeat(np.arange(x0.size), n)
        start = np.cumsum(n) - n
        k = np.arange(n.sum()) - start[idx]
        f = ((k + 0.5) / n[idx]).astype(np.float32)
        x = x0[idx] + (x1 - x0)[idx] * f
        y = y0[idx] + (y1 - y0)[idx] * f
        wp = (w * np.maximum(L, 0.5) / n)[idx]
        c = col if col.ndim == 1 else col.reshape(-1, 3)[idx]
        self.pts(x, y, wp, c)

    def poly(self, P, w, col, step=0.75):
        P = np.asarray(P, np.float32)
        if len(P) < 2:
            return
        w = np.asarray(w, np.float32)
        if w.ndim and w.size == len(P):
            w = 0.5 * (w[:-1] + w[1:])
        self.segs(P[:-1, 0], P[:-1, 1], P[1:, 0], P[1:, 1], w, col, step)

    def field(self, F):
        self.fields.append(F)

    @staticmethod
    def _splat(W, H, x, y, c):
        x0 = np.floor(x)
        y0 = np.floor(y)
        fx = (x - x0).astype(np.float32)
        fy = (y - y0).astype(np.float32)
        x0 = x0.astype(np.int64)
        y0 = y0.astype(np.int64)
        m = (x0 >= 0) & (y0 >= 0) & (x0 < W - 1) & (y0 < H - 1)
        x0, y0, fx, fy, c = x0[m], y0[m], fx[m], fy[m], c[m]
        out = np.zeros((H * W, 3), np.float32)
        if x0.size == 0:
            return out.reshape(H, W, 3)
        idx = y0 * W + x0
        ids = np.concatenate([idx, idx + 1, idx + W, idx + W + 1])
        wa = np.concatenate([(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy])
        cc = np.concatenate([c, c, c, c])
        for ch in range(3):
            out[:, ch] = np.bincount(ids, weights=wa * cc[:, ch], minlength=H * W)
        return out.reshape(H, W, 3)

    def render(self):
        W, H, s = self.ctx.W, self.ctx.H, self.ctx.s
        if self.px:
            E = self._splat(W, H, np.concatenate(self.px), np.concatenate(self.py), np.concatenate(self.pc))
        else:
            E = np.zeros((H, W, 3), np.float32)
        for F in self.fields:
            E += F if F.shape[:2] == (H, W) else cv2.resize(F, (W, H), interpolation=cv2.INTER_LINEAR)
        w4, h4 = W // 4, H // 4
        d4 = cv2.resize(E, (w4, h4), interpolation=cv2.INTER_AREA)
        if self.gx:
            d4 += self._splat(w4, h4, np.concatenate(self.gx) / 4.0, np.concatenate(self.gy) / 4.0, np.concatenate(self.gc))
        b1 = cv2.GaussianBlur(d4, (0, 0), 1.6 * s)
        d16 = cv2.resize(d4, (W // 16, H // 16), interpolation=cv2.INTER_AREA)
        b2 = cv2.GaussianBlur(d16, (0, 0), 2.6 * s)
        E += 0.9 * cv2.resize(b1, (W, H), interpolation=cv2.INTER_LINEAR)
        E += 1.3 * cv2.resize(b2, (W, H), interpolation=cv2.INTER_LINEAR)
        return E


# ---------------------------------------------------------------- сцены

class Scene:
    name = ""
    gain = 1.0

    def __init__(self, ctx, seed):
        self.ctx = ctx
        self.rng = np.random.default_rng(seed)

    def halo(self, t):
        return 1.0

    def dur(self):
        return SLOT + XF


class Vortex(Scene):
    gain = 3.0
    name = "vortex"

    def __init__(self, ctx, seed):
        super().__init__(ctx, seed)
        r = self.rng
        self.N = 6500
        self.arm = r.integers(0, 3, self.N)
        self.u0 = r.random(self.N)
        self.jit = r.normal(0, 1, self.N)
        self.jr = r.normal(0, 1, self.N)
        self.br = r.uniform(0.35, 1.0, self.N)
        self.M = 11000
        self.marm = r.integers(0, 3, self.M)
        self.mu0 = r.random(self.M)
        self.mjit = r.normal(0, 1, self.M)
        self.K = 1400
        self.k0 = r.uniform(0, 2 * np.pi, self.K)
        self.kr = r.uniform(1.04, 1.5, self.K)
        self.kb = r.uniform(0.3, 1.0, self.K)

    def _pos(self, u0, arm, jit, jr, t, spread):
        c = self.ctx
        rin, rout = c.R * 1.06, c.Rmax * 1.08
        u = (u0 + t * 0.085) % 1.0
        r = rout * (rin / rout) ** u
        width = spread * (0.10 + 0.32 * (1 - u))
        th = arm * (2 * np.pi / 3) + 2.4 * np.log(r / c.R) - 0.55 * t + jit * width
        r = r * (1 + 0.05 * jr * (1 - u))
        return c.cx + r * np.cos(th), c.cy + r * np.sin(th), u, r

    def render(self, cv, t, amp):
        c = self.ctx
        lags = [0.0, 0.035, 0.07, 0.105]
        P = [self._pos(self.u0, self.arm, self.jit, self.jr, t - lag, 1.0) for lag in lags]
        u, r = P[0][2], P[0][3]
        w = amp * self.br * 0.55 * (c.R / r) ** 0.5 * smooth(0, 0.08, u) * smooth(1.0, 0.94, u)
        col = np.where((u > 0.75)[:, None], GOLD, ORANGE)
        for j in range(len(lags) - 1):
            cv.segs(P[j][0], P[j][1], P[j + 1][0], P[j + 1][1], w * (1 - j / len(lags)) * 0.9, col)
        x, y, mu, mr = self._pos(self.mu0, self.marm, self.mjit, np.zeros(self.M), t, 2.2)
        cv.pts(x, y, amp * 0.11 * (c.R / mr) ** 0.4 * smooth(0, 0.1, mu), EMBER)
        # быстрое кольцо аккреции у самой монеты
        for lag, k in ((0.0, 1.0), (0.04, 0.6), (0.08, 0.35)):
            th = self.k0 - 2.6 * (t - lag) * (1.25 / self.kr) ** 1.5
            rr = c.R * self.kr
            cv.pts(c.cx + rr * np.cos(th), c.cy + rr * np.sin(th), amp * k * 0.7 * self.kb, GOLD)


class Fireworks(Scene):
    gain = 3.2
    name = "fireworks"

    def __init__(self, ctx, seed):
        super().__init__(ctx, seed)
        r = self.rng
        c = ctx
        s = c.s
        times = []
        t = 0.3
        while t < self.dur() - 2.2:
            times.append(t)
            t += r.uniform(0.28, 0.6)
        self.ts = np.array(times)
        n = len(times)
        self.phi = r.uniform(0, 2 * np.pi, n)
        d = r.uniform(0.32, 0.78, n)
        dx, dy = np.cos(self.phi), np.sin(self.phi)
        self.sx = c.cx + dx * c.R * 1.05
        self.sy = c.cy + dy * c.R * 1.05
        self.bx = c.cx + dx * (c.R + d * (c.W / 2 - c.R))
        self.by = c.cy + dy * (c.R + d * (c.H / 2 - c.R))
        self.tb = r.uniform(0.55, 0.85, n)
        kinds = r.choice(4, n, p=[0.4, 0.25, 0.2, 0.15])
        palettes = [GOLD, ORANGE, HOT, RED]
        sh, vx, vy, kk, gg, life, cols, tw = [], [], [], [], [], [], [], []
        for i in range(n):
            kind = kinds[i]
            m = int(r.integers(200, 320))
            if kind == 2:  # кольцо
                a = r.uniform(0, 2 * np.pi, m)
                tilt = r.uniform(0.25, 1.0)
                rot = r.uniform(0, np.pi)
                ux, uy = np.cos(a), np.sin(a) * tilt
                ux, uy = ux * np.cos(rot) - uy * np.sin(rot), ux * np.sin(rot) + uy * np.cos(rot)
                spd = np.full(m, r.uniform(330, 430))
            else:
                v = r.normal(0, 1, (m, 3))
                v /= np.linalg.norm(v, axis=1, keepdims=True)
                ux, uy = v[:, 0], v[:, 1]
                spd = r.uniform(340, 480) * r.uniform(0.9, 1.08, m)
            willow = kind == 1
            sh.append(np.full(m, i))
            vx.append(ux * spd * s)
            vy.append(uy * spd * s)
            kk.append(np.full(m, 1.0 if willow else 1.7))
            gg.append(np.full(m, (55 if willow else 120) * s))
            life.append(r.uniform(2.6, 3.4, m) if willow else r.uniform(1.6, 2.3, m))
            base = GOLD if willow else palettes[int(r.integers(0, 4))]
            cols.append(np.repeat(base[None, :], m, 0))
            tw.append(r.uniform(0, 1000, m))
        self.sh = np.concatenate(sh)
        self.vx = np.concatenate(vx)
        self.vy = np.concatenate(vy)
        self.k = np.concatenate(kk)
        self.g = np.concatenate(gg)
        self.life = np.concatenate(life)
        self.col = np.concatenate(cols).astype(np.float32)
        self.tw = np.concatenate(tw)
        self.flash = np.zeros(1)

    def _spark(self, idx, a):
        k, g = self.k[idx], self.g[idx]
        e = (1 - np.exp(-k * a)) / k
        sh = self.sh[idx]
        x = self.bx[sh] + self.vx[idx] * e
        y = self.by[sh] + (self.vy[idx] + g / k) * e - g * a / k
        return x, y

    def render(self, cv, t, amp):
        # полёт снаряда
        for i in np.nonzero((t >= self.ts) & (t < self.ts + self.tb))[0]:
            tau = t - self.ts[i]
            lag = np.clip(tau - np.arange(12) * 0.016, 0, None)
            f = 1 - (1 - lag / self.tb[i]) ** 2
            x = self.sx[i] + (self.bx[i] - self.sx[i]) * f
            y = self.sy[i] + (self.by[i] - self.sy[i]) * f
            cv.poly(np.stack([x, y], 1), amp * np.linspace(3.0, 0.0, 12), HOT)
            cv.glow(x[0], y[0], amp * 3.0, GOLD)
        # искры после разрыва
        age_all = t - self.ts[self.sh] - self.tb[self.sh]
        idx = np.nonzero((age_all >= 0) & (age_all < self.life))[0]
        if idx.size:
            a = age_all[idx]
            life = self.life[idx]
            fade = (1 - a / life) ** 1.4
            twinkle = np.where(a > 0.55 * life, (hash01(self.tw[idx] + np.floor(a * 16)) > 0.45) * 1.6, 1.0)
            col = self.col[idx] * (1 - a / life)[:, None] * 0.0 + self.col[idx]
            col = col + (RED[None, :] - col) * np.clip(a / life * 1.2, 0, 1)[:, None]
            J = 9
            xs, ys = [], []
            for j in range(J):
                x, y = self._spark(idx, np.clip(a - j * 0.03, 0, None))
                xs.append(x)
                ys.append(y)
            base = amp * fade * twinkle * 0.75
            for j in range(J - 1):
                cv.segs(xs[j], ys[j], xs[j + 1], ys[j + 1], base * (1 - j / J), col)
            cv.pts(xs[0], ys[0], base * 1.2, HOT)
        # вспышки разрыва
        for i in np.nonzero((t >= self.ts + self.tb) & (t < self.ts + self.tb + 0.35))[0]:
            a = t - self.ts[i] - self.tb[i]
            cv.glow(self.bx[i], self.by[i], amp * 70 * (1 - a / 0.35) ** 2, GOLD)

    def halo(self, t):
        launches = np.sum(np.exp(-np.clip(t - self.ts, 0, None) / 0.25) * (t >= self.ts))
        return 1.0 + 0.25 * min(launches, 2.0)


def bolt_path(rng, p0, p1, levels, rough):
    P = np.array([p0, p1], np.float64)
    disp = np.linalg.norm(np.subtract(p1, p0)) * rough
    for _ in range(levels):
        a, b = P[:-1], P[1:]
        mid = (a + b) / 2
        d = b - a
        nrm = np.stack([-d[:, 1], d[:, 0]], 1)
        nrm /= np.linalg.norm(nrm, axis=1, keepdims=True) + 1e-9
        mid += nrm * rng.normal(0, 1, (len(mid), 1)) * disp
        out = np.empty((len(P) * 2 - 1, 2))
        out[0::2] = P
        out[1::2] = mid
        P = out
        disp *= 0.55
    return P


class Lightning(Scene):
    gain = 2.0
    name = "lightning"

    def __init__(self, ctx, seed):
        super().__init__(ctx, seed)
        r = self.rng
        c = ctx
        self.bolts = []
        t = 0.2
        while t < self.dur() - 0.6:
            group = 3 if r.random() < 0.12 else 1
            for _ in range(group):
                a = r.uniform(0, 2 * np.pi)
                p0 = (c.cx + np.cos(a) * c.R * 1.02, c.cy + np.sin(a) * c.R * 1.02)
                a2 = a + r.normal(0, 0.35)
                dist = r.uniform(0.75, 1.15) * c.Rmax
                p1 = (c.cx + np.cos(a2) * dist, c.cy + np.sin(a2) * dist)
                main = bolt_path(r, p0, p1, 8, 0.16)
                segs = [(main, 1.0)]
                for _ in range(int(r.integers(2, 6))):
                    i0 = int(r.integers(len(main) // 6, len(main) * 3 // 4))
                    q0 = main[i0]
                    d = main[min(i0 + 8, len(main) - 1)] - q0
                    ang = math.atan2(d[1], d[0]) + r.choice([-1, 1]) * r.uniform(0.35, 0.9)
                    ln = r.uniform(0.15, 0.4) * dist
                    br = bolt_path(r, q0, (q0[0] + math.cos(ang) * ln, q0[1] + math.sin(ang) * ln), 6, 0.18)
                    segs.append((br, 0.45))
                    if r.random() < 0.5:
                        j0 = int(r.integers(len(br) // 4, len(br) * 3 // 4))
                        ang2 = ang + r.choice([-1, 1]) * r.uniform(0.3, 0.8)
                        ln2 = ln * r.uniform(0.3, 0.55)
                        q1 = br[j0]
                        segs.append((bolt_path(r, q1, (q1[0] + math.cos(ang2) * ln2, q1[1] + math.sin(ang2) * ln2), 5, 0.2), 0.25))
                restr = [(0.0, 1.0)] + [(r.uniform(0.07, 0.3), r.uniform(0.5, 0.9)) for _ in range(int(r.integers(1, 3)))]
                self.bolts.append((t + r.uniform(0, 0.05), segs, restr, p0))
            t += r.uniform(0.1, 0.28) * (2.0 if group > 1 else 1.0)

    @staticmethod
    def _intensity(tau, restr):
        if tau < 0 or tau > 0.6:
            return 0.0
        return sum(k * math.exp(-(tau - t0) / 0.07) for t0, k in restr if tau >= t0)

    def render(self, cv, t, amp):
        c = self.ctx
        for t0, segs, restr, p0 in self.bolts:
            I = self._intensity(t - t0, restr)
            if I < 0.02:
                continue
            for P, k in segs:
                cv.poly(P, amp * I * k * 3.0, HOT, step=0.6)
                cv.glow(P[::3, 0], P[::3, 1], amp * I * k * 6.0, ORANGE)
                if k == 1.0:
                    cv.poly(P + 1.2, amp * I * 1.4, GOLD, step=0.8)
                    cv.poly(P - 1.2, amp * I * 1.4, GOLD, step=0.8)
            cv.glow(p0[0], p0[1], amp * I * 30, GOLD)
            cv.glow(c.cx, c.cy, amp * I * 25, ORANGE)
        # потрескивание по кромке монеты
        win = math.floor(t / 0.07)
        rr = np.random.default_rng(10_000 + win)
        for _ in range(6):
            a = rr.uniform(0, 2 * np.pi)
            da = rr.uniform(0.25, 0.6)
            angs = np.linspace(a, a + da, 9)
            rad = c.R * (1.03 + 0.08 * np.sin(np.linspace(0, np.pi, 9)) * rr.uniform(0.5, 1.5))
            pts = np.stack([c.cx + rad * np.cos(angs), c.cy + rad * np.sin(angs)], 1)
            P = bolt_path(rr, pts[0], pts[-1], 4, 0.12)
            bend = np.interp(np.linspace(0, 1, len(P)), np.linspace(0, 1, 9), rad / c.R - 1.0)
            dirs = P - [c.cx, c.cy]
            dirs /= np.linalg.norm(dirs, axis=1, keepdims=True)
            P = P + dirs * bend[:, None] * c.R
            cv.poly(P, amp * 0.9, GOLD, step=0.7)

    def halo(self, t):
        I = sum(self._intensity(t - t0, restr) for t0, _, restr, _ in self.bolts)
        return 1.0 + 0.35 * min(I, 2.0)


class Heartbeat(Scene):
    gain = 2.6
    name = "heartbeat"

    def __init__(self, ctx, seed):
        super().__init__(ctx, seed)
        r = self.rng
        beats = []
        t = 0.5
        while t < self.dur() - 1.0:
            beats.append((t, 1.0))
            beats.append((t + 0.3, 0.55))
            t += 1.65
        self.beats = beats
        self.ph = [r.uniform(0, 2 * np.pi, 8) for _ in beats]
        m = 260
        self.deb = []
        for _ in beats:
            ang = r.uniform(0, 2 * np.pi, m)
            spd = r.uniform(250, 950, m) * ctx.s
            self.deb.append((np.cos(ang) * spd, np.sin(ang) * spd, r.uniform(0.9, 1.7, m), r.uniform(0.4, 1.0, m)))
        self.rays = r.uniform(0, 2 * np.pi, 56)
        self.rayl = r.uniform(0.25, 0.8, 56)

    def render(self, cv, t, amp):
        c = self.ctx
        for bi, (tb, k) in enumerate(self.beats):
            a = t - tb
            if a < 0 or a > 2.6:
                continue
            rad = c.R * 1.04 + c.Rmax * 0.62 * a ** 0.85
            I = amp * k * math.exp(-a / 0.95) * smooth(c.Rmax * 1.15, c.Rmax * 0.9, rad)
            n = int(2 * np.pi * rad / 0.8)
            th = np.linspace(0, 2 * np.pi, n, endpoint=False)
            noise = sum(np.sin((j + 3) * th + self.ph[bi][j]) / (j + 3) for j in range(8))
            rr = rad + noise * (6 + 26 * a) * c.s
            x, y = c.cx + rr * np.cos(th), c.cy + rr * np.sin(th)
            cv.pts(x, y, I * 1.5, HOT)
            rr2 = rr - (10 + 30 * a) * c.s
            cv.pts(c.cx + rr2 * np.cos(th), c.cy + rr2 * np.sin(th), I * 0.45, ORANGE)
            cv.glow(c.cx + rr[::6] * np.cos(th[::6]), c.cy + rr[::6] * np.sin(th[::6]), I * 2.0, ORANGE)
            vx, vy, life, br = self.deb[bi]
            alive = a < life
            if alive.any():
                xs, ys = [], []
                for j in range(6):
                    aa = max(a - j * 0.03, 0)
                    e = (1 - math.exp(-2.2 * aa)) / 2.2
                    xs.append(c.cx + vx[alive] * e + np.sign(vx[alive]) * 0)
                    ys.append(c.cy + vy[alive] * e)
                # обломки стартуют с кромки монеты
                d = np.hypot(vx[alive], vy[alive])
                ox, oy = vx[alive] / d * c.R * 1.05, vy[alive] / d * c.R * 1.05
                w = amp * k * br[alive] * (1 - a / life[alive]) ** 1.5 * 0.9
                for j in range(5):
                    cv.segs(xs[j] + ox, ys[j] + oy, xs[j + 1] + ox, ys[j + 1] + oy, w * (1 - j / 6), GOLD)
            if a < 0.35:
                f = amp * k * (1 - a / 0.35) ** 2
                r0 = c.R * 1.05
                r1 = c.R * (1.05 + self.rayl * (0.4 + 1.6 * a))
                cv.segs(c.cx + r0 * np.cos(self.rays), c.cy + r0 * np.sin(self.rays),
                        c.cx + r1 * np.cos(self.rays), c.cy + r1 * np.sin(self.rays), f * 1.2, HOT)

    def halo(self, t):
        v = 0.0
        for tb, k in self.beats:
            if t >= tb:
                v += k * math.exp(-(t - tb) / 0.18)
        return 1.0 + 0.7 * min(v, 1.5)


class Bokeh(Scene):
    """Золотые огни: мягкие круги не в фокусе плывут вверх, вспыхивают искорки."""

    gain = 1.0
    name = "bokeh"

    def __init__(self, ctx, seed):
        super().__init__(ctx, seed)
        r = self.rng
        c = ctx
        n = int(80 * max(c.W, c.H) / min(c.W, c.H))
        self.x0 = r.uniform(0, c.W, n)
        self.y0 = r.uniform(0, c.H, n)
        depth = r.random(n) ** 1.4  # 0 — далеко (мелкий, тусклый), 1 — близко (крупный)
        self.rad = (16 + 96 * depth) * c.s
        self.vy = (14 + 46 * depth) * c.s
        self.sw = r.uniform(0.15, 0.45, n)
        self.sp = r.uniform(0, 2 * np.pi, n)
        self.sa = r.uniform(10, 36, n) * c.s
        self.per = r.uniform(4.5, 8.5, n)
        self.ph = r.random(n)
        self.br = r.uniform(0.55, 1.0, n) * (1.15 - 0.45 * depth)
        pal = np.stack([GOLD, ORANGE, HOT, GOLD, EMBER * 1.3])
        self.col = pal[r.integers(0, len(pal), n)]
        m = 150
        self.gx = r.uniform(0, c.W, m)
        self.gy = r.uniform(0, c.H, m)
        self.gp = r.uniform(0.8, 2.2, m)
        self.gph = r.uniform(0, 2 * np.pi, m)

    def render(self, cv, t, amp):
        c = self.ctx
        hw, hh = c.W // 2, c.H // 2
        buf = np.zeros((hh, hw, 3), np.float32)
        span = c.H + 2 * self.rad
        y = (self.y0 - self.vy * t) % span - self.rad
        x = self.x0 + self.sa * np.sin(self.sw * t + self.sp)
        env = np.sin(np.pi * ((t / self.per + self.ph) % 1.0)) ** 1.2
        for i in range(len(x)):
            rr = self.rad[i] / 2
            px, py = x[i] / 2, y[i] / 2
            x0, x1 = max(0, int(px - rr - 2)), min(hw, int(px + rr + 3))
            y0, y1 = max(0, int(py - rr - 2)), min(hh, int(py + rr + 3))
            if x0 >= x1 or y0 >= y1:
                continue
            yy, xx = np.mgrid[y0:y1, x0:x1].astype(np.float32)
            d = np.hypot(xx + 0.5 - px, yy + 0.5 - py)
            disc = smooth(rr, rr - 1.3, d)
            shape = disc * (0.4 + 0.6 * smooth(0.5 * rr, rr, d) ** 2.5)
            w = amp * 0.24 * env[i] * self.br[i]
            buf[y0:y1, x0:x1] += (shape * w).astype(np.float32)[..., None] * self.col[i]
        cv.field(buf)
        # искорки: короткие резкие вспышки
        tw = np.maximum(0, np.sin(self.gp * t + self.gph)) ** 14
        on = tw > 0.02
        cv.pts(self.gx[on], self.gy[on], amp * 9 * tw[on], HOT)
        cv.glow(self.gx[on], self.gy[on], amp * 10 * tw[on], GOLD)

    def halo(self, t):
        return 1.05 + 0.05 * math.sin(t * 0.9)


class Ripples(Scene):
    """Капли: по тёмной глади вокруг монеты падают капли, расходятся круги."""

    gain = 2.2
    name = "ripples"

    def __init__(self, ctx, seed):
        super().__init__(ctx, seed)
        r = self.rng
        c = ctx
        s = c.s
        self.drops = []
        t = -2.0
        while t < self.dur():
            while True:
                x = r.uniform(0.04, 0.96) * c.W
                y = r.uniform(0.04, 0.96) * c.H
                if math.hypot(x - c.cx, y - c.cy) > c.R * 1.4:
                    break
            big = r.random() < 0.16
            m = 26 if big else 0
            self.drops.append(dict(
                t0=t, x=x, y=y, big=big,
                speed=r.uniform(105, 150) * s * (1.35 if big else 1.0),
                life=3.4 if big else r.uniform(2.0, 2.8),
                k=r.uniform(0.6, 1.0) * (1.5 if big else 1.0),
                gap=r.uniform(13, 19) * s,
                svx=r.normal(0, 70, m) * s, svy=-r.uniform(140, 300, m) * s, sl=r.uniform(0.45, 0.8, m)))
            t += r.uniform(0.14, 0.3)

    def render(self, cv, t, amp):
        c = self.ctx
        s = c.s
        g = 700 * s
        for D in self.drops:
            a = t - D["t0"]
            if a < 0 or a > D["life"]:
                continue
            fade = math.exp(-a / (1.0 if D["big"] else 0.75)) * smooth(D["life"], D["life"] * 0.8, a)
            rings = 4 if D["big"] else 3
            base = D["speed"] * a ** 0.8
            for k in range(rings):
                rk = base - k * D["gap"] * (1 + 0.5 * a)
                if rk <= 1.5:
                    continue
                I = amp * D["k"] * fade * (1 - k / (rings + 0.5)) ** 1.4
                n = max(24, int(2 * np.pi * rk / 0.85))
                th = np.linspace(0, 2 * np.pi, n, endpoint=False)
                ca, sa = np.cos(th), np.sin(th)
                cv.pts(D["x"] + rk * ca, D["y"] + rk * sa, I * 1.6, GOLD if k == 0 else ORANGE)
                r2 = rk - 3.0 * s
                if r2 > 1:
                    cv.pts(D["x"] + r2 * ca, D["y"] + r2 * sa, I * 0.7, ORANGE)
                cv.glow(D["x"] + rk * ca[::4], D["y"] + rk * sa[::4], I * 1.2, ORANGE)
            if a < 0.3:
                f = (1 - a / 0.3) ** 2
                cv.glow(D["x"], D["y"], amp * D["k"] * 28 * f, GOLD)
                cv.pts(D["x"], D["y"], amp * D["k"] * 12 * f, HOT)
            if D["big"]:
                ok = a < D["sl"]
                if ok.any():
                    xs, ys = [], []
                    for j in range(4):
                        aa = max(a - j * 0.025, 0)
                        xs.append(D["x"] + D["svx"][ok] * aa)
                        ys.append(D["y"] + D["svy"][ok] * aa + 0.5 * g * aa * aa)
                    w = amp * 0.9 * (1 - a / D["sl"][ok]) ** 1.2
                    for j in range(3):
                        cv.segs(xs[j], ys[j], xs[j + 1], ys[j + 1], w * (1 - j / 4), HOT)

    def halo(self, t):
        v = 0.0
        for D in self.drops:
            a = t - D["t0"]
            if D["big"] and 0 <= a < 0.6:
                v += math.exp(-a / 0.2)
        return 1.0 + 0.15 * min(v, 1.5)


class Magma(Scene):
    """Лава: от монеты по тёмной корке расходятся раскалённые трещины, по ним бегут волны жара."""

    gain = 1.0
    name = "magma"

    def __init__(self, ctx, seed):
        super().__init__(ctx, seed)
        r = self.rng
        c = ctx
        hw, hh = c.W // 2, c.H // 2
        cell = 105 * c.s / 2
        # сиды на дрожащей сетке → ячейки Вороного
        gx, gy = int(hw / cell) + 3, int(hh / cell) + 3
        src = np.full((hh, hw), 255, np.uint8)
        for j in range(gy):
            for i in range(gx):
                sx = int((i - 1 + r.uniform(0.1, 0.9)) * cell)
                sy = int((j - 1 + r.uniform(0.1, 0.9)) * cell)
                if 0 <= sx < hw and 0 <= sy < hh:
                    src[sy, sx] = 0
        _, lab = cv2.distanceTransformWithLabels(src, cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_CCOMP)
        # искривить границы: трещины рваные, а не прямые
        yy, xx = np.mgrid[0:hh, 0:hw].astype(np.float32)

        def noise(k, amp_px):
            g = r.random((max(3, int(hh / k)), max(3, int(hw / k)))).astype(np.float32) - 0.5
            return cv2.resize(g, (hw, hh), interpolation=cv2.INTER_CUBIC) * amp_px

        dx = noise(cell * 2.2, cell * 0.9) + noise(cell * 0.6, cell * 0.3)
        dy = noise(cell * 2.2, cell * 0.9) + noise(cell * 0.6, cell * 0.3)
        lab = cv2.remap(lab.astype(np.float32), xx + dx, yy + dy, cv2.INTER_NEAREST, borderMode=cv2.BORDER_REFLECT)
        lab = lab.astype(np.int64)
        crack = np.zeros((hh, hw), bool)
        crack[:, 1:] |= lab[:, 1:] != lab[:, :-1]
        crack[1:, :] |= lab[1:, :] != lab[:-1, :]
        d = cv2.distanceTransform(np.where(crack, 0, 255).astype(np.uint8), cv2.DIST_L2, 5)
        self.core = np.exp(-(d / 1.1) ** 2).astype(np.float32)
        self.soft = np.exp(-d / 5.0).astype(np.float32)
        nl = int(lab.max()) + 1
        self.cph = (r.random(nl) * 2 * np.pi)[lab].astype(np.float32)
        self.ck = r.uniform(0.6, 1.6, nl)[lab].astype(np.float32)
        self.crust = (r.random(nl) ** 2)[lab].astype(np.float32)
        self.rr = np.hypot((xx + 0.5) * 2 - c.cx, (yy + 0.5) * 2 - c.cy).astype(np.float32)
        self.waves = np.arange(0.4, self.dur(), r.uniform(1.6, 2.0))
        self.wspeed = c.Rmax * 0.55

    def _heat(self, t):
        c = self.ctx
        rr = self.rr
        reveal = smooth(c.R + c.Rmax * 0.9 * (t / 2.6), c.R + c.Rmax * 0.9 * (t / 2.6) - c.Rmax * 0.15, rr)
        heat = 0.12 + 0.9 * np.exp(-np.maximum(rr - c.R, 0) / (0.38 * c.Rmax))
        for tw in self.waves:
            a = t - tw
            if a < 0 or a > 3.2:
                continue
            front = c.R + self.wspeed * a
            heat = heat + 1.1 * math.exp(-a / 1.8) * np.exp(-((rr - front) / (0.12 * c.Rmax)) ** 2)
        flick = 0.72 + 0.28 * np.sin(self.ck * 1.9 * t + self.cph)
        return heat * flick * reveal

    def render(self, cv, t, amp):
        I = self._heat(t)
        hot = np.clip(self.core * I, 0, 1.6)
        mix = np.clip(hot - 0.6, 0, 1)[..., None]
        col = ORANGE[None, None, :] * (1 - mix) + GOLD[None, None, :] * mix
        E = (hot * 0.3 * amp)[..., None] * col
        E += (self.soft * I * 0.13 * amp)[..., None] * RED
        E += (self.crust * I * 0.02 * amp)[..., None] * EMBER
        cv.field(E.astype(np.float32))

    def halo(self, t):
        v = 0.0
        for tw in self.waves:
            a = t - tw
            if 0 <= a < 1.0:
                v += math.exp(-a / 0.25)
        return 1.08 + 0.3 * min(v, 1.2)


class Confetti(Scene):
    """Конфетти из золотой фольги: кружится, переворачивается и бликует."""

    gain = 1.0
    name = "confetti"

    def __init__(self, ctx, seed):
        super().__init__(ctx, seed)
        r = self.rng
        c = ctx
        s = c.s
        self.rate = 0.012 * c.W / s  # ~200 кусочков на экране в любом формате
        self.t_from = -14.0
        n = int(self.rate * (self.dur() - self.t_from + 1))
        self.n = n
        self.x0 = r.uniform(-0.05, 1.05, n) * c.W
        self.vy = r.uniform(80, 150, n) * s
        self.sa = r.uniform(12, 45, n) * s
        self.sw = r.uniform(1.2, 3.0, n)
        self.sp = r.uniform(0, 2 * np.pi, n)
        self.th0 = r.uniform(0, 2 * np.pi, n)
        self.om = r.uniform(-2.5, 2.5, n)
        self.f0 = r.uniform(0, 2 * np.pi, n)
        self.fo = r.uniform(3, 9, n) * r.choice([-1, 1], n)
        self.L = r.uniform(26, 42, n) * s
        self.wd = r.uniform(13, 21, n) * s
        pal = np.stack([GOLD, GOLD, ORANGE, HOT, RED * 1.2])
        self.col = pal[r.integers(0, len(pal), n)]
        self.br = r.uniform(0.6, 1.0, n)
        self.life = (c.H + 60 * s) / self.vy

    def render(self, cv, t, amp):
        c = self.ctx
        lo = max(0, int((t - self.life.max() - self.t_from) * self.rate))
        hi = min(self.n, int((t - self.t_from) * self.rate))
        idx = np.arange(lo, hi)
        a = t - (self.t_from + idx / self.rate)
        ok = (a >= 0) & (a < self.life[idx])
        idx, a = idx[ok], a[ok]
        if not idx.size:
            return
        x = self.x0[idx] + self.sa[idx] * np.sin(self.sw[idx] * a + self.sp[idx])
        y = -30 * c.s + self.vy[idx] * a
        th = self.th0[idx] + self.om[idx] * a
        fl = np.cos(self.f0[idx] + self.fo[idx] * a)
        ux, uy = np.cos(th), np.sin(th)
        vx, vy = -uy, ux
        L = self.L[idx] / 2
        wv = self.wd[idx] / 2 * fl
        face = 0.15 + 0.85 * fl ** 2 + 2.5 * np.abs(fl) ** 40  # блик, когда фольга встаёт к свету
        w = amp * self.br[idx] * face * 0.21
        col = self.col[idx]
        for k in np.linspace(-1, 1, 11):
            ox, oy = vx * wv * k, vy * wv * k
            cv.segs(x - ux * L + ox, y - uy * L + oy, x + ux * L + ox, y + uy * L + oy, w, col, step=0.8)

    def halo(self, t):
        return 1.06


class Smoke(Scene):
    """Дым после пламени: тёплые клубы поднимаются от монеты и закручиваются."""

    gain = 1.0
    name = "smoke"
    DT = 1 / 20

    def __init__(self, ctx, seed):
        super().__init__(ctx, seed)
        r = self.rng
        c = ctx
        self.K = K = max(3, round(7 * c.W / (1920 * c.s)))  # 7 струек в альбоме, 4 в вертикали
        self.rate = 130 * K
        self.t_from = -(c.H + 40 * c.s) / (80 * c.s) - 1
        n = int(self.rate * (self.dur() - self.t_from + 1))
        self.n = n
        # струйки из нескольких точек снизу кадра, как от благовоний; монету дым обтекает
        sx = (np.arange(K) + 0.5) / K * c.W + r.normal(0, 0.025, K) * c.W
        k = np.arange(n) % K
        self.x0 = sx[k] + r.normal(0, 3, n) * c.s
        self.y0 = np.full(n, c.H + 10 * c.s) + r.normal(0, 3, n) * c.s
        self.life = r.uniform(0.75, 1.0, n) * (c.H + 40 * c.s) / (80 * c.s)
        self.sph = r.uniform(0, 2 * np.pi, self.K)[k]
        self.br = r.uniform(0.5, 1.0, n)
        self.kick = r.normal(0, 1, n)

    def _vel(self, x, y, tt, kick, sph):
        c = self.ctx
        s = c.s
        vx = (50 * s * np.sin(y / (58 * s) + 0.9 * tt + sph) + 24 * s * np.sin(x / (110 * s) - 0.45 * tt + 1.7)
              + 16 * s * kick)
        vy = -(80 + 26 * np.sin(x / (120 * s) + 0.3 * tt) + 16 * np.cos(y / (70 * s) - 0.8 * tt)) * s
        dx, dy = x - c.cx, y - c.cy
        d = np.hypot(dx, dy) + 1e-3
        push = 40 * s * np.exp(-np.maximum(d - c.R, 0) / (0.35 * c.R))
        return vx + push * dx / d, vy + push * dy / d

    def render(self, cv, t, amp):
        lo = max(0, int((t - self.life.max() - self.t_from) * self.rate))
        hi = min(self.n, int((t - self.t_from) * self.rate))
        idx = np.arange(lo, hi)
        tb = self.t_from + idx / self.rate
        age = t - tb
        ok = (age >= 0) & (age < self.life[idx])
        idx, tb, age = idx[ok], tb[ok], age[ok]
        if not idx.size:
            return
        x = self.x0[idx].astype(np.float64)
        y = self.y0[idx].astype(np.float64)
        kick = self.kick[idx]
        sph = self.sph[idx]
        steps = np.floor(age / self.DT).astype(np.int64)
        frac = age - steps * self.DT
        px, py = x.copy(), y.copy()
        for k in range(int(steps.max()) if steps.size else 0):
            m = steps > k
            if not m.any():
                break
            tt = tb[m] + k * self.DT
            vx, vy = self._vel(x[m], y[m], tt, kick[m], sph[m])
            snap = steps[m] - 1 == k
            pxm, pym = px[m], py[m]
            pxm[snap], pym[snap] = x[m][snap], y[m][snap]
            px[m], py[m] = pxm, pym
            x[m] += vx * self.DT
            y[m] += vy * self.DT
        vx, vy = self._vel(x, y, tb + steps * self.DT, kick, sph)
        x += vx * frac
        y += vy * frac
        u = age / self.life[idx]
        env = smooth(0, 0.08, u) * (1 - u) ** 1.6 * self.br[idx]
        col = HOT[None, :] * np.exp(-age / 0.6)[:, None] + EMBER[None, :] * (1 - np.exp(-age / 0.6))[:, None]
        cv.segs(px, py, x, y, amp * 0.55 * env, col, step=1.0)
        cv.glow(x, y, amp * 1.4 * env, ORANGE * 0.5 + EMBER * 0.5)

    def halo(self, t):
        return 1.1 + 0.06 * math.sin(t * 5.3) * math.sin(t * 1.7)


class Flame(Scene):
    gain = 3.0
    name = "flame"

    def __init__(self, ctx, seed):
        super().__init__(ctx, seed)
        r = self.rng
        c = ctx
        self.rate = 1100
        n = int(self.rate * (self.dur() + 2))
        self.a = r.uniform(0, 2 * np.pi, n)
        self.vr = r.uniform(20, 90, n) * c.s
        self.buoy = r.uniform(140, 300, n) * c.s
        self.life = r.uniform(1.0, 2.0, n)
        self.sw = r.uniform(2, 5, n)
        self.sp = r.uniform(0, 6.28, n)
        self.sa = r.uniform(6, 22, n) * c.s
        self.br = r.uniform(0.4, 1.0, n)
        hw, hh = c.W // 2, c.H // 2
        yy, xx = np.mgrid[0:hh, 0:hw].astype(np.float32)
        dx = (xx + 0.5) * 2 - c.cx
        dy = (yy + 0.5) * 2 - c.cy
        self.rr = np.hypot(dx, dy)
        self.th = np.arctan2(dy, dx)
        self.ray_n = [9, 14, 23, 31]
        self.ray_w = [0.22, -0.15, 0.09, -0.06]
        self.ray_p = r.uniform(0, 6.28, 4)

    def _xy(self, idx, tau):
        c = self.ctx
        a = self.a[idx]
        x = c.cx + np.cos(a) * (c.R * 1.02 + self.vr[idx] * tau) + self.sa[idx] * np.sin(self.sw[idx] * tau + self.sp[idx]) * tau
        y = c.cy + np.sin(a) * (c.R * 1.02 + self.vr[idx] * tau) - 0.5 * self.buoy[idx] * tau ** 2
        return x, y

    def render(self, cv, t, amp):
        c = self.ctx
        f = np.zeros_like(self.th)
        for n, w, p in zip(self.ray_n, self.ray_w, self.ray_p):
            f += np.maximum(0, np.cos(n * (self.th - w * t) + p)) ** 6
        fall = np.exp(-np.maximum(self.rr - c.R, 0) / (0.32 * c.Rmax)) * smooth(c.R * 0.98, c.R * 1.15, self.rr)
        E = (f * fall * amp / self.gain * 0.16)[..., None] * ORANGE[None, None, :]
        cv.field(E.astype(np.float32))
        lo = max(0, int((t - 2.0) * self.rate))
        hi = min(len(self.a), int(t * self.rate))
        idx = np.arange(lo, hi)
        tau = t - idx / self.rate
        alive = tau < self.life[idx]
        idx, tau = idx[alive], tau[alive]
        if not idx.size:
            return
        k = tau / self.life[idx]
        col = HOT[None, :] * (1 - k)[:, None] ** 2 + RED[None, :] * (1 - (1 - k) ** 2)[:, None]
        w = amp * self.br[idx] * (1 - k) ** 1.3 * smooth(0, 0.08, tau) * 0.7
        pts = [self._xy(idx, np.maximum(tau - j * 0.035, 0)) for j in range(5)]
        for j in range(4):
            cv.segs(pts[j][0], pts[j][1], pts[j + 1][0], pts[j + 1][1], w * (1 - j / 5), col)
        cv.pts(pts[0][0], pts[0][1], w * 1.6, col)

    def halo(self, t):
        return 1.15 + 0.08 * math.sin(t * 7.0) * math.sin(t * 2.3)


SCENES = [Vortex, Fireworks, Bokeh, Lightning, Ripples, Heartbeat, Magma, Confetti, Flame, Smoke]
TOTAL = SLOT * len(SCENES)


# ---------------------------------------------------------------- монета и фон

def coin_layers(ctx):
    W, H, s, R = ctx.W, ctx.H, ctx.s, ctx.R
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    rr = np.hypot(xx + 0.5 - ctx.cx, yy + 0.5 - ctx.cy)

    ss = 4
    size = int(R * 1.55 * ss)
    font = ImageFont.truetype(FONT, size)
    font.set_variation_by_name(b"Bold")
    box = font.getbbox("₿")
    gw, gh = box[2] - box[0], box[3] - box[1]
    img = Image.new("L", (W * ss, H * ss), 0)
    ImageDraw.Draw(img).text((ctx.cx * ss - gw / 2 - box[0], ctx.cy * ss - gh / 2 - box[1]), "₿", font=font, fill=255)
    img = img.rotate(-12, resample=Image.BICUBIC, center=(ctx.cx * ss, ctx.cy * ss))
    mask = np.asarray(img.resize((W, H), Image.LANCZOS), np.float32) / 255.0
    inside = cv2.distanceTransform((mask > 0.5).astype(np.uint8), cv2.DIST_L2, 5)
    bevel = np.clip(inside / (7 * s), 0, 1)

    core = np.zeros((H, W, 3), np.float32)
    core += (mask * (2.6 + 9.0 * bevel))[..., None] * np.array([1.0, 0.55, 0.2], np.float32)
    g1 = cv2.GaussianBlur(mask, (0, 0), 5 * s)
    core += (g1 * 2.2)[..., None] * ORANGE
    # кольцо монеты: тонкая раскалённая кромка + мягкая полоса
    ring = np.exp(-((rr - R) / (2.6 * s)) ** 2) * 4.2 + np.exp(-((rr - R) / (11 * s)) ** 2) * 0.9
    ang = np.arctan2(yy - ctx.cy, xx - ctx.cx)
    tex = 0.8 + 0.12 * np.sin(5 * ang + 1.3) + 0.08 * np.sin(13 * ang + 0.4) + 0.05 * np.sin(29 * ang + 2.0)
    core += (ring * tex)[..., None] * GOLD
    inner = np.exp(-((rr - R * 0.86) / (2.0 * s)) ** 2) * 0.9
    core += inner[..., None] * ORANGE
    body = smooth(R * 0.99, R * 0.9, rr) * (0.18 + 0.35 * (rr / R) ** 3)
    core += body[..., None] * ORANGE

    halo = np.zeros((H, W, 3), np.float32)
    halo += (np.exp(-np.maximum(rr - R, 0) / (0.28 * R)) * smooth(R * 0.9, R * 1.02, rr) * 1.1)[..., None] * ORANGE
    halo += (np.exp(-(rr / (2.2 * R)) ** 2) * 0.2)[..., None] * ORANGE
    halo += (cv2.GaussianBlur(mask, (0, 0), 22 * s) * 1.4)[..., None] * ORANGE

    disk = smooth(R * 1.0, R * 0.9, rr).astype(np.float32)
    # туманность вокруг: статичная низкочастотная дымка
    rng = np.random.default_rng(77)
    gy, gx = max(4, round(7 * H / min(W, H))), max(4, round(7 * W / min(W, H)))
    neb = cv2.resize(rng.random((gy, gx)).astype(np.float32), (W, H), interpolation=cv2.INTER_CUBIC)
    neb2 = cv2.resize(rng.random((gy * 2, gx * 2)).astype(np.float32), (W, H), interpolation=cv2.INTER_CUBIC)
    nebula = np.clip(neb * 0.7 + neb2 * 0.3, 0, 1) ** 2 * np.exp(-(rr / (0.9 * ctx.Rmax)) ** 2) * 0.16
    ambient = nebula[..., None] * EMBER
    vign = np.clip(1 - 0.45 * (rr / ctx.Rmax) ** 2.2, 0, 1).astype(np.float32)
    return core, halo, disk[..., None], ambient, vign[..., None]


class Dust:
    """Пылинки, плывущие вверх. Все движения периодичны с периодом TOTAL — шва нет."""

    def __init__(self, ctx):
        r = np.random.default_rng(5)
        n = 420
        self.ctx = ctx
        self.x0 = r.uniform(0, ctx.W, n)
        self.y0 = r.uniform(0, ctx.H, n)
        self.k = r.integers(2, 5, n)
        self.kx = r.integers(1, 4, n)
        self.kt = r.integers(20, 60, n)
        self.p1 = r.uniform(0, 6.28, n)
        self.p2 = r.uniform(0, 6.28, n)
        self.br = r.uniform(0.15, 0.6, n)

    def render(self, cv, t):
        c = self.ctx
        ph = t / TOTAL
        y = (self.y0 - self.k * c.H * ph) % c.H
        x = self.x0 + 22 * c.s * np.sin(2 * np.pi * self.kx * ph + self.p1)
        w = self.br * (0.55 + 0.45 * np.sin(2 * np.pi * self.kt * ph + self.p2))
        cv.pts(x, y, w, ORANGE)


# ---------------------------------------------------------------- кадр

_G = {}


def _init(W, H):
    ctx = Ctx(W, H)
    _G["ctx"] = ctx
    _G["scenes"] = [cls(ctx, 1000 + i * 17) for i, cls in enumerate(SCENES)]
    _G["coin"] = coin_layers(ctx)
    _G["dust"] = Dust(ctx)


def active(t):
    out = []
    for i in range(len(SCENES)):
        tl = (t - i * SLOT + XF) % TOTAL
        if tl < SLOT + XF:
            amp = float(smooth(0, XF, tl) * smooth(SLOT + XF, SLOT, tl))
            if amp > 1e-3:
                out.append((i, tl, amp))
    return out


def frame(t):
    ctx = _G["ctx"]
    core, halo, disk, ambient, vign = _G["coin"]
    cv = Canvas(ctx)
    h = 1.0
    for i, tl, amp in active(t):
        sc = _G["scenes"][i]
        sc.render(cv, tl, amp * sc.gain)
        h += amp * (sc.halo(tl) - 1.0)
    _G["dust"].render(cv, t)
    E = cv.render()
    E *= 1.0 - 0.9 * disk
    E += ambient + core + halo * h
    out = (1.0 - np.exp(-E * 1.05)) * vign
    return np.clip(out * 255 + 0.5, 0, 255).astype(np.uint8)


def _frame_idx(n):
    return frame(n / FPS).tobytes()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--size", default="1920x1080")
    ap.add_argument("--out", required=True)
    ap.add_argument("--sheet", help="секунды через запятую: сохранить контрольные кадры одной картинкой")
    ap.add_argument("--seconds", type=float, help="рендерить только первые N секунд")
    ap.add_argument("--start", type=float, default=0.0)
    ap.add_argument("--jobs", type=int, default=max(1, (os.cpu_count() or 4) - 1))
    ap.add_argument("--crf", type=int, default=24)
    a = ap.parse_args()
    W, H = map(int, a.size.lower().split("x"))

    if a.sheet:
        _init(W, H)
        times = [float(v) for v in a.sheet.split(",")]
        tiles = []
        for t in times:
            img = frame(t)
            tw = 640 if W >= H else 360
            th = int(H * tw / W)
            tiles.append(cv2.resize(img, (tw, th), interpolation=cv2.INTER_AREA))
        cols = 3 if W >= H else 5
        while len(tiles) % cols:
            tiles.append(np.zeros_like(tiles[0]))
        rows = [np.concatenate(tiles[i:i + cols], 1) for i in range(0, len(tiles), cols)]
        cv2.imwrite(a.out, cv2.cvtColor(np.concatenate(rows, 0), cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 88])
        print(a.out)
        return

    n0 = int(round(a.start * FPS))
    total = int(round((a.seconds if a.seconds else TOTAL) * FPS))
    cmd = ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
           "-c:v", "libx264", "-preset", "slow", "-crf", str(a.crf), "-pix_fmt", "yuv420p", "-movflags", "+faststart",
           "-an", a.out]
    ff = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    with Pool(a.jobs, initializer=_init, initargs=(W, H)) as pool:
        for k, buf in enumerate(pool.imap(_frame_idx, range(n0, n0 + total), chunksize=2)):
            ff.stdin.write(buf)
            if k % (FPS * 10) == 0:
                print(f"{k / FPS:6.1f}s / {total / FPS:.1f}s", file=sys.stderr, flush=True)
    ff.stdin.close()
    sys.exit(ff.wait())


if __name__ == "__main__":
    main()
