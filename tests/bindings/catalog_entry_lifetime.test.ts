// Derived from duckdb-node-neo v2.0.1-r.2 (https://github.com/duckdb/duckdb-node-neo).
// Copyright 2018-2025 Stichting DuckDB Foundation. MIT License; src/api/LICENSE holds the notice.

import duckdb from "../../src/bindings/index.ts";
import { must } from "../must.ts";
import { expect, suite, test } from "../vitest-shim.ts";
import { expectSurvives } from "./utils/expectSurvives";
import { withConnection } from "./utils/withConnection";

// Without the snapshot these scenarios read freed memory, so they run in a
// child process, which checks each result itself.

const testTimeoutMs = 30000;

async function withTable(fn: (connection: duckdb.Connection, db: duckdb.Database) => Promise<void>) {
  await withConnection(async (connection, db) => {
    await duckdb.query(connection, "CREATE TABLE t(i INTEGER)");
    await fn(connection, db);
  });
}

function lookUpTable(catalog: duckdb.Catalog, context: duckdb.ClientContext) {
  const entry = duckdb.catalog_get_entry(catalog, context, duckdb.CatalogEntryType.TABLE, "main", "t");
  expect(entry).not.toBeNull();
  return must(entry);
}

// Looks up t through the connection's own client context, in a transaction.
async function lookUpTableThrough(connection: duckdb.Connection) {
  await duckdb.query(connection, "BEGIN TRANSACTION");
  const context = duckdb.connection_get_client_context(connection);
  return lookUpTable(must(duckdb.client_context_get_catalog(context, "memory")), context);
}

function expectEntryReads(entry: duckdb.CatalogEntry) {
  expect(duckdb.catalog_entry_get_name(entry)).toBe("t");
  expect(duckdb.catalog_entry_get_type(entry)).toBe(duckdb.CatalogEntryType.TABLE);
}

suite("catalog entry lifetime", () => {
  suite("reads return the snapshot after the entry is freed", () => {
    test(
      "by DROP from another connection after commit",
      async () => {
        await expectSurvives("catalogEntryLifetime", "dropped");
      },
      testTimeoutMs,
    );
    test(
      "by ALTER ... RENAME from another connection after commit",
      async () => {
        await expectSurvives("catalogEntryLifetime", "renamed");
      },
      testTimeoutMs,
    );
    test(
      "by DETACH from another connection after commit",
      async () => {
        await expectSurvives("catalogEntryLifetime", "detached");
      },
      testTimeoutMs,
    );
    test(
      "by disconnecting and closing the instance",
      async () => {
        await expectSurvives("catalogEntryLifetime", "closed_then_reused");
      },
      testTimeoutMs,
    );
    test(
      "by collecting the instance and connection handles",
      async () => {
        await expectSurvives("catalogEntryLifetime", "instance_handles_collected");
      },
      testTimeoutMs,
    );
  });

  test("reads work while the instance and connection are open", async () => {
    await withTable(async (connection) => {
      expectEntryReads(await lookUpTableThrough(connection));
      await duckdb.query(connection, "ROLLBACK");
    });
  });

  test("reads return the snapshot after the instance closes and the connection disconnects", async () => {
    await withTable(async (connection, db) => {
      const entry = await lookUpTableThrough(connection);
      duckdb.close_sync(db);
      expectEntryReads(entry);
      duckdb.disconnect_sync(connection);
      expectEntryReads(entry);
    });
  });

  test("reads return the snapshot after the connection disconnects", async () => {
    await withTable(async (connection) => {
      const entry = await lookUpTableThrough(connection);
      duckdb.disconnect_sync(connection);
      expectEntryReads(entry);
    });
  });

  test("an entry from a callback client context returns the snapshot after the query ends", async () => {
    await withTable(async (connection, db) => {
      const entries: duckdb.CatalogEntry[] = [];
      const scalarFunction = duckdb.create_scalar_function();
      duckdb.scalar_function_set_name(scalarFunction, "lookup");
      duckdb.scalar_function_set_return_type(scalarFunction, duckdb.create_logical_type(duckdb.Type.BOOLEAN));
      duckdb.scalar_function_set_bind(scalarFunction, (info) => {
        const context = duckdb.scalar_function_get_client_context(info);
        const entry = lookUpTable(must(duckdb.client_context_get_catalog(context, "memory")), context);
        expectEntryReads(entry);
        entries.push(entry);
      });
      duckdb.scalar_function_set_function(scalarFunction, () => {});
      duckdb.register_scalar_function(connection, scalarFunction);
      duckdb.destroy_scalar_function_sync(scalarFunction);
      await duckdb.query(connection, "SELECT lookup() WHERE false");
      expect(entries).toHaveLength(1);
      expectEntryReads(entries[0]);
      duckdb.disconnect_sync(connection);
      expectEntryReads(entries[0]);
      duckdb.close_sync(db);
      expectEntryReads(entries[0]);
    });
  });
});
