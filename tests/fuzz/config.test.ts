// The fuzz runner itself: a failure must carry what a person needs to replay it.
import { expect, test } from "bun:test";
import * as fc from "fast-check";
import { check, SEED } from "./config.ts";

const isSmall = (value: number) => {
  if (value >= 1000) throw new Error(`too big: ${value}`);
};

test("a failing property reports its counterexample and a replay that finds it again", async () => {
  const property = () => fc.property(fc.nat(), isSmall);
  const failure = await check("a name", property()).then(
    () => undefined,
    (error: Error) => error,
  );
  expect(failure?.message).toContain("Counterexample: [1000]");
  expect(failure?.cause).toEqual(new Error("too big: 1000"));

  const replay = /Replay: FC_SEED=(-?\d+) FC_PATH=([\d:]+) bun test tests\/fuzz -t "a name"$/.exec(
    failure?.message ?? "",
  );
  expect(Number(replay?.[1])).toBe(SEED);
  await expect(fc.assert(property(), { seed: SEED, path: replay?.[2], endOnFailure: true })).rejects.toThrow(
    "Counterexample: [1000]",
  );
});

test("a passing property reports nothing", async () => {
  await check("a name", fc.property(fc.nat(999), isSmall));
});
