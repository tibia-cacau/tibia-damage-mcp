import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_META_TTL_MS,
  DEFAULT_RATE_LIMIT_BURST,
  DEFAULT_RATE_LIMIT_PER_SECOND,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_RESULT_CACHE_SIZE,
  DEFAULT_TIBIATOOLS_API_URL,
  PACKAGE_NAME,
  PACKAGE_VERSION,
} from './constants/app.constants.js';

/** Runtime configuration, read from environment variables (see `.env.example`). */
export interface AppConfig {
  /** Base URL of the TibiaTools API (`/damage` and `/meta` are appended). */
  readonly tibiatoolsApiUrl: string;
  readonly userAgent: string;
  readonly requestTimeoutMs: number;
  readonly rateLimitPerSecond: number;
  readonly rateLimitBurst: number;
  readonly metaTtlMs: number;
  readonly resultCacheSize: number;
  /** Directory for the on-disk meta cache; `null` disables disk caching. */
  readonly cacheDirectory: string | null;
}

function readPositiveNumber(params: { readonly value: string | undefined; readonly fallback: number }): number {
  const parsed = Number(params.value);
  const isValid = params.value !== undefined && Number.isFinite(parsed) && parsed > 0;
  return isValid ? parsed : params.fallback;
}

function defaultCacheDirectory(environment: NodeJS.ProcessEnv): string {
  const base = environment['LOCALAPPDATA'] ?? environment['XDG_CACHE_HOME'] ?? join(homedir(), '.cache');
  return join(base, PACKAGE_NAME);
}

/** Builds the configuration from an environment map (defaults to `process.env`). */
export function loadConfig(environment: NodeJS.ProcessEnv = process.env): AppConfig {
  const isDiskCacheDisabled = environment['TIBIA_MCP_DISABLE_DISK_CACHE'] === '1';

  return {
    tibiatoolsApiUrl: (environment['TIBIATOOLS_API_URL'] ?? DEFAULT_TIBIATOOLS_API_URL).replace(/\/+$/, ''),
    userAgent: `${PACKAGE_NAME}/${PACKAGE_VERSION}`,
    requestTimeoutMs: readPositiveNumber({ value: environment['TIBIA_MCP_TIMEOUT_MS'], fallback: DEFAULT_REQUEST_TIMEOUT_MS }),
    rateLimitPerSecond: readPositiveNumber({ value: environment['TIBIA_MCP_RATE_PER_SECOND'], fallback: DEFAULT_RATE_LIMIT_PER_SECOND }),
    rateLimitBurst: readPositiveNumber({ value: environment['TIBIA_MCP_RATE_BURST'], fallback: DEFAULT_RATE_LIMIT_BURST }),
    metaTtlMs: readPositiveNumber({ value: environment['TIBIA_MCP_META_TTL_MS'], fallback: DEFAULT_META_TTL_MS }),
    resultCacheSize: readPositiveNumber({ value: environment['TIBIA_MCP_RESULT_CACHE_SIZE'], fallback: DEFAULT_RESULT_CACHE_SIZE }),
    cacheDirectory: isDiskCacheDisabled ? null : (environment['TIBIA_MCP_CACHE_DIR'] ?? defaultCacheDirectory(environment)),
  };
}
