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
