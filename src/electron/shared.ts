import type {
  AppRunDetail,
  AppRunListItem,
  CommitRunOptions,
  CommitRunResult,
  RenderRunDiffOptions
} from "../app/index.js";
import type { AgentLoopEvent } from "../observability/events.js";
import type { RunChange, RunEventCursor, RunRootChange } from "../observe/index.js";
import type { CleanRunReport } from "../runs/cleanRun.js";
import type {
  ResumeAgentLoopInput,
  RunAgentLoopInput,
  RunAgentLoopResult
} from "../workflow/runWorkflow.js";

export const IPC_CHANNELS = {
  getAppContext: "agent-loop:app:context",
  listRuns: "agent-loop:runs:list",
  readRunDetail: "agent-loop:runs:read-detail",
  readRunDiff: "agent-loop:runs:read-diff",
  observeRunRoot: "agent-loop:observe:run-root",
  observeRun: "agent-loop:observe:run",
  stopObservation: "agent-loop:observe:stop",
  observationEvent: "agent-loop:observe:event",
  selectDirectory: "agent-loop:dialog:select-directory",
  selectFile: "agent-loop:dialog:select-file",
  getPetImportOptions: "agent-loop:pets:import-options",
  listCustomPets: "agent-loop:pets:custom-list",
  importPets: "agent-loop:pets:import",
  deleteImportedPet: "agent-loop:pets:delete-imported",
  startRun: "agent-loop:workflow:start-run",
  resumeRun: "agent-loop:workflow:resume-run",
  cleanRun: "agent-loop:workflow:clean-run",
  commitRun: "agent-loop:workflow:commit-run"
} as const;

export type AgentLoopAppContext = {
  defaultRepo: string;
  petImportOptions?: PetImportOptions;
  customPets?: ImportedPet[];
};

export type ListRunsInput = {
  repo: string;
  configPath?: string;
};

export type ReadRunDetailInput = {
  runDir: string;
};

export type ReadRunDiffInput = {
  runDir: string;
  options: RenderRunDiffOptions;
};

export type ReadRunDiffResult = {
  text: string;
};

export type ObserveRunRootInput = {
  repo: string;
  configPath?: string;
};

export type ObserveRunInput = {
  runDir: string;
  after?: RunEventCursor;
};

export type AgentLoopSubscription = {
  subscriptionId: string;
};

export type AgentLoopLiveRunChange = {
  type: "live.event";
  event: AgentLoopEvent;
};

export type AgentLoopObservationPayload = {
  subscriptionId: string;
  change: RunRootChange | RunChange | AgentLoopLiveRunChange;
};

export type SelectPathResult = {
  path: string | null;
};

export type ImportedPet = {
  id: string;
  name: string;
  description: string;
  sourcePath: string;
  spritesheetUrl: string;
};

export type PetImportSource = "file" | "codex-app";

export type ImportPetsInput = {
  source?: PetImportSource;
};

export type PetImportOptions = {
  codexApp: {
    available: boolean;
    archivePath: string | null;
  };
};

export type ImportPetsResult = {
  sourcePath: string | null;
  pets: ImportedPet[];
};

export type DeleteImportedPetInput = {
  petId: string;
};

export type DeleteImportedPetResult = {
  petId: string;
  deleted: true;
};

export type CleanRunInput = {
  runDir: string;
  dryRun: boolean;
  force?: boolean;
};

export type CommitRunInput = {
  runDir: string;
} & CommitRunOptions;

export type AgentLoopApi = {
  getAppContext(): Promise<AgentLoopAppContext>;
  listRuns(input: ListRunsInput): Promise<AppRunListItem[]>;
  readRunDetail(input: ReadRunDetailInput): Promise<AppRunDetail>;
  readRunDiff(input: ReadRunDiffInput): Promise<ReadRunDiffResult>;
  observeRunRoot(input: ObserveRunRootInput): Promise<AgentLoopSubscription>;
  observeRun(input: ObserveRunInput): Promise<AgentLoopSubscription>;
  stopObservation(subscriptionId: string): Promise<void>;
  onObservation(listener: (payload: AgentLoopObservationPayload) => void): () => void;
  selectDirectory(): Promise<SelectPathResult>;
  selectFile(): Promise<SelectPathResult>;
  getPetImportOptions(): Promise<PetImportOptions>;
  listCustomPets(): Promise<ImportedPet[]>;
  importPets(input?: ImportPetsInput): Promise<ImportPetsResult>;
  deleteImportedPet(input: DeleteImportedPetInput): Promise<DeleteImportedPetResult>;
  startRun(input: RunAgentLoopInput): Promise<RunAgentLoopResult>;
  resumeRun(input: ResumeAgentLoopInput): Promise<RunAgentLoopResult>;
  cleanRun(input: CleanRunInput): Promise<CleanRunReport>;
  commitRun(input: CommitRunInput): Promise<CommitRunResult>;
};
