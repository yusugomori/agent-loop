import type { RunObserver } from "../observe/types.js";
import {
  type AppRunDetail,
  type AppRunListItem,
  toAppRunDetail,
  toAppRunListItem
} from "./runViewModels.js";

export type RunAppServiceOptions = {
  eventLimit?: number;
};

export class RunAppService {
  constructor(
    private readonly observer: RunObserver,
    private readonly options: RunAppServiceOptions = {}
  ) {}

  async listRuns(input: { repo: string; configPath?: string }): Promise<AppRunListItem[]> {
    const runs = await this.observer.listRuns(input);
    const snapshots = await Promise.all(
      runs.map(async (run) => this.observer.readRun({ runDir: run.runDir }))
    );
    return snapshots.map((snapshot) => toAppRunListItem(snapshot));
  }

  async readRunDetail(input: { runDir: string }): Promise<AppRunDetail> {
    const [snapshot, events] = await Promise.all([
      this.observer.readRun({ runDir: input.runDir }),
      this.observer.readEvents({
        runDir: input.runDir,
        limit: this.options.eventLimit ?? 200
      })
    ]);
    return toAppRunDetail(snapshot, events);
  }
}
