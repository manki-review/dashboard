import { toDataset } from './data-file';
import type { WeekFile } from './data-file';
import type { Dataset } from './metrics/data';
import { readStatus, readWeek, refreshWeeks } from './serve';

/** Reads everything the metrics use through the same week files the page loads. For the command line and tests. */
export async function loadDataset(db: D1Database): Promise<Dataset> {
  await refreshWeeks(db).run();
  const status = await readStatus(db, new Date().toISOString());
  const weeks = await Promise.all(status.repos.flatMap(r => Object.keys(r.weeks).map(week => readWeek(db, r.name, week))));
  return toDataset(weeks.map(text => JSON.parse(text) as WeekFile));
}
