/**
 * Reads Wheel of Destiny codes of the official tibia.com planner (the code alone or the planner link).
 *
 * Planner code format (worked out against the official planner, 2026-12-06):
 * - 1st char: vocation initial (K, P, S, D, M); 2nd char: format version ("1");
 * - the rest: base64url of a raw-deflated 60-byte block:
 *   - bytes 0–35: promotion points of each slice (0–200), in `wheel-layout.json` order;
 *   - bytes 36–59: 8 gem vessels × 3 mod ids (basic 1, basic 2, supreme); 255 = no mod.
 */

import { inflateRawSync } from 'node:zlib';
import type { VocationId } from '../models/meta.models.js';

export const WHEEL_SLICE_COUNT = 36;
export const WHEEL_VESSEL_COUNT = 8;
const MODS_PER_VESSEL = 3;
const BLOCK_SIZE = WHEEL_SLICE_COUNT + WHEEL_VESSEL_COUNT * MODS_PER_VESSEL;
const NO_MOD = 255;
const SUPPORTED_VERSION = '1';
const MAX_INPUT_LENGTH = 4000;
const MAX_CODE_LENGTH = 200;
/** Guard against deflate bombs: a valid block is 60 bytes. */
const MAX_INFLATED_BYTES = 1024;
const CODE_PATTERN = /^[KPSDM][0-9][-_A-Za-z0-9]{4,}$/;
const URL_CODE_PATTERN = /[?&]code=([-_.~A-Za-z0-9%]+)/i;

const VOCATION_BY_INITIAL: Readonly<Record<string, VocationId>> = {
  K: 'knight',
  P: 'paladin',
  S: 'sorcerer',
  D: 'druid',
  M: 'monk',
};

/** Mods of one gem vessel; null where the slot is empty. */
export interface DecodedVessel {
  readonly basicMod1: number | null;
  readonly basicMod2: number | null;
  readonly supremeMod: number | null;
}

export interface DecodedWheel {
  readonly code: string;
  readonly vocation: VocationId;
  /** Points per slice, in `wheel-layout.json` order. */
  readonly points: readonly number[];
  readonly vessels: readonly DecodedVessel[];
}

/** A wheel code found in the player's input. */
export interface WheelInput {
  readonly code: string;
  readonly source: 'code' | 'tibia.com';
}

export class WheelCodeError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'WheelCodeError';
  }
}

/** Finds the wheel code in a raw code or a tibia.com planner link (`…wheelofdestinyplanner&code=…`). */
export function extractWheelInput(input: string): WheelInput {
  const text = input.trim();
  if (text.length === 0) throw new WheelCodeError('Cole o link ou o código da roda.');
  if (text.length > MAX_INPUT_LENGTH) throw new WheelCodeError('Texto grande demais para um link de roda.');

  const fromUrl = URL_CODE_PATTERN.exec(text);
  if (fromUrl?.[1]) {
    return { code: safeDecode(fromUrl[1]), source: /tibia\.com/i.test(text) ? 'tibia.com' : 'code' };
  }
  return { code: text, source: 'code' };
}

/** Decodes a planner code. Throws `WheelCodeError` with a pt-BR message when it is not valid. */
export function decodeWheelCode(code: string): DecodedWheel {
  const trimmed = code.trim();
  if (trimmed.length > MAX_CODE_LENGTH || !CODE_PATTERN.test(trimmed)) {
    throw new WheelCodeError('Isso não parece um código da roda do tibia.com (ex.: "K1Y2BgSJ…").');
  }
  const vocation = VOCATION_BY_INITIAL[trimmed[0] ?? ''];
  if (!vocation) throw new WheelCodeError('O código não começa com a inicial de uma vocação (K, P, S, D ou M).');
  if (trimmed[1] !== SUPPORTED_VERSION) {
    throw new WheelCodeError('Versão de código da roda não suportada. Abra o link no planner do tibia.com e copie o código de novo.');
  }

  const block = inflate(trimmed.slice(2));
  if (block.length !== BLOCK_SIZE) throw new WheelCodeError('Código da roda com tamanho inesperado.');

  const points = Array.from(block.subarray(0, WHEEL_SLICE_COUNT));
  const vessels = Array.from({ length: WHEEL_VESSEL_COUNT }, (_, index): DecodedVessel => {
    const offset = WHEEL_SLICE_COUNT + index * MODS_PER_VESSEL;
    return { basicMod1: mod(block[offset]), basicMod2: mod(block[offset + 1]), supremeMod: mod(block[offset + 2]) };
  });
  return { code: trimmed, vocation, points, vessels };
}

function inflate(base64url: string): Buffer {
  try {
    return inflateRawSync(Buffer.from(base64url, 'base64url'), { maxOutputLength: MAX_INFLATED_BYTES });
  } catch {
    throw new WheelCodeError('Não consegui ler o código da roda: ele está incompleto ou foi copiado errado.');
  }
}

function mod(value: number | undefined): number | null {
  return value === undefined || value === NO_MOD ? null : value;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
