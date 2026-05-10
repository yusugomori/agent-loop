import { randomUUID } from "node:crypto";
import { ipcMain, type WebContents } from "electron";
import { type Disposable, FileRunObserver, InProcessRunEventHub } from "../observe/index.js";
import {
  type AgentLoopObservationPayload,
  IPC_CHANNELS,
  type ObserveRunInput,
  type ObserveRunRootInput
} from "./shared.js";

type ObservationSubscription = {
  id: string;
  webContentsId: number;
  dispose(): Promise<void>;
};

export type RunObservationIpc = {
  observer: FileRunObserver;
  liveEventHub: InProcessRunEventHub;
  disposeAllForWebContents(webContentsId: number): Promise<void>;
  disposeAll(): Promise<void>;
};

export type RunObservationIpcOptions = {
  observer?: FileRunObserver;
  liveEventHub?: InProcessRunEventHub;
};

export function registerRunObservationIpc(
  options: RunObservationIpcOptions = {}
): RunObservationIpc {
  const observer = options.observer ?? new FileRunObserver();
  const liveEventHub = options.liveEventHub ?? new InProcessRunEventHub();
  const subscriptions = new Map<string, ObservationSubscription>();
  const trackedWebContents = new Set<number>();

  ipcMain.handle(
    IPC_CHANNELS.observeRunRoot,
    async (event, input: ObserveRunRootInput): Promise<{ subscriptionId: string }> => {
      const subscriptionId = randomUUID();
      trackWebContents(event.sender);
      const disposable = await observer.observeRunRoot(input, (change) => {
        sendObservation(event.sender, {
          subscriptionId,
          change
        });
      });
      subscriptions.set(subscriptionId, {
        id: subscriptionId,
        webContentsId: event.sender.id,
        dispose: () => Promise.resolve(disposable.dispose())
      });
      return { subscriptionId };
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.observeRun,
    async (event, input: ObserveRunInput): Promise<{ subscriptionId: string }> => {
      const subscriptionId = randomUUID();
      trackWebContents(event.sender);
      let liveDisposable: Disposable | null = null;
      let liveRunId: string | null = null;
      const disposable = await observer.observeRun(input, (change) => {
        if (change.type === "snapshot" && change.snapshot.runId !== liveRunId) {
          void liveDisposable?.dispose();
          liveRunId = change.snapshot.runId;
          liveDisposable = liveEventHub.subscribe(liveRunId, (agentLoopEvent) => {
            sendObservation(event.sender, {
              subscriptionId,
              change: {
                type: "live.event",
                event: agentLoopEvent
              }
            });
          });
        }

        sendObservation(event.sender, {
          subscriptionId,
          change
        });
      });
      subscriptions.set(subscriptionId, {
        id: subscriptionId,
        webContentsId: event.sender.id,
        dispose: async () => {
          await Promise.resolve(disposable.dispose());
          await Promise.resolve(liveDisposable?.dispose());
        }
      });
      return { subscriptionId };
    }
  );

  ipcMain.handle(IPC_CHANNELS.stopObservation, async (_event, subscriptionId: string) => {
    await disposeSubscription(subscriptionId);
  });

  async function disposeSubscription(subscriptionId: string): Promise<void> {
    const subscription = subscriptions.get(subscriptionId);
    if (!subscription) {
      return;
    }
    subscriptions.delete(subscriptionId);
    await subscription.dispose();
  }

  async function disposeAllForWebContents(webContentsId: number): Promise<void> {
    const ids = [...subscriptions.values()]
      .filter((subscription) => subscription.webContentsId === webContentsId)
      .map((subscription) => subscription.id);
    await Promise.all(ids.map((id) => disposeSubscription(id)));
    trackedWebContents.delete(webContentsId);
  }

  async function disposeAll(): Promise<void> {
    await Promise.all([...subscriptions.keys()].map((id) => disposeSubscription(id)));
    trackedWebContents.clear();
  }

  function trackWebContents(webContents: WebContents): void {
    if (trackedWebContents.has(webContents.id)) {
      return;
    }
    trackedWebContents.add(webContents.id);
    webContents.once("destroyed", () => {
      void disposeAllForWebContents(webContents.id);
    });
  }

  return {
    observer,
    liveEventHub,
    disposeAllForWebContents,
    disposeAll
  };
}

function sendObservation(webContents: WebContents, payload: AgentLoopObservationPayload): void {
  if (webContents.isDestroyed()) {
    return;
  }
  webContents.send(IPC_CHANNELS.observationEvent, payload);
}
