// Samples the process's RSS from a Worker, so a synchronous call that blocks the JS thread for the
// length of a run, such as getRowObjects over a million rows, cannot hide its peak from the bench.
// A timer on the JS thread sees only what is left once such a call returns.
//
// The module is both sides: the bench imports startRssSampler, and the Worker runs the loop below.
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

const SAMPLE_MS = 10;

interface Shared {
  /** [0] is the current span, [1] is 1 once the sampler has to stop. */
  control: Int32Array<SharedArrayBuffer>;
  /** The highest RSS of each span, in bytes. */
  peaks: Float64Array<SharedArrayBuffer>;
}

export interface RssSampler {
  /** Starts the next span; a sample already being taken still counts for the span it started in. */
  nextSpan(): void;
  /** The highest RSS the sampler saw in the current span, in bytes. */
  peakBytes(): number;
  stop(): Promise<void>;
}

/** Starts sampling into span 0; resolves once the Worker has taken its first sample. */
export async function startRssSampler(maxSpans: number): Promise<RssSampler> {
  const shared: Shared = {
    control: new Int32Array(new SharedArrayBuffer(8)),
    peaks: new Float64Array(new SharedArrayBuffer(8 * maxSpans)),
  };
  const worker = new Worker(new URL(import.meta.url), { workerData: shared });
  await new Promise<void>((resolve, reject) => {
    worker.once("message", () => resolve());
    worker.once("error", reject);
  });
  const exited = new Promise<void>((resolve) => worker.once("exit", () => resolve()));
  let span = 0;
  return {
    nextSpan() {
      if (++span >= maxSpans) throw new Error(`the RSS sampler has only ${maxSpans} spans`);
      Atomics.store(shared.control, 0, span);
    },
    peakBytes: () => shared.peaks[span] ?? 0,
    async stop() {
      Atomics.store(shared.control, 1, 1);
      Atomics.notify(shared.control, 1);
      await exited;
    },
  };
}

function sampleUntilStopped({ control, peaks }: Shared): void {
  let ready = false;
  do {
    const span = Atomics.load(control, 0);
    const rss = process.memoryUsage.rss();
    if (rss > (peaks[span] ?? 0)) peaks[span] = rss;
    if (!ready) parentPort?.postMessage("ready");
    ready = true;
  } while (Atomics.wait(control, 1, 0, SAMPLE_MS) === "timed-out");
}

if (!isMainThread && workerData?.control) sampleUntilStopped(workerData as Shared);
