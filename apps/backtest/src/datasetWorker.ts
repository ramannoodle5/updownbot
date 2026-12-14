import { parentPort, workerData } from 'node:worker_threads';
import { type DayJob, buildDayRows, writeDayCache } from './datasetFiles';

const job = workerData as DayJob;
const ds = buildDayRows(job.kind, job.date, job.step, job.barsDir);
writeDayCache(job.out, ds, ds.hadPrev);
parentPort?.postMessage('done');
