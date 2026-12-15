import http from 'node:http';
import https from 'node:https';
import express from 'express';

const router = express.Router();

const FARM_PANEL_ORIGIN = (process.env.FARM_PANEL_URL || 'http://100.98.152.66:8789').replace(/\/+$/, '');

function proxyToFarm(upstreamUrl, method, headers, bodyBuf) {
  return new Promise((resolve, reject) => {
    const mod = upstreamUrl.protocol === 'https:' ? https : http;
    const req = mod.request(
      upstreamUrl,
      {
        method,
        headers,
        agent: false,
        timeout: 120_000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 502,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('Upstream timeout')));
    req.on('error', reject);
    if (bodyBuf && bodyBuf.length > 0) req.write(bodyBuf);
    req.end();
  });
}

// Reverse proxy from Neo3 admin route `/api/farm/*` to Windows `warmup_panel.py`.
router.all('*', async (req, res) => {
  try {
    // Ensure trailing slash on the root mount so relative `./api/...` URLs resolve under `/api/farm/`.
    if (req.baseUrl === '/api/farm' && req.originalUrl.split('?')[0] === '/api/farm') {
      const qs = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
      return res.redirect(302, `/api/farm/${qs}`);
    }

    const upstreamUrl = new URL(req.url || '/', `${FARM_PANEL_ORIGIN}/`);
    upstreamUrl.searchParams.delete('token');

    const headers = { connection: 'close' };
    if (req.headers['content-type']) {
      headers['content-type'] = String(req.headers['content-type']);
    }
    if (req.headers.accept) {
      headers.accept = String(req.headers.accept);
    }

    let bodyBuf = null;
    if (!['GET', 'HEAD'].includes(req.method.toUpperCase())) {
      if (Buffer.isBuffer(req.body)) {
        bodyBuf = req.body;
      } else if (typeof req.body === 'string') {
        bodyBuf = Buffer.from(req.body, 'utf8');
      } else if (req.body && Object.keys(req.body).length > 0) {
        bodyBuf = Buffer.from(JSON.stringify(req.body), 'utf8');
        headers['content-type'] = 'application/json; charset=utf-8';
      }
      if (bodyBuf) headers['content-length'] = String(bodyBuf.length);
    }

    const upstream = await proxyToFarm(upstreamUrl, req.method, headers, bodyBuf);
    if (upstream.headers['content-type']) {
      res.setHeader('Content-Type', String(upstream.headers['content-type']));
    }
    res.setHeader('Cache-Control', String(upstream.headers['cache-control'] || 'no-store'));
    res.status(upstream.status).send(upstream.body);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(502).json({
      error: `Панель фарма на Windows недоступна (${FARM_PANEL_ORIGIN}): ${message}`,
    });
  }
});

export default router;
