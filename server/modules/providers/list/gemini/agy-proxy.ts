import net from 'node:net';

const DEFAULT_AGY_PROXY_URL = 'http://127.0.0.1:12809';
const DEFAULT_NO_PROXY = 'localhost,127.0.0.1,::1,100.64.0.0/10,*.ts.net,.ts.net';

function isLocalPortOpen(host: string, port: number, timeoutMs = 250): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, host);
  });
}

/**
 * Returns a child-process environment for read-only `agy` commands (`usage`,
 * `models`) routed via the local AI bridge (`127.0.0.1:12809`) when open,
 * preventing geo-blocks and direct VPN drops while keeping localhost direct.
 */
export async function resolveAgyCommandEnv(baseEnv: NodeJS.ProcessEnv = process.env): Promise<NodeJS.ProcessEnv> {
  const configured = (baseEnv.NEO3_AGENT_PROXY_URL || '').trim();
  if (configured.toLowerCase() === 'off' || baseEnv.HTTPS_PROXY || baseEnv.https_proxy) {
    return baseEnv;
  }

  const candidate = configured || DEFAULT_AGY_PROXY_URL;
  try {
    const parsed = new URL(candidate);
    const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
    const host = parsed.hostname || '127.0.0.1';
    if ((host === '127.0.0.1' || host === 'localhost') && !(await isLocalPortOpen(host, port))) {
      return baseEnv;
    }
  } catch {
    return baseEnv;
  }

  const noProxy = baseEnv.NO_PROXY || baseEnv.no_proxy || DEFAULT_NO_PROXY;
  return {
    ...baseEnv,
    HTTPS_PROXY: candidate,
    HTTP_PROXY: candidate,
    https_proxy: candidate,
    http_proxy: candidate,
    NO_PROXY: noProxy,
    no_proxy: noProxy,
  };
}
