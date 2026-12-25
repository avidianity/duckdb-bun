import { expect, test } from "bun:test";
import { collectGarbage } from "../bench/collect-garbage.ts";
import { diagnostics } from "../src/bindings/runtime/diagnostics.ts";
import { DuckDBInstance } from "../src/neo.ts";

test("collectGarbage frees the native chunks of a result nothing refers to any more", async () => {
  const instance = await DuckDBInstance.create(":memory:");
  const connection = await instance.connect();
  const chunks = () => diagnostics().liveHandles["data chunk"] ?? 0;
  await (async () => {
    const reader = await connection.runAndReadAll("SELECT i, 'n' || i AS name FROM range(200000) t(i)");
    expect(reader.getRowObjects()).toHaveLength(200_000);
  })();
  expect(chunks()).toBeGreaterThan(90);

  await collectGarbage();

  // The collector scans the stack conservatively, so a stray reference may keep a few alive.
  expect(chunks()).toBeLessThan(10);
  connection.closeSync();
  instance.closeSync();
});
