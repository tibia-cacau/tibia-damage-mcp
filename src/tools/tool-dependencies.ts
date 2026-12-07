import type { AppConfig } from '../config.js';
import type { DamageEngine } from '../engine/damage-engine.js';
import type { MetaRepository } from '../models/meta.models.js';

/** Everything a tool, resource or prompt needs; injected so tests can pass fakes. */
export interface ToolDependencies {
  readonly engine: DamageEngine;
  readonly meta: MetaRepository;
  readonly config: AppConfig;
}
