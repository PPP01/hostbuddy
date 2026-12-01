import crypto from 'node:crypto';

function sha256(val) {
  return crypto.createHash('sha256').update(String(val)).digest();
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

function parseCookies(header) {
  const map = new Map();
  if (!header) return map;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    map.set(k, v);
  }
  return map;
}

/**
 * Erzeugt den Zugriffsschutz für Host-Header, Einmal-Token-Tausch, Sitzungs-Cookie und Client-Schlüssel.
 *
 * Jedes Browserfenster bekommt ein eigenes Einmal-Token (`issueToken`), das nach `tokenTtlMs` verfällt;
 * `bootstrapToken` ist ein vorregistriertes Token ohne Ablauf. Der Client-Schlüssel (`clientKey`) ist der
 * Zugang der GNOME-Erweiterung über den Header `X-SSM-Key`.
 */
export function createGuard(opts) {
  const { bootstrapToken, hostHeader, onExchanged, clientKey } = opts;
  const tokenTtlMs = opts.tokenTtlMs ?? 60000;
  const now = opts.now ?? Date.now;
  const sessionKey = opts.newSessionKey ? opts.newSessionKey() : crypto.randomBytes(32).toString('hex');
  // Offene Tokens → Ablaufzeitpunkt (ms).
  const tokens = new Map();
  if (bootstrapToken) tokens.set(bootstrapToken, Infinity);

  function dropExpired() {
    const t = now();
    for (const [token, expiresAt] of tokens) {
      if (expiresAt <= t) tokens.delete(token);
    }
  }

  function issueToken() {
    dropExpired();
    const token = crypto.randomBytes(32).toString('hex');
    tokens.set(token, now() + tokenTtlMs);
    return token;
  }

  // Sucht das passende offene Token zeitkonstant je Kandidat; liefert es oder null.
  function takeToken(candidate) {
    dropExpired();
    let found = null;
    for (const token of tokens.keys()) {
      if (safeEqual(candidate, token)) found = token;
    }
    if (found !== null) tokens.delete(found);
    return found;
  }

  function exchange(req, res, body) {
    const urlPath = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (req.method !== 'POST' || urlPath !== '/auth') {
      return false;
    }

    if (req.headers?.host !== hostHeader) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Ungültiger Host');
      return true;
    }

    const params = new URLSearchParams(body);
    const token = takeToken(params.get('t') ?? '');
    if (token === null) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Ungültiges oder bereits eingelöstes Token');
      return true;
    }

    onExchanged?.(token);
    res.writeHead(200, {
      'Set-Cookie': `ssm=${sessionKey}; HttpOnly; SameSite=Strict; Path=/`,
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(
      '<!doctype html><html><head><meta charset="utf-8">' +
      '<meta http-equiv="refresh" content="0; url=/">' +
      '</head><body><script>location.replace("/");</script></body></html>'
    );
    return true;
  }

  function check(req, { mutating }) {
    const headers = req.headers ?? {};
    if (headers.host !== hostHeader) {
      return { ok: false, status: 403, message: 'Ungültiger Host-Header' };
    }

    let client = 'window';
    const keyHeader = headers['x-ssm-key'];
    if (clientKey && typeof keyHeader === 'string' && keyHeader !== '' && safeEqual(keyHeader, clientKey)) {
      client = 'tray';
    } else {
      const cookies = parseCookies(headers.cookie);
      const sessionCookie = cookies.get('ssm') ?? '';
      if (!sessionCookie || !safeEqual(sessionCookie, sessionKey)) {
        return { ok: false, status: 401, message: 'Nicht angemeldet' };
      }
    }

    if (mutating) {
      if (headers['x-ssm'] !== '1') {
        return { ok: false, status: 403, message: 'Fehlender X-SSM-Header' };
      }
      const ct = (headers['content-type'] ?? '').toLowerCase();
      if (!ct.startsWith('application/json')) {
        return { ok: false, status: 403, message: 'Ungültiger Content-Type' };
      }
    }

    return { ok: true, client };
  }

  return { exchange, check, issueToken };
}
