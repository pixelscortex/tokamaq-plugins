import { problems, UpstreamError } from "./upstream";
import type { CallerActionContext } from "@tokamaq/sdk";

type Signal = CallerActionContext["signal"];
type Request = { server: string; start(): void };

export class CallQueue {
  private readonly pending: Request[] = [];
  private readonly running = new Map<string, number>();
  private inFlight = 0;

  async run<T>(server: string, deadline: number, signals: readonly Signal[], job: () => Promise<T>): Promise<T> {
    await new Promise<void>((resolve, reject) => {
      const remaining = deadline - Date.now();
      if (remaining <= 0 || signals.some((signal) => signal.aborted)) {
        reject(new UpstreamError(problems.timeout));
        return;
      }
      const clear = () => {
        clearTimeout(timer);
        for (const signal of signals) signal.removeEventListener("abort", cancel);
      };
      const cancel = () => {
        const index = this.pending.indexOf(request);
        if (index < 0) return;
        this.pending.splice(index, 1);
        clear();
        reject(new UpstreamError(problems.timeout));
        this.drain();
      };
      const request = { server, start: () => { clear(); resolve(); } };
      const timer = setTimeout(cancel, remaining);
      for (const signal of signals) signal.addEventListener("abort", cancel, { once: true });
      this.pending.push(request);
      this.drain();
    });
    try {
      if (Date.now() >= deadline || signals.some((signal) => signal.aborted))
        throw new UpstreamError(problems.timeout);
      return await job();
    } finally {
      this.inFlight--;
      const left = this.running.get(server)! - 1;
      if (left) this.running.set(server, left);
      else this.running.delete(server);
      this.drain();
    }
  }

  private drain() {
    while (this.inFlight < 8) {
      const index = this.pending.findIndex(({ server }) => (this.running.get(server) ?? 0) < 4);
      if (index < 0) return;
      const [request] = this.pending.splice(index, 1);
      const server = request!.server;
      this.running.set(server, (this.running.get(server) ?? 0) + 1);
      this.inFlight++;
      request!.start();
    }
  }
}

export function awaitCall<T>(work: Promise<T>, deadline: number, signals: readonly Signal[]) {
  return new Promise<T>((resolve, reject) => {
    const clear = () => {
      clearTimeout(timer);
      for (const signal of signals) signal.removeEventListener("abort", cancel);
    };
    const cancel = () => {
      clear();
      reject(new UpstreamError(problems.timeout));
    };
    const remaining = deadline - Date.now();
    const timer = setTimeout(cancel, Math.max(0, remaining));
    void work.then((value) => { clear(); resolve(value); }, (error) => { clear(); reject(error); });
    if (remaining <= 0 || signals.some((signal) => signal.aborted)) cancel();
    else for (const signal of signals) signal.addEventListener("abort", cancel, { once: true });
  });
}
