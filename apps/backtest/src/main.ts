import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { buildDay } from './buildBars';
import { type BinanceMarket, dateRange, download, rawZipPath } from './download';
import { PATHS } from './paths';

type Args = Record<string, string | true>;

function parseArgs(argv: string[]): Args {
  const out: Args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) continue;
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      out[a.slice(2)] = next;
      i++;
    } else out[a.slice(2)] = true;
  }
  return out;
}

function str(args: Args, key: string, fallback?: string): string {
  const v = args[key];
  if (typeof v === 'string') return v;
  if (fallback !== undefined) return fallback;
  throw new Error(`missing --${key}`);
}

const yesterday = (): string => new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

async function cmdDownload(args: Args): Promise<void> {
  const markets = str(args, 'markets', 'futures,spot').split(',') as BinanceMarket[];
  await download({ from: str(args, 'from'), to: str(args, 'to', yesterday()), markets, rawDir: PATHS.raw });
}

async function cmdBars(args: Args): Promise<void> {
  for (const date of dateRange(str(args, 'from'), str(args, 'to', yesterday()))) {
    const futures = rawZipPath(PATHS.raw, 'futures', date);
    if (!existsSync(futures)) {
      console.log(`${date} no futures zip, skipped`);
      continue;
    }
    if (existsSync(join(PATHS.bars, `${date}.bin`)) && !args.force) {
      console.log(`${date} bars present`);
      continue;
    }
    const spotZip = rawZipPath(PATHS.raw, 'spot', date);
    const t0 = Date.now();
    const out = await buildDay(date, { futures, spot: existsSync(spotZip) ? spotZip : null }, PATHS.bars);
    console.log(`${date} -> ${out} (${((Date.now() - t0) / 1000).toFixed(1)} s${existsSync(spotZip) ? ', +spot' : ''})`);
  }
}

const COMMANDS: Record<string, (args: Args) => Promise<void>> = {
  download: cmdDownload,
  bars: cmdBars,
};

const [cmd, ...rest] = process.argv.slice(2);
const run = cmd ? COMMANDS[cmd] : undefined;
if (!run) {
  console.error(`usage: tsx src/main.ts <${Object.keys(COMMANDS).join('|')}> [--options]`);
  process.exit(2);
}
run(parseArgs(rest)).catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
