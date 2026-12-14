import { readFileSync } from 'node:fs';
import { V0_MODEL, parseModelSpec } from './model';
import type { ModelSpec } from './model';
import type { MarketKind } from './types';

const cache = new Map<MarketKind, ModelSpec>();

/** Reads models/{kind}.json next to this module, else the v0 fallback. Node only. Cached per kind. */
export function loadModel(kind: MarketKind): ModelSpec {
  const hit = cache.get(kind);
  if (hit) return hit;
  const url = new URL(`./models/${kind}.json`, import.meta.url);
  let text: string | null = null;
  try {
    text = readFileSync(url, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  let spec: ModelSpec;
  if (text === null) spec = V0_MODEL(kind);
  else {
    try {
      spec = parseModelSpec(JSON.parse(text));
    } catch (e) {
      throw new Error(`invalid model file ${url.pathname}: ${(e as Error).message}`);
    }
    if (spec.kind !== kind) throw new Error(`invalid model file ${url.pathname}: kind ${spec.kind} != ${kind}`);
  }
  cache.set(kind, spec);
  return spec;
}
