import { fileURLToPath } from 'node:url';

/** All paths are anchored at apps/backtest, whatever the working directory. */
const at = (rel: string): string => fileURLToPath(new URL(rel, import.meta.url));

export const PATHS = {
  raw: at('../data/raw'),
  bars: at('../data/bars'),
  cache: at('../data/cache'),
  reports: at('../reports'),
  models: at('../../../packages/core/src/models'),
};
