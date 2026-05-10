import path from "node:path";
import { app, BrowserWindow, dialog, type IpcMainInvokeEvent, ipcMain } from "electron";
import { commitRun, RunAppService, renderRunDiff } from "../app/index.js";
import { FileRunObserver } from "../observe/index.js";
import { cleanRun } from "../runs/cleanRun.js";
import {
  deleteImportedPet,
  findCodexAppPetSource,
  importPetsFromAsarFile,
  importPetsFromPath,
  listCustomPets
} from "./pets.js";
import {
  type RunObservationIpc,
  type RunObservationIpcOptions,
  registerRunObservationIpc
} from "./runObservationIpc.js";
import {
  type CleanRunInput,
  type CommitRunInput,
  type DeleteImportedPetInput,
  type DeleteImportedPetResult,
  type ImportPetsInput,
  type ImportPetsResult,
  IPC_CHANNELS,
  type ListRunsInput,
  type PetImportOptions,
  type ReadRunDetailInput,
  type ReadRunDiffInput,
  type SelectPathResult
} from "./shared.js";
import { ElectronWorkflowJobs } from "./workflowJobs.js";

export type AgentLoopIpcRegistration = RunObservationIpc & {
  runService: RunAppService;
  workflowJobs: ElectronWorkflowJobs;
};

export function registerAgentLoopIpc(
  options: RunObservationIpcOptions = {}
): AgentLoopIpcRegistration {
  const observationIpc = registerRunObservationIpc(options);
  const observer = observationIpc.observer ?? new FileRunObserver();
  const runService = new RunAppService(observer);
  const workflowJobs = new ElectronWorkflowJobs({
    liveEventHub: observationIpc.liveEventHub
  });

  ipcMain.handle(IPC_CHANNELS.getAppContext, async () => {
    return {
      defaultRepo: defaultRepositoryPath(),
      petImportOptions: await readPetImportOptions(),
      customPets: await listCustomPets()
    };
  });

  ipcMain.handle(IPC_CHANNELS.listRuns, async (_event, input: ListRunsInput) => {
    return runService.listRuns(input);
  });

  ipcMain.handle(IPC_CHANNELS.readRunDetail, async (_event, input: ReadRunDetailInput) => {
    return runService.readRunDetail(input);
  });

  ipcMain.handle(IPC_CHANNELS.readRunDiff, async (_event, input: ReadRunDiffInput) => {
    const snapshot = await observer.readRun({ runDir: input.runDir });
    return {
      text: await renderRunDiff(snapshot, input.options)
    };
  });

  ipcMain.handle(IPC_CHANNELS.selectDirectory, async (event): Promise<SelectPathResult> => {
    const result = await showOpenDialog(event, {
      properties: ["openDirectory"]
    });
    return {
      path: result.canceled ? null : (result.filePaths[0] ?? null)
    };
  });

  ipcMain.handle(IPC_CHANNELS.selectFile, async (event): Promise<SelectPathResult> => {
    const result = await showOpenDialog(event, {
      properties: ["openFile"]
    });
    return {
      path: result.canceled ? null : (result.filePaths[0] ?? null)
    };
  });

  ipcMain.handle(IPC_CHANNELS.getPetImportOptions, async (): Promise<PetImportOptions> => {
    return readPetImportOptions();
  });

  ipcMain.handle(IPC_CHANNELS.listCustomPets, async () => {
    return listCustomPets();
  });

  ipcMain.handle(
    IPC_CHANNELS.importPets,
    async (event, input?: ImportPetsInput): Promise<ImportPetsResult> => {
      const sourcePath =
        input?.source === "codex-app"
          ? await resolveCodexAppPetArchivePath()
          : await selectPetImportPath(event);

      if (!sourcePath) {
        return {
          sourcePath: null,
          pets: []
        };
      }

      const outputRoot = path.join(app.getPath("userData"), "imported-pets");
      const pets =
        input?.source === "codex-app"
          ? await importPetsFromAsarFile(sourcePath, outputRoot)
          : await importPetsFromPath(sourcePath, outputRoot);
      return {
        sourcePath,
        pets
      };
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.deleteImportedPet,
    async (_event, input: DeleteImportedPetInput): Promise<DeleteImportedPetResult> => {
      await deleteImportedPet(path.join(app.getPath("userData"), "imported-pets"), input.petId);
      return {
        petId: input.petId,
        deleted: true
      };
    }
  );

  ipcMain.handle(IPC_CHANNELS.startRun, async (_event, input) => {
    return workflowJobs.startRun(input);
  });

  ipcMain.handle(IPC_CHANNELS.resumeRun, async (_event, input) => {
    return workflowJobs.resumeRun(input);
  });

  ipcMain.handle(IPC_CHANNELS.cleanRun, async (_event, input: CleanRunInput) => {
    return cleanRun({
      runDir: input.runDir,
      dryRun: input.dryRun,
      force: input.force
    });
  });

  ipcMain.handle(IPC_CHANNELS.commitRun, async (_event, input: CommitRunInput) => {
    const snapshot = await observer.readRun({ runDir: input.runDir });
    return commitRun(snapshot, {
      message: input.message,
      allowStopped: input.allowStopped
    });
  });

  return {
    ...observationIpc,
    runService,
    workflowJobs
  };
}

function defaultRepositoryPath(): string {
  const cwd = process.cwd();
  return cwd && cwd !== "/" ? cwd : app.getPath("home");
}

async function selectPetImportPath(event: IpcMainInvokeEvent): Promise<string | null> {
  const result = await showOpenDialog(event, {
    title: "Import pets",
    buttonLabel: "Import",
    message:
      "Choose a pet package folder, a folder containing pet packages, or a Codex app.asar archive.",
    properties: ["openFile", "openDirectory"],
    filters: [{ name: "Pet packages or Codex archives", extensions: ["asar"] }]
  });
  return result.canceled ? null : (result.filePaths[0] ?? null);
}

async function readPetImportOptions(): Promise<PetImportOptions> {
  const codexApp = await findCodexAppPetSource();
  return {
    codexApp: {
      available: Boolean(codexApp),
      archivePath: codexApp?.archivePath ?? null
    }
  };
}

async function resolveCodexAppPetArchivePath(): Promise<string> {
  const source = await findCodexAppPetSource();
  if (!source) {
    throw new Error("Codex.app pet archive was not found.");
  }

  return source.archivePath;
}

async function showOpenDialog(
  event: IpcMainInvokeEvent,
  options: Electron.OpenDialogOptions
): Promise<Electron.OpenDialogReturnValue> {
  const window = BrowserWindow.fromWebContents(event.sender);
  return window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options);
}
