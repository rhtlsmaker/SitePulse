import { describe, expect, it } from 'vitest';
import { createHttpFetcher, decodeTextBody, assertSeedHostAllowed, parseSeedUrl } from '../../src/net/index.js';
import { startTestServer } from '../fixtures/test-server.js';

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

  it('validates seed URLs and decodes UTF-8 and declared charsets', async () => {
    expect(() => parseSeedUrl('ftp://example.com')).toThrow();
    await expect(assertSeedHostAllowed(parseSeedUrl('http://127.0.0.1:8080'), false)).rejects.toThrow(/SSRF_BLOCKED/);
    await expect(assertSeedHostAllowed(parseSeedUrl('http://127.0.0.1:8080'), true)).resolves.toBeUndefined();

    const utf8Bytes = new TextEncoder().encode('<html><head><meta charset="utf-8"></head><body>안녕 SitePulse</body></html>');
    expect(decodeTextBody(utf8Bytes, 'text/html; charset=utf-8')).toContain('안녕 SitePulse');
  });
});
