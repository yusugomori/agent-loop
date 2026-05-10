import "../styles.css";
import type {
  AppArtifactLink,
  AppLaneRow,
  AppPhaseRow,
  AppRunDetail,
  AppRunListItem,
  AppRunMetric,
  AppSubagentRow,
  CommitRunResult,
  RenderRunDiffOptions
} from "../../../app/index.js";
import type { AgentLoopMode } from "../../../config.js";
import type { CleanRunReport } from "../../../runs/cleanRun.js";
import type { RunAgentLoopInput } from "../../../workflow/runWorkflow.js";
import type {
  AgentLoopObservationPayload,
  ImportedPet,
  PetImportOptions,
  PetImportSource
} from "../../shared.js";
import { bundledPets, type PetDefinition } from "./petManifest.js";

const appRootElement = document.querySelector<HTMLElement>("#app");

if (!appRootElement) {
  throw new Error("Renderer root not found");
}

const appRoot = appRootElement;

type Route = "runs" | "detail" | "new" | "diff";
type BusyAction =
  | "start-run"
  | "resume"
  | "diff"
  | "clean"
  | "commit"
  | "import-pets"
  | "delete-pet";
type DiffMode = "auto" | "final" | "current" | "summary" | "stat" | "nameOnly";
type PersistedRoute = "runs" | "detail";

type NewRunForm = {
  repo: string;
  task: string;
  requirements: string;
  testsText: string;
  dryRun: boolean;
  useWorktree: boolean;
  baseBranch: string;
  network: boolean;
  mode: AgentLoopMode;
  autoCommit: boolean;
  maxIterations: string;
  maxPlanRevisions: string;
};

type RendererState = {
  repo: string;
  runs: AppRunListItem[];
  selectedRunDir: string | null;
  selectedDetail: AppRunDetail | null;
  route: Route;
  rootSubscriptionId: string | null;
  runSubscriptionId: string | null;
  petMode: boolean;
  selectedPetId: string;
  customPets: PetDefinition[];
  importedPets: PetDefinition[];
  petImportOptions: PetImportOptions;
  petSheetOpen: boolean;
  diffText: string | null;
  diffMode: DiffMode;
  newRun: NewRunForm;
  actionBusy: BusyAction | null;
  actionMessage: string | null;
  actionError: string | null;
  cleanReport: CleanRunReport | null;
  commitResult: CommitRunResult | null;
  pendingStartedRun: boolean;
  loading: boolean;
  lastEvent: string;
  error: string | null;
};

type PersistedViewState = {
  repo?: string | null;
  selectedRunDir?: string | null;
  route?: PersistedRoute;
};

type PetPreferences = {
  selectedPetId?: string;
  petMode?: boolean;
  importedPets?: PetDefinition[];
};

const viewStateStorageKey = "agent-loop:electron:view-state";
const petPreferencesStorageKey = "agent-loop:electron:pet-preferences";
const importedPetAssetBaseUrl = "agent-loop-pet://imported-pets/";
const customPetAssetBaseUrl = "agent-loop-pet://custom-pets/";
const defaultPetImportOptions: PetImportOptions = {
  codexApp: {
    available: false,
    archivePath: null
  }
};
const noPetFallback: PetDefinition = {
  id: "no-pet",
  name: "No pets",
  cssClass: "pet-none",
  description: "Import pets or add custom pets.",
  source: "bundled"
};

const state: RendererState = {
  repo: "",
  runs: [],
  selectedRunDir: null,
  selectedDetail: null,
  route: "runs",
  rootSubscriptionId: null,
  runSubscriptionId: null,
  petMode: false,
  selectedPetId: "",
  customPets: [],
  importedPets: [],
  petImportOptions: defaultPetImportOptions,
  petSheetOpen: false,
  diffText: null,
  diffMode: "auto",
  newRun: defaultNewRunForm(""),
  actionBusy: null,
  actionMessage: null,
  actionError: null,
  cleanReport: null,
  commitResult: null,
  pendingStartedRun: false,
  loading: true,
  lastEvent: "Resolving repository",
  error: null
};

let diffRequestSerial = 0;
let refreshDetailPromise: Promise<void> | null = null;
let refreshDetailAgain = false;

render();

const unsubscribeObservation = window.agentLoop.onObservation((payload) => {
  handleObservation(payload);
});

window.addEventListener("beforeunload", () => {
  unsubscribeObservation();
  if (state.rootSubscriptionId) {
    void window.agentLoop.stopObservation(state.rootSubscriptionId);
  }
  if (state.runSubscriptionId) {
    void window.agentLoop.stopObservation(state.runSubscriptionId);
  }
});

appRoot.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) {
    return;
  }

  if (target.matches("[data-backdrop-action]")) {
    const backdropAction = target.dataset.backdropAction;
    if (backdropAction) {
      void handleAction(backdropAction);
      return;
    }
  }

  const action = target.closest<HTMLElement>("[data-action]")?.dataset.action;
  if (action) {
    void handleAction(action);
    return;
  }

  const selectedRun = target.closest<HTMLElement>("[data-run-dir]")?.dataset.runDir;
  if (selectedRun) {
    void selectRun(selectedRun);
  }
});

appRoot.addEventListener("input", (event) => {
  const target = event.target;
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  ) {
    updateNewRunField(target);
  }
});

appRoot.addEventListener("keydown", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) {
    return;
  }

  const selectedRun = target.closest<HTMLElement>("[data-run-dir]")?.dataset.runDir;
  if (selectedRun && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    void selectRun(selectedRun);
  }
});

window.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") {
    return;
  }

  if (state.petSheetOpen) {
    event.preventDefault();
    state.petSheetOpen = false;
    persistPetPreferences();
    render();
    return;
  }

  if (state.route === "diff") {
    event.preventDefault();
    state.route = "detail";
    state.diffText = null;
    cancelDiffRequest();
    persistViewState();
    render();
    return;
  }

  if (state.route === "new" || state.route === "detail") {
    event.preventDefault();
    state.route = "runs";
    state.diffText = null;
    cancelDiffRequest();
    persistViewState();
    render();
  }
});

void initialize();

async function initialize(): Promise<void> {
  try {
    const context = await window.agentLoop.getAppContext();
    state.customPets = (context.customPets ?? []).map((pet) => petToDefinition(pet, "custom"));
    state.petImportOptions = context.petImportOptions ?? defaultPetImportOptions;
    applyPetPreferences(readPetPreferences());
    ensureSelectedPetAvailable();
    await refreshPetImportOptions();
    const persisted = readPersistedViewState();
    const repo = persisted.repo?.trim() || context.defaultRepo;
    state.repo = repo;
    state.newRun.repo = repo;
    await observeRepository(repo);
    if (
      persisted.route === "detail" &&
      persisted.selectedRunDir &&
      state.runs.some((run) => run.runDir === persisted.selectedRunDir)
    ) {
      await selectRun(persisted.selectedRunDir);
    }
    state.lastEvent = `Loaded ${state.runs.length} existing runs`;
  } catch (error) {
    state.error = formatError(error);
  } finally {
    state.loading = false;
    render();
  }
}

async function observeRepository(repo: string): Promise<void> {
  const normalizedRepo = repo.trim();
  if (!normalizedRepo) {
    throw new Error("Repository path is required.");
  }

  if (state.rootSubscriptionId && state.repo === normalizedRepo) {
    await refreshRuns();
    return;
  }

  await stopRootObservation();
  await stopRunObservation();
  state.repo = normalizedRepo;
  state.newRun.repo = normalizedRepo;
  state.selectedRunDir = null;
  state.selectedDetail = null;
  state.diffText = null;
  cancelDiffRequest();
  clearDetailActionState();
  const subscription = await window.agentLoop.observeRunRoot({ repo: normalizedRepo });
  state.rootSubscriptionId = subscription.subscriptionId;
  await refreshRuns();
  persistViewState();
}

async function handleAction(action: string): Promise<void> {
  if (action === "back") {
    state.route = "runs";
    state.diffText = null;
    cancelDiffRequest();
    clearDetailActionState();
    persistViewState();
    render();
    return;
  }

  if (action === "close-diff") {
    state.route = "detail";
    state.diffText = null;
    cancelDiffRequest();
    persistViewState();
    render();
    return;
  }

  if (action === "new") {
    state.route = "new";
    state.selectedDetail = null;
    state.selectedRunDir = null;
    state.diffText = null;
    cancelDiffRequest();
    clearDetailActionState();
    persistViewState({ selectedRunDir: null, route: "runs" });
    render();
    return;
  }

  if (action === "close-new") {
    state.route = "runs";
    persistViewState();
    render();
    return;
  }

  if (action === "choose-repo") {
    const result = await window.agentLoop.selectDirectory();
    if (result.path) {
      state.newRun.repo = result.path;
      render();
    }
    return;
  }

  if (action === "choose-runs-repo") {
    const result = await window.agentLoop.selectDirectory();
    if (result.path) {
      state.loading = true;
      state.error = null;
      render();
      try {
        await observeRepository(result.path);
        state.lastEvent = `Loaded ${state.runs.length} existing runs`;
      } catch (error) {
        state.error = formatError(error);
      } finally {
        state.loading = false;
        render();
      }
    }
    return;
  }

  if (action === "choose-requirements") {
    const result = await window.agentLoop.selectFile();
    if (result.path) {
      state.newRun.requirements = result.path;
      render();
    }
    return;
  }

  if (action === "start-run") {
    await startRunFromForm();
    return;
  }

  if (action === "resume") {
    await resumeSelectedRun(false);
    return;
  }

  if (action === "resume-force") {
    await resumeSelectedRun(true);
    return;
  }

  if (action === "toggle-pets") {
    state.petMode = !state.petMode;
    persistPetPreferences();
    render();
    return;
  }

  if (action === "open-pets") {
    state.petSheetOpen = true;
    persistPetPreferences();
    render();
    await refreshCustomPets();
    await refreshPetImportOptions();
    render();
    return;
  }

  if (action === "close-pets") {
    state.petSheetOpen = false;
    persistPetPreferences();
    render();
    return;
  }

  if (action.startsWith("select-pet:")) {
    state.selectedPetId = action.slice("select-pet:".length);
    state.petMode = true;
    persistPetPreferences();
    render();
    return;
  }

  if (action.startsWith("delete-imported-pet:")) {
    await deleteImportedPetById(action.slice("delete-imported-pet:".length));
    return;
  }

  if (action === "import-pets") {
    await importPetsFromArchive("file");
    return;
  }

  if (action === "import-codex-pets") {
    await importPetsFromArchive("codex-app");
    return;
  }

  if (action === "diff" && state.selectedDetail) {
    state.diffMode = "auto";
    await showDiff(state.selectedDetail.item.runDir);
    return;
  }

  if (action.startsWith("diff:") && state.selectedDetail) {
    const mode = action.slice("diff:".length) as DiffMode;
    state.diffMode = mode;
    await showDiff(state.selectedDetail.item.runDir, diffOptionsForMode(mode));
    return;
  }

  if (action === "clean-preview") {
    await cleanSelectedRun(true);
    return;
  }

  if (action === "clean-confirm") {
    await cleanSelectedRun(false);
    return;
  }

  if (action === "commit") {
    await commitSelectedRun();
  }
}

async function refreshRuns(): Promise<void> {
  const runs = await window.agentLoop.listRuns({ repo: state.repo });
  state.runs = runs;

  if (state.selectedRunDir && !runs.some((run) => run.runDir === state.selectedRunDir)) {
    await stopRunObservation();
    state.selectedRunDir = null;
    state.selectedDetail = null;
    state.route = "runs";
    persistViewState();
  }
}

async function startRunFromForm(): Promise<void> {
  let input: RunAgentLoopInput;
  try {
    input = buildNewRunInput();
  } catch (error) {
    state.actionError = formatError(error);
    state.actionMessage = null;
    render();
    return;
  }

  state.actionBusy = "start-run";
  state.actionMessage = "Starting run...";
  state.actionError = null;
  state.cleanReport = null;
  state.commitResult = null;
  state.pendingStartedRun = true;
  render();

  try {
    await observeRepository(input.repo);
    state.route = "runs";
    render();
  } catch (error) {
    state.pendingStartedRun = false;
    state.actionBusy = null;
    state.actionError = formatError(error);
    render();
    return;
  }

  void window.agentLoop
    .startRun(input)
    .then(async (result) => {
      state.actionMessage = `Run finished: ${humanizeStatus(result.status)}`;
      state.pendingStartedRun = false;
      await refreshRuns();
      await selectRun(result.runDir);
    })
    .catch((error) => {
      state.pendingStartedRun = false;
      state.actionError = formatError(error);
    })
    .finally(() => {
      state.actionBusy = null;
      render();
    });
}

async function resumeSelectedRun(force: boolean): Promise<void> {
  const detail = state.selectedDetail;
  if (!detail) {
    return;
  }

  if (force && !window.confirm("Force resume this run even if it is terminal or stopped?")) {
    return;
  }

  state.actionBusy = "resume";
  state.actionMessage = force ? "Force resuming run..." : "Resuming run...";
  state.actionError = null;
  state.cleanReport = null;
  state.commitResult = null;
  render();

  void window.agentLoop
    .resumeRun({
      run: detail.item.runDir,
      repo: state.repo,
      tests: [],
      network: false,
      autoCommit: false,
      dryRun: false,
      force,
      logLevel: "silent"
    })
    .then(async (result) => {
      state.actionMessage = `Resume finished: ${humanizeStatus(result.status)}`;
      await selectRun(result.runDir);
    })
    .catch((error) => {
      state.actionError = formatError(error);
    })
    .finally(() => {
      state.actionBusy = null;
      render();
    });
}

async function cleanSelectedRun(dryRun: boolean): Promise<void> {
  const detail = state.selectedDetail;
  if (!detail) {
    return;
  }

  if (!dryRun && !window.confirm("Remove this run's artifacts and managed worktrees?")) {
    return;
  }

  state.actionBusy = "clean";
  state.actionMessage = dryRun ? "Preparing clean preview..." : "Cleaning run...";
  state.actionError = null;
  state.error = null;
  state.cleanReport = null;
  state.commitResult = null;
  render();

  if (!dryRun) {
    await stopRunObservation();
  }

  try {
    const report = await window.agentLoop.cleanRun({
      runDir: detail.item.runDir,
      dryRun
    });
    state.cleanReport = dryRun ? report : null;
    state.actionMessage = dryRun
      ? null
      : `Cleaned ${report.removed.length} path${report.removed.length === 1 ? "" : "s"}.`;
    if (!dryRun) {
      state.selectedRunDir = null;
      state.selectedDetail = null;
      state.route = "runs";
      persistViewState({ selectedRunDir: null, route: "runs" });
      await refreshRuns();
    }
  } catch (error) {
    state.actionError = formatError(error);
    if (!dryRun && state.selectedRunDir === detail.item.runDir) {
      await restoreSelectedRunObservation(detail.item.runDir);
    }
  } finally {
    state.actionBusy = null;
    render();
  }
}

async function commitSelectedRun(): Promise<void> {
  const detail = state.selectedDetail;
  if (!detail) {
    return;
  }

  if (!window.confirm("Create a local git commit for this run's changes?")) {
    return;
  }

  state.actionBusy = "commit";
  state.actionMessage = "Creating commit...";
  state.actionError = null;
  state.cleanReport = null;
  state.commitResult = null;
  render();

  try {
    const result = await window.agentLoop.commitRun({
      runDir: detail.item.runDir
    });
    state.commitResult = result;
    state.actionMessage = `Committed ${result.sha.slice(0, 12)}.`;
    await refreshSelectedDetail();
  } catch (error) {
    state.actionError = formatError(error);
  } finally {
    state.actionBusy = null;
    render();
  }
}

async function refreshPetImportOptions(): Promise<void> {
  try {
    state.petImportOptions = await window.agentLoop.getPetImportOptions();
  } catch {
    state.petImportOptions ??= defaultPetImportOptions;
  }
}

async function refreshCustomPets(): Promise<void> {
  try {
    state.customPets = (await window.agentLoop.listCustomPets()).map((pet) =>
      petToDefinition(pet, "custom")
    );
  } catch {
    state.customPets = [];
  } finally {
    ensureSelectedPetAvailable();
  }
}

async function importPetsFromArchive(source: PetImportSource): Promise<void> {
  state.actionBusy = "import-pets";
  state.actionMessage =
    source === "codex-app" ? "Importing Codex.app pets..." : "Importing pets...";
  state.actionError = null;
  render();

  try {
    const result = await window.agentLoop.importPets({ source });
    if (!result.sourcePath) {
      state.actionMessage = "Pet import canceled.";
      return;
    }
    if (result.pets.length === 0) {
      state.actionMessage =
        "No compatible pets found. Choose a pet package folder, pets folder, or Codex app.asar archive.";
      return;
    }

    const importedPets = result.pets.map((pet) => petToDefinition(pet, "imported"));
    state.importedPets = mergePets(state.importedPets, importedPets);
    state.selectedPetId = importedPets[0]?.id ?? state.selectedPetId;
    state.petMode = true;
    state.actionMessage = `Imported ${result.pets.length} pet${result.pets.length === 1 ? "" : "s"}.`;
    persistPetPreferences();
  } catch (error) {
    state.actionError = formatError(error);
    state.actionMessage = null;
  } finally {
    state.actionBusy = null;
    render();
  }
}

async function deleteImportedPetById(petId: string): Promise<void> {
  const pet = state.importedPets.find((candidate) => candidate.id === petId);
  if (!pet) {
    return;
  }

  if (!window.confirm(`Remove imported pet "${pet.name}"?`)) {
    return;
  }

  state.actionBusy = "delete-pet";
  state.actionMessage = `Removing ${pet.name}...`;
  state.actionError = null;
  render();

  try {
    await window.agentLoop.deleteImportedPet({ petId });
    state.importedPets = state.importedPets.filter((candidate) => candidate.id !== petId);
    ensureSelectedPetAvailable();
    state.actionMessage = `Removed ${pet.name}.`;
    persistPetPreferences();
  } catch (error) {
    state.actionError = formatError(error);
    state.actionMessage = null;
  } finally {
    state.actionBusy = null;
    render();
  }
}

async function selectRun(runDir: string): Promise<void> {
  const switchingRun = state.selectedRunDir !== runDir;
  state.loading = true;
  state.error = null;
  state.selectedRunDir = runDir;
  state.selectedDetail = null;
  state.route = "detail";
  state.diffText = null;
  cancelDiffRequest();
  if (switchingRun) {
    clearDetailActionState();
  }
  persistViewState();
  render();

  await stopRunObservation();
  await refreshSelectedDetail();
  const subscription = await window.agentLoop.observeRun({ runDir });
  state.runSubscriptionId = subscription.subscriptionId;
  state.loading = false;
  render();
}

function clearDetailActionState(): void {
  state.cleanReport = null;
  state.commitResult = null;
  if (state.actionBusy === null) {
    state.actionMessage = null;
    state.actionError = null;
  }
}

function cancelDiffRequest(): void {
  diffRequestSerial += 1;
  if (state.actionBusy === "diff") {
    state.actionBusy = null;
  }
}

function readPersistedViewState(): PersistedViewState {
  try {
    const raw = window.localStorage.getItem(viewStateStorageKey);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as PersistedViewState;
    return {
      repo: typeof parsed.repo === "string" ? parsed.repo : null,
      selectedRunDir: typeof parsed.selectedRunDir === "string" ? parsed.selectedRunDir : null,
      route: parsed.route === "detail" ? "detail" : "runs"
    };
  } catch {
    return {};
  }
}

function persistViewState(overrides: Partial<PersistedViewState> = {}): void {
  const next: PersistedViewState = {
    repo: overrides.repo !== undefined ? overrides.repo : state.repo,
    selectedRunDir:
      overrides.selectedRunDir !== undefined ? overrides.selectedRunDir : state.selectedRunDir,
    route:
      overrides.route ?? (state.route === "detail" || state.route === "diff" ? "detail" : "runs")
  };
  try {
    window.localStorage.setItem(viewStateStorageKey, JSON.stringify(next));
  } catch {
    // The UI can still operate if storage is unavailable.
  }
}

function readPetPreferences(): PetPreferences {
  try {
    const raw = window.localStorage.getItem(petPreferencesStorageKey);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as PetPreferences;
    return {
      selectedPetId: typeof parsed.selectedPetId === "string" ? parsed.selectedPetId : undefined,
      petMode: typeof parsed.petMode === "boolean" ? parsed.petMode : undefined,
      importedPets: Array.isArray(parsed.importedPets)
        ? parsed.importedPets.filter(isPersistedPet).map(normalizePersistedPet)
        : undefined
    };
  } catch {
    return {};
  }
}

function applyPetPreferences(preferences: PetPreferences): void {
  state.importedPets = mergePets([], preferences.importedPets ?? []);
  state.petMode = preferences.petMode ?? state.petMode;
  if (preferences.selectedPetId && allPets().some((pet) => pet.id === preferences.selectedPetId)) {
    state.selectedPetId = preferences.selectedPetId;
  }
}

function ensureSelectedPetAvailable(): void {
  const pets = allPets();
  if (!pets.some((pet) => pet.id === state.selectedPetId)) {
    state.selectedPetId = pets[0]?.id ?? "";
  }
  if (pets.length === 0) {
    state.petMode = false;
  }
}

function persistPetPreferences(): void {
  const preferences: PetPreferences = {
    selectedPetId: state.selectedPetId,
    petMode: state.petMode,
    importedPets: mergePets([], state.importedPets)
  };
  try {
    window.localStorage.setItem(petPreferencesStorageKey, JSON.stringify(preferences));
  } catch {
    // Pet preferences are nice to have; rendering does not depend on storage.
  }
}

async function refreshSelectedDetail(): Promise<void> {
  if (!state.selectedRunDir) {
    return;
  }
  state.selectedDetail = await window.agentLoop.readRunDetail({
    runDir: state.selectedRunDir
  });
}

async function restoreSelectedRunObservation(runDir: string): Promise<void> {
  if (!state.selectedRunDir || state.selectedRunDir !== runDir || state.runSubscriptionId) {
    return;
  }

  try {
    await refreshSelectedDetail();
    const subscription = await window.agentLoop.observeRun({ runDir });
    state.runSubscriptionId = subscription.subscriptionId;
  } catch {
    state.selectedRunDir = null;
    state.selectedDetail = null;
    state.route = "runs";
    persistViewState({ selectedRunDir: null, route: "runs" });
    await refreshRuns();
  }
}

function queueSelectedDetailRefresh(): void {
  if (!state.selectedRunDir) {
    return;
  }

  if (refreshDetailPromise) {
    refreshDetailAgain = true;
    return;
  }

  refreshDetailPromise = refreshSelectedDetail()
    .catch((error) => {
      state.error = formatError(error);
    })
    .finally(() => {
      refreshDetailPromise = null;
      render();
      if (refreshDetailAgain) {
        refreshDetailAgain = false;
        queueSelectedDetailRefresh();
      }
    });
}

async function stopRunObservation(): Promise<void> {
  if (!state.runSubscriptionId) {
    return;
  }
  const subscriptionId = state.runSubscriptionId;
  state.runSubscriptionId = null;
  await window.agentLoop.stopObservation(subscriptionId);
}

async function stopRootObservation(): Promise<void> {
  if (!state.rootSubscriptionId) {
    return;
  }
  const subscriptionId = state.rootSubscriptionId;
  state.rootSubscriptionId = null;
  await window.agentLoop.stopObservation(subscriptionId);
}

async function showDiff(runDir: string, options: RenderRunDiffOptions = {}): Promise<void> {
  const requestSerial = ++diffRequestSerial;
  state.route = "diff";
  state.diffText = "Loading diff...";
  state.actionBusy = "diff";
  state.actionError = null;
  render();
  try {
    const result = await window.agentLoop.readRunDiff({
      runDir,
      options
    });
    if (canApplyDiffResult(requestSerial, runDir)) {
      state.diffText = result.text;
    }
  } catch (error) {
    if (canApplyDiffResult(requestSerial, runDir)) {
      const message = formatError(error);
      state.diffText = message;
      state.actionError = message;
    }
  } finally {
    if (requestSerial === diffRequestSerial && state.actionBusy === "diff") {
      state.actionBusy = null;
    }
  }
  if (requestSerial === diffRequestSerial) {
    render();
  }
}

function canApplyDiffResult(requestSerial: number, runDir: string): boolean {
  return (
    requestSerial === diffRequestSerial && state.route === "diff" && state.selectedRunDir === runDir
  );
}

function handleObservation(payload: AgentLoopObservationPayload): void {
  const isRootObservation = payload.subscriptionId === state.rootSubscriptionId;
  const isSelectedRunObservation = payload.subscriptionId === state.runSubscriptionId;
  if (!isRootObservation && !isSelectedRunObservation) {
    return;
  }

  state.lastEvent = describeObservation(payload);
  if (
    payload.change.type === "run.added" ||
    payload.change.type === "run.changed" ||
    payload.change.type === "run.removed" ||
    payload.change.type === "run.root.rescanned"
  ) {
    const addedRun = payload.change.type === "run.added" ? payload.change.run : null;
    void refreshRuns()
      .then(async () => {
        if (addedRun && state.pendingStartedRun) {
          state.pendingStartedRun = false;
          await selectRun(addedRun.runDir);
        }
      })
      .catch((error) => {
        state.error = formatError(error);
      })
      .finally(render);
    return;
  }

  if (
    payload.change.type === "snapshot" ||
    payload.change.type === "event" ||
    payload.change.type === "live.event"
  ) {
    queueSelectedDetailRefresh();
    return;
  }

  if (payload.change.type === "error") {
    state.error = payload.change.error;
  }

  render();
}

function render(): void {
  const selectedPet = getSelectedPet();
  appRoot.className = [
    "app-shell",
    state.route !== "runs" ? "detail" : "",
    state.petMode ? "pet-mode" : "",
    state.petSheetOpen ? "pet-sheet-open" : "",
    selectedPet.cssClass
  ]
    .filter(Boolean)
    .join(" ");
  applyPetSheetStyle(appRoot, selectedPet);
  appRoot.innerHTML = [
    '<header class="topbar">',
    '<div class="topbar-title">',
    "<h1>Runs</h1>",
    "</div>",
    '<div class="topbar-actions">',
    `<button class="pet-toggle" type="button" data-action="toggle-pets" aria-pressed="${state.petMode}">Pet</button>`,
    [
      '<button class="pet-manage" type="button" data-action="open-pets" aria-label="Manage pets">',
      `<span class="pet-button-preview ${selectedPet.cssClass} state-idle" aria-hidden="true"></span>`,
      `<span>${escapeHtml(selectedPet.name)}</span>`,
      "</button>"
    ].join(""),
    '<button class="icon-button add-button" type="button" data-action="new" aria-label="New run">+</button>',
    "</div>",
    "</header>",
    '<main class="viewport">',
    '<div class="stack">',
    renderRunsScreen(),
    renderSecondaryScreen(),
    "</div>",
    "</main>",
    renderPetSheet(selectedPet)
  ].join("");
}

function renderRunsScreen(): string {
  return [
    '<section class="screen runs-screen" aria-label="Runs">',
    '<div class="screen-scroll">',
    '<div class="repo-line">',
    `<span>${escapeHtml(shortPath(state.repo) || "Resolving repo...")}</span>`,
    '<div class="repo-actions">',
    `<span>${state.runs.length} found</span>`,
    '<button type="button" data-action="choose-runs-repo">Choose</button>',
    "</div>",
    "</div>",
    renderActionStatus({ includeReports: false }),
    state.error ? `<p class="error-banner">${escapeHtml(state.error)}</p>` : "",
    state.loading ? '<p class="empty-state">Loading runs...</p>' : renderRunList(),
    "</div>",
    "</section>"
  ].join("");
}

function renderRunList(): string {
  if (state.runs.length === 0) {
    return '<p class="empty-state">No runs found under the current repo.</p>';
  }

  return ['<div class="run-list">', ...state.runs.map((run) => renderRunCard(run)), "</div>"].join(
    ""
  );
}

function renderRunCard(run: AppRunListItem): string {
  const status = statusTone(run.status);
  const petState = petStateForStatus(run.status);
  const selected = run.runDir === state.selectedRunDir ? "selected" : "";
  return [
    `<article class="run-card ${status} ${selected}" data-run-dir="${escapeAttribute(run.runDir)}" tabindex="0" role="button" aria-label="${escapeAttribute(`Open ${run.title}`)}">`,
    `<span class="run-dot ${status}" aria-hidden="true"></span>`,
    `<span class="pet-sprite ${petState}" aria-hidden="true"></span>`,
    '<div class="run-main">',
    `<div class="run-name">${escapeHtml(run.title)}</div>`,
    `<div class="run-task">${escapeHtml(run.task)}</div>`,
    '<div class="run-foot">',
    `<span class="pill ${status}">${escapeHtml(run.currentPhase ?? run.statusLabel)}</span>`,
    `<span class="time">${escapeHtml(relativeTime(run.updatedAt))}</span>`,
    "</div>",
    renderRunExtra(run),
    "</div>",
    '<span class="chevron" aria-hidden="true">›</span>',
    "</article>"
  ].join("");
}

function renderRunExtra(run: AppRunListItem): string {
  if (run.subagentCount <= 0 && !run.currentActivity) {
    return "";
  }
  const subagentSummary = state.petMode
    ? [
        '<span class="mini-pets" aria-hidden="true">',
        '<span class="mini-pet state-running"></span>',
        '<span class="mini-pet state-review"></span>',
        '<span class="mini-pet state-waiting"></span>',
        "</span>",
        `<span>${run.subagentCount} subagents</span>`
      ].join("")
    : `<span>${run.subagentCount} subagents</span>`;
  return [
    '<div class="run-extra">',
    run.subagentCount > 0
      ? subagentSummary
      : `<span>${escapeHtml(run.currentActivity ?? "")}</span>`,
    "</div>"
  ].join("");
}

function renderSecondaryScreen(): string {
  if (state.route === "new") {
    return renderNewRunScreen();
  }
  if (state.route === "diff") {
    return renderDiffScreen();
  }
  return renderDetailScreen();
}

function renderDetailScreen(): string {
  const detail = state.selectedDetail;
  return [
    '<section class="screen detail-screen" aria-label="Run status">',
    renderDetailNav(detail),
    '<div class="screen-scroll">',
    detail ? renderRunDetail(detail) : '<p class="empty-state">Select a run to inspect status.</p>',
    "</div>",
    "</section>"
  ].join("");
}

function renderDetailNav(detail: AppRunDetail | null): string {
  return [
    '<nav class="nav">',
    '<button class="nav-button" type="button" data-action="back">‹ Runs</button>',
    '<div class="nav-title">',
    "<h2>Status</h2>",
    `<p>${escapeHtml(detail?.item.runId ?? "No run selected")}</p>`,
    "</div>",
    '<span class="nav-spacer"></span>',
    "</nav>"
  ].join("");
}

function renderRunDetail(detail: AppRunDetail): string {
  const activePhase = detail.item.currentPhase ?? detail.item.statusLabel;
  const activity = detail.item.currentActivity ?? detail.item.task;
  return [
    '<section class="card current">',
    '<p class="label">Current phase</p>',
    `<div class="phase">${escapeHtml(activePhase)}</div>`,
    `<p class="activity">${escapeHtml(activity)}</p>`,
    renderStopReason(detail.stopReason),
    '<div class="progress" aria-label="Run progress">',
    `<span style="width:${detailProgress(detail)}%"></span>`,
    "</div>",
    "</section>",
    renderMetrics(detail.metrics),
    renderPhases(detail.phases),
    renderLanes(detail.lanes),
    renderSubagents(detail.subagents),
    renderArtifacts(detail.artifacts, detail.summaryPath, detail.finalPatchPath),
    renderActions(),
    renderActionStatus()
  ].join("");
}

function renderStopReason(stopReason: string | null): string {
  if (!stopReason) {
    return "";
  }
  return [
    '<div class="stop-reason">',
    "<span>Stop reason</span>",
    `<p>${escapeHtml(stopReason)}</p>`,
    "</div>"
  ].join("");
}

function renderMetrics(metrics: AppRunMetric[]): string {
  const visibleMetrics = metrics.slice(0, 6);
  return [
    '<div class="metrics">',
    ...visibleMetrics.map(
      (metric) =>
        `<section class="card metric ${metric.tone}"><div class="metric-value">${escapeHtml(String(metric.value))}</div><div class="metric-label">${escapeHtml(metric.label)}</div></section>`
    ),
    "</div>"
  ].join("");
}

function renderPhases(phases: AppPhaseRow[]): string {
  return [
    '<section class="card phase-list">',
    '<div class="section-head"><div><div class="section-title">Phases</div><div class="label">Workflow progress</div></div></div>',
    ...phases.map(
      (phase) =>
        `<div class="phase-row"><div class="phase-name">${escapeHtml(phase.label)}</div><div class="phase-note">${escapeHtml(phase.activity ?? phase.agent ?? "Waiting")}</div><span class="pill ${statusTone(phase.status)}">${escapeHtml(phase.status)}</span></div>`
    ),
    "</section>"
  ].join("");
}

function renderLanes(lanes: AppLaneRow[]): string {
  if (lanes.length === 0) {
    return "";
  }
  return [
    '<section class="card lane-list">',
    '<div class="section-head"><div><div class="section-title">Lanes</div><div class="label">Workstream state</div></div></div>',
    ...lanes.map(
      (lane) =>
        `<div class="phase-row"><div class="phase-name">${escapeHtml(lane.laneId)}</div><div class="phase-note">${escapeHtml(lane.worktreePath ?? "No worktree")}</div><span class="pill ${statusTone(lane.status)}">${escapeHtml(lane.status)}</span></div>`
    ),
    "</section>"
  ].join("");
}

function renderSubagents(subagents: AppSubagentRow[]): string {
  if (subagents.length === 0) {
    return "";
  }
  return [
    '<section class="card subagents">',
    '<div class="section-head"><div><div class="section-title">Subagents</div><div class="label">Observed roles</div></div>',
    `<span class="pill running">${subagents.length}</span>`,
    "</div>",
    ...subagents.map((subagent) => renderSubagent(subagent)),
    "</section>"
  ].join("");
}

function renderSubagent(subagent: AppSubagentRow): string {
  return [
    '<div class="subagent-row">',
    renderSubagentMarker(subagent),
    "<div>",
    `<div class="subagent-name">${escapeHtml(subagent.label)}</div>`,
    `<div class="subagent-note">${escapeHtml(subagent.latestActivity ?? subagent.phase ?? subagent.role)}</div>`,
    "</div>",
    `<span class="pill ${statusTone(subagent.status)}">${escapeHtml(subagent.status)}</span>`,
    "</div>"
  ].join("");
}

function renderSubagentMarker(subagent: AppSubagentRow): string {
  const status = statusTone(subagent.status);
  if (!state.petMode) {
    return `<span class="subagent-dot ${status}" aria-hidden="true"></span>`;
  }
  return `<span class="subagent-pet ${petStateForStatus(subagent.status)}" aria-hidden="true"></span>`;
}

function renderArtifacts(
  artifacts: AppArtifactLink[],
  summaryPath: string | null,
  finalPatchPath: string | null
): string {
  const visible = artifacts.slice(0, 6);
  if (visible.length === 0 && !summaryPath && !finalPatchPath) {
    return "";
  }
  return [
    '<section class="card artifact-list">',
    '<div class="section-head"><div><div class="section-title">Artifacts</div><div class="label">Latest files</div></div></div>',
    summaryPath ? renderArtifactRow("summary", "summary.md", summaryPath) : "",
    finalPatchPath ? renderArtifactRow("patch", "final.patch", finalPatchPath) : "",
    ...visible.map((artifact) => renderArtifactRow(artifact.kind, artifact.label, artifact.path)),
    "</section>"
  ].join("");
}

function renderArtifactRow(kind: string, label: string, filePath: string): string {
  return `<div class="artifact-row"><span>${escapeHtml(kind)}</span><strong title="${escapeAttribute(filePath)}">${escapeHtml(label)}</strong></div>`;
}

function renderActions(): string {
  const busy = state.actionBusy !== null;
  return [
    '<div class="actions detail-actions">',
    `<button type="button" data-action="resume" ${busy ? "disabled" : ""}>Resume</button>`,
    `<button type="button" data-action="resume-force" ${busy ? "disabled" : ""}>Force resume</button>`,
    `<button type="button" data-action="diff" ${busy ? "disabled" : ""}>Diff</button>`,
    `<button type="button" data-action="clean-preview" ${busy ? "disabled" : ""}>Clean preview</button>`,
    `<button type="button" data-action="clean-confirm" ${busy ? "disabled" : ""}>Clean</button>`,
    `<button class="primary" type="button" data-action="commit" ${busy ? "disabled" : ""}>Commit</button>`,
    "</div>"
  ].join("");
}

function renderNewRunScreen(): string {
  const form = state.newRun;
  const busy = state.actionBusy === "start-run";
  return [
    '<section class="screen detail-screen" aria-label="New run">',
    '<nav class="nav">',
    '<button class="nav-button" type="button" data-action="close-new">‹ Runs</button>',
    '<div class="nav-title"><h2>New run</h2><p>Start from task text or requirements</p></div>',
    '<span class="nav-spacer"></span>',
    "</nav>",
    '<div class="screen-scroll">',
    '<section class="card form-card">',
    renderTextField("Repository", "repo", form.repo, "text", "Repo path", "choose-repo"),
    renderTextarea("Task text", "task", form.task, "Describe the run"),
    renderTextField(
      "Requirements file",
      "requirements",
      form.requirements,
      "text",
      "Markdown file path",
      "choose-requirements"
    ),
    renderTextarea("Test commands", "testsText", form.testsText, "One command per line"),
    '<div class="form-grid two">',
    renderTextField("Max iterations", "maxIterations", form.maxIterations, "number"),
    renderTextField("Plan revisions", "maxPlanRevisions", form.maxPlanRevisions, "number"),
    "</div>",
    renderTextField("Base branch", "baseBranch", form.baseBranch, "text", "Optional branch/ref"),
    '<div class="form-row">',
    '<label class="field-label" for="newRunMode">Mode</label>',
    '<select id="newRunMode" class="field-control" data-field="mode">',
    `<option value="default" ${form.mode === "default" ? "selected" : ""}>default</option>`,
    `<option value="yolo" ${form.mode === "yolo" ? "selected" : ""}>yolo</option>`,
    "</select>",
    "</div>",
    '<div class="check-grid">',
    renderCheckbox("dryRun", "Dry run", form.dryRun),
    renderCheckbox("useWorktree", "Worktree", form.useWorktree),
    renderCheckbox("network", "Network", form.network),
    renderCheckbox("autoCommit", "Auto commit", form.autoCommit),
    "</div>",
    "</section>",
    renderActionStatus({ includeReports: false }),
    '<div class="actions single">',
    `<button class="primary" type="button" data-action="start-run" ${busy ? "disabled" : ""}>${busy ? "Starting..." : "Start run"}</button>`,
    "</div>",
    "</div>",
    "</section>"
  ].join("");
}

function renderDiffScreen(): string {
  const detail = state.selectedDetail;
  return [
    '<section class="screen detail-screen" aria-label="Run diff">',
    '<nav class="nav">',
    '<button class="nav-button" type="button" data-action="close-diff">‹ Status</button>',
    '<div class="nav-title">',
    "<h2>Diff</h2>",
    `<p>${escapeHtml(detail?.item.runId ?? "No run selected")}</p>`,
    "</div>",
    '<span class="nav-spacer"></span>',
    "</nav>",
    '<div class="screen-scroll">',
    renderDiffControls(),
    `<pre class="diff-view">${escapeHtml(state.diffText ?? "No diff loaded.")}</pre>`,
    "</div>",
    "</section>"
  ].join("");
}

function renderActionStatus(options: { includeReports?: boolean } = {}): string {
  const includeReports = options.includeReports ?? true;
  const selectedRunDir = state.selectedDetail?.item.runDir ?? state.selectedRunDir;
  const blocks: string[] = [];
  if (state.actionMessage || state.actionBusy) {
    blocks.push(
      `<p class="status-banner">${escapeHtml(state.actionMessage ?? `${humanizeStatus(state.actionBusy ?? "")}...`)}</p>`
    );
  }
  if (state.actionError) {
    blocks.push(`<p class="error-banner">${escapeHtml(state.actionError)}</p>`);
  }
  if (includeReports && state.cleanReport && state.cleanReport.runDir === selectedRunDir) {
    blocks.push(renderCleanReport(state.cleanReport));
  }
  if (includeReports && state.commitResult) {
    blocks.push(renderCommitResult(state.commitResult));
  }
  return blocks.join("");
}

function renderCleanReport(report: CleanRunReport): string {
  const planned = report.planned.length > 0 ? report.planned : [];
  const removed = report.removed.length > 0 ? report.removed : [];
  return [
    '<section class="card report-card">',
    `<div class="section-title">Clean ${report.dryRun ? "preview" : "result"}</div>`,
    `<p class="label">${escapeHtml(report.runId)}</p>`,
    renderPathList("Planned", planned),
    renderPathList("Removed", removed),
    report.skipped.length > 0
      ? renderPathList(
          "Skipped",
          report.skipped.map((item) => `${item.path || "(none)"} - ${item.reason}`)
        )
      : "",
    "</section>"
  ].join("");
}

function renderCommitResult(result: CommitRunResult): string {
  return [
    '<section class="card report-card">',
    '<div class="section-title">Commit</div>',
    `<p class="activity">${escapeHtml(result.sha)}</p>`,
    `<p class="label">${escapeHtml(result.message)}</p>`,
    "</section>"
  ].join("");
}

function renderPathList(title: string, values: string[]): string {
  if (values.length === 0) {
    return "";
  }
  return [
    `<div class="report-title">${escapeHtml(title)}</div>`,
    '<ul class="path-list">',
    ...values.map((value) => `<li>${escapeHtml(value)}</li>`),
    "</ul>"
  ].join("");
}

function renderDiffControls(): string {
  const modes: Array<{ mode: DiffMode; label: string }> = [
    { mode: "auto", label: "Auto" },
    { mode: "final", label: "Final" },
    { mode: "current", label: "Current" },
    { mode: "summary", label: "Summary" },
    { mode: "stat", label: "Stat" },
    { mode: "nameOnly", label: "Names" }
  ];
  return [
    '<div class="segmented">',
    ...modes.map(
      (item) =>
        `<button type="button" class="${state.diffMode === item.mode ? "active" : ""}" data-action="diff:${item.mode}">${escapeHtml(item.label)}</button>`
    ),
    "</div>"
  ].join("");
}

function renderPetSheet(selectedPet: PetDefinition): string {
  const importing = state.actionBusy === "import-pets";
  const petActionBusy = importing || state.actionBusy === "delete-pet";
  const pets = allPets();
  const codexAppImportButton = state.petImportOptions.codexApp.available
    ? `<button type="button" data-action="import-codex-pets" ${petActionBusy ? "disabled" : ""}>${importing ? "Importing..." : "Codex.app"}</button>`
    : "";
  return [
    '<div class="pet-sheet-layer" role="presentation" data-backdrop-action="close-pets">',
    '<section class="pet-sheet" role="dialog" aria-modal="true" aria-labelledby="petSheetTitle">',
    '<header class="pet-sheet-head">',
    '<div><h2 class="pet-sheet-title" id="petSheetTitle">Pets</h2><p class="pet-sheet-subtitle">Custom and imported pets</p></div>',
    '<div class="pet-import-actions">',
    codexAppImportButton,
    `<button type="button" data-action="import-pets" ${petActionBusy ? "disabled" : ""}>${importing ? "Importing..." : "Import pets"}</button>`,
    "</div>",
    '<button class="pet-sheet-close" type="button" data-action="close-pets" aria-label="Close pets"></button>',
    "</header>",
    '<div class="current-pet">',
    `<span class="current-pet-preview ${selectedPet.cssClass} state-idle" aria-hidden="true"></span>`,
    '<div class="current-pet-main">',
    `<div class="current-pet-name">${escapeHtml(selectedPet.name)}</div>`,
    `<div class="current-pet-status">${escapeHtml(selectedPet.description)}</div>`,
    "</div>",
    "</div>",
    state.actionBusy === "import-pets" || state.actionMessage || state.actionError
      ? `<div class="pet-sheet-status">${renderActionStatus({ includeReports: false })}</div>`
      : "",
    pets.length > 0
      ? ['<div class="pet-grid">', ...pets.map((pet) => renderPetChoice(pet)), "</div>"].join("")
      : '<div class="pet-empty">Import pets or add custom pets in ~/.codex/pets.</div>',
    "</section>",
    "</div>"
  ].join("");
}

function renderPetChoice(pet: PetDefinition): string {
  const active = pet.id === state.selectedPetId ? "active" : "";
  if (pet.source === "imported") {
    const deleting = state.actionBusy === "delete-pet";
    return [
      `<div class="pet-choice-wrap ${escapeAttribute(pet.cssClass)}"${petStyleAttribute(pet)}>`,
      `<button class="pet-choice ${active}" type="button" data-action="select-pet:${escapeAttribute(pet.id)}" aria-label="${escapeAttribute(`Select ${pet.name}`)}">`,
      '<span class="pet-choice-preview state-idle" aria-hidden="true"></span>',
      `<span>${escapeHtml(pet.name)}</span>`,
      "</button>",
      `<button class="pet-delete" type="button" data-action="delete-imported-pet:${escapeAttribute(pet.id)}" aria-label="${escapeAttribute(`Remove imported pet ${pet.name}`)}" title="Remove imported pet" ${deleting ? "disabled" : ""}>${trashIconSvg()}</button>`,
      "</div>"
    ].join("");
  }

  return [
    `<button class="pet-choice ${active} ${escapeAttribute(pet.cssClass)}" type="button" data-action="select-pet:${escapeAttribute(pet.id)}"${petStyleAttribute(pet)} aria-label="${escapeAttribute(`Select ${pet.name}`)}">`,
    '<span class="pet-choice-preview state-idle" aria-hidden="true"></span>',
    `<span>${escapeHtml(pet.name)}</span>`,
    "</button>"
  ].join("");
}

function renderTextField(
  label: string,
  field: keyof NewRunForm,
  value: string,
  type: "text" | "number" = "text",
  placeholder = "",
  action?: string
): string {
  const id = `newRun-${String(field)}`;
  return [
    '<div class="form-row">',
    `<label class="field-label" for="${id}">${escapeHtml(label)}</label>`,
    '<div class="field-with-action">',
    `<input id="${id}" class="field-control" type="${type}" data-field="${String(field)}" value="${escapeAttribute(value)}" placeholder="${escapeAttribute(placeholder)}" />`,
    action ? `<button type="button" data-action="${escapeAttribute(action)}">Choose</button>` : "",
    "</div>",
    "</div>"
  ].join("");
}

function renderTextarea(
  label: string,
  field: keyof NewRunForm,
  value: string,
  placeholder: string
): string {
  const id = `newRun-${String(field)}`;
  return [
    '<div class="form-row">',
    `<label class="field-label" for="${id}">${escapeHtml(label)}</label>`,
    `<textarea id="${id}" class="field-control" data-field="${String(field)}" placeholder="${escapeAttribute(placeholder)}">${escapeHtml(value)}</textarea>`,
    "</div>"
  ].join("");
}

function renderCheckbox(field: keyof NewRunForm, label: string, checked: boolean): string {
  const id = `newRun-${String(field)}`;
  return [
    '<label class="check-control" for="',
    id,
    '">',
    `<input id="${id}" type="checkbox" data-field="${String(field)}" ${checked ? "checked" : ""} />`,
    `<span>${escapeHtml(label)}</span>`,
    "</label>"
  ].join("");
}

function getSelectedPet(): PetDefinition {
  const pets = allPets();
  return pets.find((pet) => pet.id === state.selectedPetId) ?? pets[0] ?? noPetFallback;
}

function allPets(): PetDefinition[] {
  return mergePets([], [...bundledPets, ...state.customPets, ...state.importedPets]);
}

function petToDefinition(pet: ImportedPet, source: "custom" | "imported"): PetDefinition {
  return {
    id: pet.id,
    name: pet.name,
    cssClass: "pet-imported",
    description: pet.description,
    source,
    sourcePath: pet.sourcePath,
    spritesheetUrl: pet.spritesheetUrl
  };
}

function mergePets(existing: PetDefinition[], incoming: PetDefinition[]): PetDefinition[] {
  const byId = new Map(existing.map((pet) => [pet.id, pet]));
  for (const pet of incoming) {
    byId.set(pet.id, pet);
  }
  return [...byId.values()];
}

function isPersistedPet(value: unknown): value is PetDefinition {
  if (!value || typeof value !== "object") {
    return false;
  }
  const pet = value as Partial<PetDefinition>;
  return (
    typeof pet.id === "string" &&
    typeof pet.name === "string" &&
    typeof pet.cssClass === "string" &&
    typeof pet.description === "string" &&
    pet.source === "imported" &&
    typeof pet.spritesheetUrl === "string"
  );
}

function normalizePersistedPet(pet: PetDefinition): PetDefinition {
  const spritesheetUrl =
    pet.source === "imported" && pet.spritesheetUrl
      ? normalizePetAssetUrl(pet.spritesheetUrl)
      : pet.spritesheetUrl;
  if (spritesheetUrl !== pet.spritesheetUrl) {
    return {
      ...pet,
      spritesheetUrl
    };
  }
  return pet;
}

function normalizePetAssetUrl(value: string): string {
  if (value.startsWith(importedPetAssetBaseUrl)) {
    return value.includes("?") ? value : `${value}?v=legacy`;
  }
  if (value.startsWith(customPetAssetBaseUrl)) {
    return value.includes("?") ? value : `${value}?v=legacy`;
  }

  try {
    const parsed = new URL(value);
    if (parsed.protocol === "file:") {
      const marker = "/imported-pets/";
      const markerIndex = parsed.pathname.indexOf(marker);
      if (markerIndex >= 0) {
        const relativePath = parsed.pathname.slice(markerIndex + marker.length);
        const version = parsed.search || "?v=legacy";
        return `${importedPetAssetBaseUrl}${relativePath}${version}`;
      }
    }
  } catch {
    // Keep the original URL if it cannot be parsed.
  }

  return value.includes("?") ? value : `${value}?v=legacy`;
}

function applyPetSheetStyle(element: HTMLElement, pet: PetDefinition): void {
  if (pet.spritesheetUrl) {
    element.style.setProperty("--pet-sheet", cssUrl(pet.spritesheetUrl));
    return;
  }
  element.style.removeProperty("--pet-sheet");
}

function petStyleAttribute(pet: PetDefinition): string {
  if (!pet.spritesheetUrl) {
    return "";
  }
  return ` style="--pet-sheet: ${escapeAttribute(cssUrl(pet.spritesheetUrl))}"`;
}

function trashIconSvg(): string {
  return [
    '<svg class="pet-delete-icon" viewBox="0 0 24 24" aria-hidden="true">',
    '<path d="M3 6h18" />',
    '<path d="M8 6V4h8v2" />',
    '<path d="M6 6l1 15h10l1-15" />',
    '<path d="M10 11v6" />',
    '<path d="M14 11v6" />',
    "</svg>"
  ].join("");
}

function cssUrl(value: string): string {
  return `url("${value.replaceAll('"', "%22")}")`;
}

function defaultNewRunForm(repo: string): NewRunForm {
  return {
    repo,
    task: "",
    requirements: "",
    testsText: "",
    dryRun: true,
    useWorktree: true,
    baseBranch: "",
    network: false,
    mode: "default",
    autoCommit: false,
    maxIterations: "3",
    maxPlanRevisions: "3"
  };
}

function updateNewRunField(
  target: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
): void {
  const field = target.dataset.field as keyof NewRunForm | undefined;
  if (!field) {
    return;
  }

  if (target instanceof HTMLInputElement && target.type === "checkbox") {
    state.newRun = {
      ...state.newRun,
      [field]: target.checked
    };
    return;
  }

  state.newRun = {
    ...state.newRun,
    [field]: target.value
  };
}

function buildNewRunInput(): RunAgentLoopInput {
  const form = state.newRun;
  const task = form.task.trim();
  const requirements = form.requirements.trim();
  const hasTask = task.length > 0;
  const hasRequirements = requirements.length > 0;

  if (hasTask === hasRequirements) {
    throw new Error("Enter task text or choose a requirements file, but not both.");
  }

  return {
    repo: form.repo.trim(),
    task: hasTask ? task : undefined,
    requirements: hasRequirements ? requirements : undefined,
    mode: form.mode,
    maxIterations: parsePositiveInteger(form.maxIterations, "Max iterations"),
    maxPlanRevisions: parsePositiveInteger(form.maxPlanRevisions, "Max plan revisions"),
    tests: form.testsText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
    useWorktree: form.useWorktree,
    baseBranch: form.baseBranch.trim() || undefined,
    network: form.network,
    autoCommit: form.autoCommit,
    dryRun: form.dryRun,
    logLevel: "silent"
  };
}

function parsePositiveInteger(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${label} must be a positive integer.`);
  }
  return parsed;
}

function diffOptionsForMode(mode: DiffMode): RenderRunDiffOptions {
  if (mode === "final") {
    return { final: true };
  }
  if (mode === "current") {
    return { current: true };
  }
  if (mode === "summary") {
    return { summary: true };
  }
  if (mode === "stat") {
    return { stat: true };
  }
  if (mode === "nameOnly") {
    return { nameOnly: true };
  }
  return {};
}

function detailProgress(detail: AppRunDetail): number {
  const phases = detail.phases;
  if (phases.length === 0) {
    return detail.item.status === "done" ? 100 : 0;
  }
  const completed = phases.filter((phase) => phase.status === "done").length;
  const running = phases.some((phase) => phase.status === "running") ? 0.5 : 0;
  return Math.min(100, Math.round(((completed + running) / phases.length) * 100));
}

function statusTone(status: string): string {
  if (status === "done" || status === "passed" || status === "completed" || status === "good") {
    return "done";
  }
  if (status === "running" || status === "active") {
    return "running";
  }
  if (status === "stopped" || status === "failed" || status === "danger") {
    return "stopped";
  }
  if (status === "skipped") {
    return "pending";
  }
  return "pending";
}

function humanizeStatus(status: string): string {
  return status
    .split(/[_-]/)
    .filter((part) => part.length > 0)
    .map((part) => `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`)
    .join(" ");
}

function petStateForStatus(status: string): string {
  const tone = statusTone(status);
  if (tone === "running") {
    return "state-running";
  }
  if (tone === "stopped") {
    return "state-failed";
  }
  if (tone === "done") {
    return "state-idle";
  }
  return "state-waiting";
}

function describeObservation(payload: AgentLoopObservationPayload): string {
  if (payload.change.type === "run.root.rescanned") {
    return `Run root rescanned: ${payload.change.runs.length} runs`;
  }
  if (payload.change.type === "run.added" || payload.change.type === "run.changed") {
    return `${payload.change.type}: ${payload.change.run.runId}`;
  }
  if (payload.change.type === "run.removed") {
    return `run.removed: ${payload.change.runId}`;
  }
  if (payload.change.type === "snapshot") {
    return `snapshot: ${payload.change.snapshot.runId}`;
  }
  if (payload.change.type === "event") {
    const event = payload.change.event.event as { type?: string };
    return `event: ${event.type ?? "unknown"}`;
  }
  if (payload.change.type === "live.event") {
    return `live.event: ${payload.change.event.type}`;
  }
  return payload.change.type === "error" ? `error: ${payload.change.error}` : "Observation";
}

function relativeTime(value: string | null): string {
  if (!value) {
    return "unknown";
  }
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) {
    return value;
  }
  const deltaSeconds = Math.round((timestamp - Date.now()) / 1000);
  const absoluteSeconds = Math.abs(deltaSeconds);
  const formatter = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  if (absoluteSeconds < 60) {
    return formatter.format(deltaSeconds, "second");
  }
  if (absoluteSeconds < 3600) {
    return formatter.format(Math.round(deltaSeconds / 60), "minute");
  }
  if (absoluteSeconds < 86_400) {
    return formatter.format(Math.round(deltaSeconds / 3600), "hour");
  }
  return formatter.format(Math.round(deltaSeconds / 86_400), "day");
}

function shortPath(value: string): string {
  if (!value) {
    return "";
  }
  const parts = value.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) {
    return value;
  }
  return `.../${parts.slice(-2).join("/")}`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function escapeAttribute(value: string): string {
  return escapeHtml(value).replaceAll("'", "&#39;");
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
