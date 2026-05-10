import { contextBridge, ipcRenderer } from "electron";
import type { ResumeAgentLoopInput, RunAgentLoopInput } from "../workflow/runWorkflow.js";
import {
  type AgentLoopApi,
  type AgentLoopObservationPayload,
  type CleanRunInput,
  type CommitRunInput,
  type DeleteImportedPetInput,
  type ImportPetsInput,
  IPC_CHANNELS,
  type ListRunsInput,
  type ObserveRunInput,
  type ObserveRunRootInput,
  type ReadRunDetailInput,
  type ReadRunDiffInput
} from "./shared.js";

const api: AgentLoopApi = {
  getAppContext: () => ipcRenderer.invoke(IPC_CHANNELS.getAppContext),
  listRuns: (input: ListRunsInput) => ipcRenderer.invoke(IPC_CHANNELS.listRuns, input),
  readRunDetail: (input: ReadRunDetailInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.readRunDetail, input),
  readRunDiff: (input: ReadRunDiffInput) => ipcRenderer.invoke(IPC_CHANNELS.readRunDiff, input),
  observeRunRoot: (input: ObserveRunRootInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.observeRunRoot, input),
  observeRun: (input: ObserveRunInput) => ipcRenderer.invoke(IPC_CHANNELS.observeRun, input),
  stopObservation: (subscriptionId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.stopObservation, subscriptionId),
  onObservation: (listener: (payload: AgentLoopObservationPayload) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: AgentLoopObservationPayload) => {
      listener(payload);
    };
    ipcRenderer.on(IPC_CHANNELS.observationEvent, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.observationEvent, handler);
    };
  },
  selectDirectory: () => ipcRenderer.invoke(IPC_CHANNELS.selectDirectory),
  selectFile: () => ipcRenderer.invoke(IPC_CHANNELS.selectFile),
  getPetImportOptions: () => ipcRenderer.invoke(IPC_CHANNELS.getPetImportOptions),
  listCustomPets: () => ipcRenderer.invoke(IPC_CHANNELS.listCustomPets),
  importPets: (input?: ImportPetsInput) => ipcRenderer.invoke(IPC_CHANNELS.importPets, input),
  deleteImportedPet: (input: DeleteImportedPetInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.deleteImportedPet, input),
  startRun: (input: RunAgentLoopInput) => ipcRenderer.invoke(IPC_CHANNELS.startRun, input),
  resumeRun: (input: ResumeAgentLoopInput) => ipcRenderer.invoke(IPC_CHANNELS.resumeRun, input),
  cleanRun: (input: CleanRunInput) => ipcRenderer.invoke(IPC_CHANNELS.cleanRun, input),
  commitRun: (input: CommitRunInput) => ipcRenderer.invoke(IPC_CHANNELS.commitRun, input)
};

contextBridge.exposeInMainWorld("agentLoop", api);

declare global {
  interface Window {
    agentLoop: AgentLoopApi;
  }
}
