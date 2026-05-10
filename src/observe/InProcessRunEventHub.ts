import type { AgentLoopEvent } from "../observability/events.js";
import type { AgentLoopEventSink } from "../observability/logger.js";
import type { Disposable } from "./types.js";

export type InProcessRunEventSubscriber = (event: AgentLoopEvent) => Promise<void> | void;

export class InProcessRunEventHub implements AgentLoopEventSink {
  private readonly subscribersByRunId = new Map<string, Set<InProcessRunEventSubscriber>>();

  subscribe(runId: string, subscriber: InProcessRunEventSubscriber): Disposable {
    const subscribers =
      this.subscribersByRunId.get(runId) ?? new Set<InProcessRunEventSubscriber>();
    subscribers.add(subscriber);
    this.subscribersByRunId.set(runId, subscribers);

    return {
      dispose: () => {
        const activeSubscribers = this.subscribersByRunId.get(runId);
        if (!activeSubscribers) {
          return;
        }

        activeSubscribers.delete(subscriber);
        if (activeSubscribers.size === 0) {
          this.subscribersByRunId.delete(runId);
        }
      }
    };
  }

  emit(event: AgentLoopEvent): void {
    const subscribers = this.subscribersByRunId.get(event.run_id);
    if (!subscribers || subscribers.size === 0) {
      return;
    }

    for (const subscriber of [...subscribers]) {
      try {
        void Promise.resolve(subscriber(event)).catch(() => undefined);
      } catch {
        // Subscriber failures must not break the workflow emitting the event.
      }
    }
  }

  subscriberCount(runId?: string): number {
    if (runId) {
      return this.subscribersByRunId.get(runId)?.size ?? 0;
    }

    let count = 0;
    for (const subscribers of this.subscribersByRunId.values()) {
      count += subscribers.size;
    }
    return count;
  }
}
