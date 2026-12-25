import { expect, test } from "bun:test";
import { startRssSampler } from "../bench/rss-sampler.ts";

const MIB = 1024 * 1024;

test("the RSS sampler sees a peak reached while the JS thread is blocked", async () => {
  const sampler = await startRssSampler(2);
  try {
    const before = process.memoryUsage.rss();
    sampler.nextSpan();
    // Nothing here yields to the event loop, so a timer on this thread could not have sampled.
    const block = new Uint8Array(256 * MIB).fill(1);
    Bun.sleepSync(200);
    expect(block[block.length - 1]).toBe(1);
    expect(sampler.peakBytes()).toBeGreaterThan(before + 200 * MIB);
  } finally {
    await sampler.stop();
  }
});

test("the RSS sampler keeps each span's peak apart and refuses a span it has no room for", async () => {
  const sampler = await startRssSampler(2);
  try {
    expect(sampler.peakBytes()).toBeGreaterThan(0);
    sampler.nextSpan();
    Bun.sleepSync(200);
    expect(sampler.peakBytes()).toBeGreaterThan(0);
    expect(() => sampler.nextSpan()).toThrow("only 2 spans");
  } finally {
    await sampler.stop();
  }
});

/** A Worker that reports ready, as the sampler does after its first sample, and then runs `body`. */
function readyThen(body: string): URL {
  const source = `import { parentPort } from "node:worker_threads"; parentPort.postMessage("ready"); ${body}`;
  return new URL(`data:text/javascript,${encodeURIComponent(source)}`);
}

test("stop rejects when the Worker threw after its first sample", async () => {
  const sampler = await startRssSampler(1, readyThen('setTimeout(() => { throw new Error("sampling broke"); }, 20);'));
  await Bun.sleep(200);
  await expect(sampler.stop()).rejects.toThrow("the RSS sampler's Worker failed");
});

test("stop rejects when the Worker ended before it was asked to", async () => {
  const sampler = await startRssSampler(1, readyThen("process.exit(3);"));
  await Bun.sleep(200);
  await expect(sampler.stop()).rejects.toThrow("ended early with code 3");
});

test("starting rejects when the Worker fails before its first sample", async () => {
  const url = new URL(`data:text/javascript,${encodeURIComponent('throw new Error("no start");')}`);
  await expect(startRssSampler(1, url)).rejects.toThrow("the RSS sampler's Worker failed");
});
