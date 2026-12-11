import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { SiteMonitorManager } from '../../src/monitor/index.js';
import { createHttpFetcher, decodeTextBody, assertSeedHostAllowed, parseSeedUrl } from '../../src/net/index.js';
import { startTestServer } from '../fixtures/test-server.js';

// Self-signed & expired test certificate fixture (for verifying unconditional HTTPS monitoring)
const TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQDKKgLKUQxILAsJ
DPJQjGJ9caApwEW/+g5mQmp0zviLsEw9oIGPRRvUVnFr4DlE4bDgpM5VdnaYaj+l
M7zGalh3x4tx6bsADfIg0BCZyDD7RsNqJfON3aSaExSDkk3TNyoCQtksJjvDIWni
6TfXl0+Az00a7gidFUCAV1Sj+Aq+TFnEGJ7iRCCIobfDjamFaNnCpdtsPDZE4T97
CY0Kf0DCO6iRdGyeMLH64SW6tDftQGDPXqvwGJZ2cg73mZcUiuhtQvKwfevg9QKg
CwhW0nSL8+TFRAaxw50yZubDiut3bL6YtcK63UzKZ13XSo1U5v4/skZhcljzafNX
uZBOIKLlAgMBAAECggEBAIMfan3kwY2SG3o8TnJWC4+HgjVyQws4WdyTmU6361dW
+qxCDaZqUZmQk7I/VYXKyJl762RdGKDU0QEKpJcg5M6Tu2sgCS0I3pHPweSshrCD
/j077lOGfbt9QqHv49BqCDI9P3S2O67dXjtRvulzd5p5Wm5sE2QnI5XajshnGjjA
TycJTAWnHMHD07sd5QYcEP3fJ8HljNEpyDLpZE/3UxuU74BqcWXneor5tN65ZlL9
na3egL7Q2paDkpwp7Wm+Cgk2egmIE/gxA6YDA0a95NJdEUi9yzhe/jgLpufl+SHa
wPNYGQLyDHi6PqbcqMwOy3rAcCd8yXdD85BY2GRH1AUCgYEA8MhOGeOJxepBWcyx
wIx1tBgRzQnWo/mGy55o1vL8Byhx3tJpVe1ou8NbfVb8iUxfuVGvdIR2OClbQQDw
ooIu9D5BelQursayFFKCEnC+EE0IoOvf4oX66hvdDl79FzQPCP4DJGQoVRCBnLHn
G0pH4Hz6V5xS7HcWoI230DiwAW8CgYEA1vDjOT5tcZbf9qwOKtKm5SpSTepxrCac
vAUKncPA2mpDnhMhXHEFb+lcMACe/UxpbZZdG4c1NRrRZ/YdXhar7zm9p6ZFiIoN
SHdT0mvktS/nzd/2F3l6vYNIPG4KTYKJgac+DNcHXAhqPfNQsX8kXJWdv00CdjAJ
FaiV1w8YzusCgYA02MHLjNVASxnsy7B3wlxTGrVNe0tQ0gNzzWDVTJ9kMsxLS4Mz
CNhj3YzHBcCHoeugkP0hZbFMwkb1DW/DOy9zC/bzEmbslU+ghjtmMLiGe2HZb+vD
nARmPZdXACIsZZCnOJkX86Omh+jqq2E97B+6dbO8ZuMMY1bkBjbBzK9UoQKBgQCI
rKo/9zNOnFqTlvp3PnXDmPK2+tIHXpIheK80fIpAGHwgoxd+mZuUevYUzABNHu6X
MZrI62Po/cGUcspfztjLiJLRbQgf93DU2JPjZJoMoIaswbHRYXyrzzP6wRoqCUx4
tijdr0nNusgb1oFELI2plbW2NDjRgF/2drm5A6+JuwKBgE80WNMkHkAzazE6+IEz
ujueL5WUh8MTD6rgkeTJi7Ltcf5HIdIliXlk+G0ZkA17vV0QpDupzvCH3NNMFDes
nkJ8Jjsv8atY/Sl/UlN7m+RJJI1XdZm0/aCJSdicqBmF6JJuv5/2GxtKvHbcu44V
u9vJudyx25RMR4AJwuUVxuaB
-----END PRIVATE KEY-----`;

const TEST_CERT = `-----BEGIN CERTIFICATE-----
MIICyDCCAbCgAwIBAgIIGPm3BvKdopAwDQYJKoZIhvcNAQELBQAwFDESMBAGA1UEAxMJbG9jYWxo
b3N0MB4XDTI2MTIwNDA5MDc1NVoXDTI2MTIwNzA5MDc1NVowFDESMBAGA1UEAxMJbG9jYWxob3N0
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAyioCylEMSCwLCQzyUIxifXGgKcBFv/oO
ZkJqdM74i7BMPaCBj0Ub1FZxa+A5ROGw4KTOVXZ2mGo/pTO8xmpYd8eLcem7AA3yINAQmcgw+0bD
aiXzjd2kmhMUg5JN0zcqAkLZLCY7wyFp4uk315dPgM9NGu4InRVAgFdUo/gKvkxZxBie4kQgiKG3
w42phWjZwqXbbDw2ROE/ewmNCn9AwjuokXRsnjCx+uElurQ37UBgz16r8BiWdnIO95mXFIrobULy
sH3r4PUCoAsIVtJ0i/PkxUQGscOdMmbmw4rrd2y+mLXCut1Mymdd10qNVOb+P7JGYXJY82nzV7mQ
TiCi5QIDAQABox4wHDAaBgNVHREEEzARgglsb2NhbGhvc3SHBH8AAAEwDQYJKoZIhvcNAQELBQAD
ggEBAEdp4klqok1tTTMrheOk9VA6TkKW1D5hh+1f+HnmItAfYIkOFQE48CLKG7BjC42qs8MGs0+u
i+tZ9he/xyeb94dkeR9NsnGcfjefBoaKGlQyXde/ZUVGHdqriB1IE78/38PvjrgKxX6AdGyH2E9L
B0ZYVohF9QYS7r5aZTD+qI+LI9s+OjL2dhD/S4PQ11/Q2aBmkaAFcCtQ2tlEBRkJpXnOlK5wTWVW
YXVD+AYF3smn4P8WP4A4x9AuMTbtdhqBJ09cCO8UEvohMBdrKEducRAvzdEUGa1W2d0gVSGTDq4y
DJcswYa0+MXh9fwfptgbdU576Syb8EltNoaKUdD7USU=
-----END CERTIFICATE-----`;

describe('SitePulse HTTP fetcher and host guard', () => {
  it('blocks private hosts by default and fetches when explicitly allowed', async () => {
    const fixture = await startTestServer();
    const fetcher = createHttpFetcher();
    try {
      const blocked = await fetcher.fetch({
        url: fixture.baseUrl,
        timeoutMs: 2000,
        maxRedirects: 5,
        maxBodyBytes: 1024 * 1024,
        allowPrivateHosts: false,
      });
      expect(blocked.errorCode).toBe('SSRF_BLOCKED');

      const allowed = await fetcher.fetch({
        url: fixture.baseUrl,
        timeoutMs: 2000,
        maxRedirects: 5,
        maxBodyBytes: 1024 * 1024,
        allowPrivateHosts: true,
      });
      expect(allowed.statusCode).toBe(200);
      expect(allowed.ok).toBe(true);
      expect(allowed.body).toContain('SiteScan Demo Home');
    } finally {
      await fetcher.close?.();
      await fixture.close();
    }
  });

  it('connects unconditionally to HTTPS sites with self-signed or expired SSL certificates', async () => {
    const html = '<html><head><title>Internal Self-Signed Portal</title></head><body><h1>사내 포털 정상</h1></body></html>';
    const gzipped = gzipSync(Buffer.from(html, 'utf8'));
    const server = https.createServer({ key: TEST_KEY, cert: TEST_CERT }, (_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Encoding': 'gzip',
      });
      res.end(gzipped);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `https://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const fetcher = createHttpFetcher();
    const manager = new SiteMonitorManager(':memory:');

    try {
      const fetched = await fetcher.fetch({
        url,
        timeoutMs: 3000,
        maxRedirects: 5,
        maxBodyBytes: 1024 * 1024,
        allowPrivateHosts: true,
      });
      expect(fetched.statusCode).toBe(200);
      expect(fetched.ok).toBe(true);
      expect(fetched.error).toBeUndefined();
      expect(fetched.body).toContain('사내 포털 정상');

      const target = await manager.addTarget({
        name: 'Self-Signed Portal',
        url,
        intervalSec: 60,
        timeoutMs: 3000,
        allowPrivateHosts: true,
        expectedKeyword: '사내 포털 정상',
      });
      const list = manager.listMonitors();
      const summary = list.monitors.find((m) => m.target.id === target.id);
      expect(summary?.latestCheck?.statusCode).toBe(200);
      expect(summary?.latestCheck?.healthy).toBe(true);
      expect(summary?.latestCheck?.title).toBe('Internal Self-Signed Portal');
      expect(summary?.latestCheck?.keywordMatched).toBe(true);
    } finally {
      await manager.close();
      await fetcher.close?.();
      const closing = new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
      server.closeAllConnections();
      await closing;
    }
  });

  it('validates seed URLs and decodes UTF-8 and declared charsets', async () => {
    expect(() => parseSeedUrl('ftp://example.com')).toThrow();
    await expect(assertSeedHostAllowed(parseSeedUrl('http://127.0.0.1:8080'), false)).rejects.toThrow(/SSRF_BLOCKED/);
    await expect(assertSeedHostAllowed(parseSeedUrl('http://127.0.0.1:8080'), true)).resolves.toBeUndefined();

    const utf8Bytes = new TextEncoder().encode('<html><head><meta charset="utf-8"></head><body>안녕 SitePulse</body></html>');
    expect(decodeTextBody(utf8Bytes, 'text/html; charset=utf-8')).toContain('안녕 SitePulse');
  });
});
