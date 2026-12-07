import { describe, expect, it } from 'vitest';
import { DEFAULT_HTTP_HOST, DEFAULT_HTTP_PORT, isProxyTrusted, resolveListenOptions, resolvePort } from './listen-options.js';

describe('listen options', () => {
  describe('resolvePort', () => {
    it('prefers PORT', () => {
      const port = resolvePort({ PORT: '4000', PORT_tibia: '5000' });

      expect(port).toBe(4000);
    });

    it('falls back to the first PORT_* variable in name order (KingHost)', () => {
      const port = resolvePort({ PORT_zeta: '5002', PORT_alpha: '5001' });

      expect(port).toBe(5001);
    });

    it('skips invalid values', () => {
      const port = resolvePort({ PORT: 'abc', PORT_a: '70000', PORT_b: '0', PORT_c: '5003' });

      expect(port).toBe(5003);
    });

    it('defaults to 3000', () => {
      const port = resolvePort({});

      expect(port).toBe(DEFAULT_HTTP_PORT);
    });
  });

  describe('resolveListenOptions', () => {
    it('uses HOST when set', () => {
      const options = resolveListenOptions({ HOST: ' 0.0.0.0 ', PORT: '8080' });

      expect(options).toEqual({ host: '0.0.0.0', port: 8080 });
    });

    it.each([{}, { HOST: '   ' }])('defaults to loopback for %j', (environment) => {
      const options = resolveListenOptions(environment);

      expect(options.host).toBe(DEFAULT_HTTP_HOST);
    });
  });

  describe('isProxyTrusted', () => {
    it.each([
      [{ TRUST_PROXY: '1' }, true],
      [{ TRUST_PROXY: 'true' }, false],
      [{}, false],
    ])('reads %j as %s', (environment, expected) => {
      const isTrusted = isProxyTrusted(environment);

      expect(isTrusted).toBe(expected);
    });
  });
});
