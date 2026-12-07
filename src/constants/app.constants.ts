export const PACKAGE_NAME = 'tibia-damage-mcp';
export const PACKAGE_VERSION = '0.1.0';
export const PACKAGE_LICENCE = 'EUPL-1.2';
export const PACKAGE_SOURCE_URL = 'https://github.com/tibia-cacau/tibia-damage-mcp';

export const DEFAULT_TIBIATOOLS_API_URL = 'https://tibiatools.io/api/v1';
export const TIBIATOOLS_SITE_URL = 'https://tibiatools.io';
export const TIBIATOOLS_CALCULATOR_URL = 'https://tibiatools.io/tools/calculator';

/** Credit required by the TibiaTools author's permission (2026-12-02). */
export const TIBIATOOLS_CREDIT = 'Powered by TibiaTools (https://tibiatools.io), by Kikaro';
export const CLASSIFICADOR_CREDIT = 'Medição: Classificador by Porfz (https://lucasporfz.github.io/classificador/)';
/** Credit for rotation presets taken from TibiaPal (used with Kusnier's permission, 2026-12-06). */
export const TIBIAPAL_CREDIT = 'Rotações: TibiaPal by Kusnier (https://tibiapal.com/damage-calculator), usadas com permissão';
/** Credit for the default creatures-hit table (TibiaPal "Average Targets", built from Porfz's study). */
export const TIBIAPAL_TARGETS_CREDIT =
  'Médias de alvos: TibiaPal by Kusnier (https://tibiapal.com/damage-calculator), a partir do estudo do Porfz com o Classificador; usadas com permissão';
export const TIBIAWIKI_CREDIT = 'Game data referenced from TibiaWiki (https://tibia.fandom.com), CC BY-SA';

export const ONE_SECOND_IN_MS = 1_000;
export const TWELVE_HOURS_IN_MS = 12 * 60 * 60 * ONE_SECOND_IN_MS;

/** Public API limit: 1 req/s with an initial burst of 10 (`openapi.ts:83-85`); we stay below it. */
export const DEFAULT_RATE_LIMIT_PER_SECOND = 1;
export const DEFAULT_RATE_LIMIT_BURST = 8;
export const DEFAULT_REQUEST_TIMEOUT_MS = 10 * ONE_SECOND_IN_MS;
export const DEFAULT_META_TTL_MS = TWELVE_HOURS_IN_MS;
export const DEFAULT_RESULT_CACHE_SIZE = 500;

export const AUTO_ATTACK_SPELL_ID = 1;
