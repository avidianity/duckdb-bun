import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DuckDBConnection, DuckDBInstance } from "../../src/api";
import { DuckDBInstanceCache } from "../../src/api/DuckDBInstanceCache";
import duckdb from "../../src/bindings/index.ts";
import { afterEach, assert, beforeEach, describe, expect, test } from "../vitest-shim.ts";

// current_setting() shows the limit even where DuckDB does not enforce it, so these tests measure the files
// that a table too large for the memory limit leaves in the temporary directory.
const LIMIT_BYTES = 1024 * 1024;
const LIMIT = `${LIMIT_BYTES}B`;
/** File headers and the last block may go past the limit; a spill without one is far larger. */
const MOST_BYTES = 2 * LIMIT_BYTES;
const SPILL = "create temp table spill as select i, hash(i) as h, md5(i::varchar) as s from range(1000000) t(i)";

describe("max_temp_directory_size at create", () => {
  let directory: string;
  let options: Record<string, string>;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "duckdb-bun-limit-"));
    options = { memory_limit: "24MB", threads: "1", temp_directory: join(directory, "spill") };
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  function spilledBytes(): number {
    const spill = join(directory, "spill");
    return readdirSync(spill).reduce((sum, file) => sum + statSync(join(spill, file)).size, 0);
  }

  async function use(instance: DuckDBInstance, run: (connection: DuckDBConnection) => Promise<void>): Promise<void> {
    try {
      const connection = await instance.connect();
      try {
        await run(connection);
      } finally {
        connection.closeSync();
      }
    } finally {
      instance.closeSync();
    }
  }

  async function assertLimited(connection: DuckDBConnection): Promise<void> {
    await expect(async () => await connection.run(SPILL)).rejects.toThrow("Out of Memory Error");
    assert.isAtMost(spilledBytes(), MOST_BYTES);
  }

  async function setting(connection: DuckDBConnection, name: string): Promise<unknown> {
    return (await connection.runAndReadAll(`select current_setting('${name}')`)).getRows()[0]?.[0];
  }

  test("without a limit the table spills far more", async () => {
    await use(await DuckDBInstance.create(":memory:", options), async (connection) => {
      await connection.run(SPILL);
      assert.isAbove(spilledBytes(), 4 * MOST_BYTES);
    });
  });

  test("limits an in-memory database", async () => {
    options.max_temp_directory_size = LIMIT;
    await use(await DuckDBInstance.create(":memory:", options), assertLimited);
  });

  test("limits an on-disk database, with the option name in any case", async () => {
    options.MAX_TEMP_DIRECTORY_SIZE = LIMIT;
    await use(await DuckDBInstance.create(join(directory, "limit.db"), options), assertLimited);
  });

  test("limits an instance from a cache", async () => {
    options.max_temp_directory_size = LIMIT;
    await use(await new DuckDBInstanceCache().getOrCreateInstance(join(directory, "limit.db"), options), assertLimited);
  });

  test("limits an instance from the shared cache", async () => {
    options.max_temp_directory_size = LIMIT;
    await use(await DuckDBInstance.fromCache(":memory:temp-directory-limit", options), assertLimited);
  });

  for (const lockFirst of [true, false]) {
    test(`limits a locked database without external access, lock ${lockFirst ? "first" : "last"}`, async () => {
      const limit = { max_temp_directory_size: LIMIT };
      const lock = { lock_configuration: "1", enable_external_access: "false" };
      const locked = { ...options, ...(lockFirst ? { ...lock, ...limit } : { ...limit, ...lock }) };
      await use(await DuckDBInstance.create(":memory:", locked), async (connection) => {
        assert.strictEqual(await setting(connection, "lock_configuration"), true);
        for (const change of ["set max_temp_directory_size = '1GB'", "set lock_configuration = false"]) {
          await expect(async () => await connection.run(change)).rejects.toThrow("the configuration has been locked");
        }
        await assertLimited(connection);
      });
    });
  }

  test("a cached instance opens again with the same locked config only", async () => {
    const cache = new DuckDBInstanceCache();
    const locked = { ...options, max_temp_directory_size: LIMIT, lock_configuration: "true" };
    const open = (config: Record<string, string>) => cache.getOrCreateInstance(":memory:locked", config);
    // Both opens run at once, so either may be the one that finds the instance unlocked.
    const [first, second] = await Promise.all([open(locked), open(locked)]);
    await expect(async () => await open({ ...locked, lock_configuration: "false" })).rejects.toThrow(
      "different configuration",
    );
    second.closeSync();
    await use(first, async (connection) => {
      assert.strictEqual(await setting(connection, "lock_configuration"), true);
      await assertLimited(connection);
    });
  });

  test("a cached instance keeps a limit that SQL changed", async () => {
    const cache = new DuckDBInstanceCache();
    options.max_temp_directory_size = LIMIT;
    await use(await cache.getOrCreateInstance(":memory:changed", options), async (connection) => {
      await connection.run("set max_temp_directory_size = '1GiB'");
      await use(await cache.getOrCreateInstance(":memory:changed", options), async (again) => {
        assert.strictEqual(await setting(again, "max_temp_directory_size"), "1.0 GiB");
      });
    });
  });

  test("rejects an invalid limit", async () => {
    for (const limit of ["", "lots", "10 parsecs"]) {
      options.max_temp_directory_size = limit;
      await expect(async () => await DuckDBInstance.create(":memory:", options)).rejects.toThrow(
        "Failed to set config",
      );
      await expect(async () => await DuckDBInstance.fromCache(":memory:invalid", options)).rejects.toThrow(
        "Failed to set config",
      );
    }
  });

  test("limits a database that the bindings open", async () => {
    const config = duckdb.create_config();
    for (const [name, value] of Object.entries({ ...options, max_temp_directory_size: LIMIT })) {
      duckdb.set_config(config, name, value);
    }
    // The config keeps its limit for each database it opens.
    for (let i = 0; i < 2; i++) {
      await use(new DuckDBInstance(await duckdb.open(":memory:", config)), assertLimited);
    }
  });
});
