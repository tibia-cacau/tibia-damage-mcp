/** Port used when neither `PORT` nor a KingHost `PORT_<app>` variable is set. */
export const DEFAULT_HTTP_PORT = 3000;
/** Loopback by default: in production the reverse proxy (Apache/Nginx) is the only public entry. */
export const DEFAULT_HTTP_HOST = '127.0.0.1';

const MAX_TCP_PORT = 65_535;
const KINGHOST_PORT_VARIABLE = /^PORT_/;

/** Where the HTTP entry point listens. */
export interface ListenOptions {
  readonly port: number;
  readonly host: string;
}

function parsePort(value: string | undefined): number | null {
  const parsed = Number(value);
  const isValid = Number.isInteger(parsed) && parsed > 0 && parsed <= MAX_TCP_PORT;
  return isValid ? parsed : null;
}

/**
 * Resolves the listen port: `PORT`, else the first `PORT_*` variable in name order
 * (KingHost exposes the panel-assigned port as `PORT_<script name>`), else 3000.
 * Invalid values are skipped.
 */
export function resolvePort(environment: NodeJS.ProcessEnv): number {
  const kingHostNames = Object.keys(environment)
    .filter((name) => KINGHOST_PORT_VARIABLE.test(name))
    .sort();
  const candidates = [environment['PORT'], ...kingHostNames.map((name) => environment[name])];
  const port = candidates.map(parsePort).find((candidate) => candidate !== null);
  return port ?? DEFAULT_HTTP_PORT;
}

/** Resolves host and port of the HTTP entry point from the environment. */
export function resolveListenOptions(environment: NodeJS.ProcessEnv): ListenOptions {
  const host = environment['HOST']?.trim();
  return { port: resolvePort(environment), host: host ? host : DEFAULT_HTTP_HOST };
}

/** `TRUST_PROXY=1` makes the rate limiter read the client IP from `X-Forwarded-For`. */
export function isProxyTrusted(environment: NodeJS.ProcessEnv): boolean {
  return environment['TRUST_PROXY'] === '1';
}
