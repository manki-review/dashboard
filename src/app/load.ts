import { toDataset } from '../data-file';
import type { FileRound, Status, WeekFile } from '../data-file';
import type { Dataset } from '../metrics/data';

export interface Loaded {
  status: Status;
  data: Dataset;
  /** Repositories whose data could not be read or loaded, which the page must never show as zero. */
  unreadable: Set<string>;
}

async function json<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} answered HTTP ${res.status}`);
  return await res.json() as T;
}

/** Loads the status and every week file it names. The browser keeps the week files, since their URLs change with their data. */
export async function load(): Promise<Loaded> {
  const status = await json<Status>('/data/status.json');
  const unreadable = new Set(status.repos.filter(r => r.lastOk === null).map(r => r.name));
  const files = await Promise.all(status.repos.flatMap(repo => Object.entries(repo.weeks).map(async ([week, stamp]) => {
    try {
      return await json<WeekFile>(`/data/week/${repo.name}/${week}.json?v=${encodeURIComponent(stamp)}`);
    } catch {
      unreadable.add(repo.name);
      return null;
    }
  })));
  const data = toDataset(files.filter((f): f is WeekFile => f !== null));
  // A repository with a missing week would show too few rounds, so none of its data is shown.
  return { status, unreadable, data: { rounds: data.rounds.filter(r => !unreadable.has(r.repo)), prs: data.prs.filter(p => !unreadable.has(p.repo)) } };
}

export interface PrFile {
  rounds: (Omit<FileRound, 'findings'> & { findings: (FileRound['findings'][number] & { title: string | null; file: string | null; line: number | null })[] })[];
  prs: WeekFile['prs'];
}

export const loadPr = (repo: string, number: number): Promise<PrFile> => json<PrFile>(`/data/pr/${repo}/${number}.json`);
