// Derived from duckdb-node-neo v2.0.1-r.2 (https://github.com/duckdb/duckdb-node-neo).
// Copyright 2018-2025 Stichting DuckDB Foundation. MIT License; src/api/LICENSE holds the notice.

import duckdb from "../../src/bindings/index.ts";
import { must } from "../must.ts";
import { expect, suite, test } from "../vitest-shim.ts";
import { expectSurvives } from "./utils/expectSurvives";
import { withConnection } from "./utils/withConnection";

// Without the lookup by name the detach scenarios read freed memory, so they
// run in a child process, which checks each result itself.

const testTimeoutMs = 30000;

const notFound = (name: string) =>
  `Catalog "${name}" not found; it may have been detached, or no transaction is active`;

function lookUp(catalog: duckdb.Catalog, context: duckdb.ClientContext, name = "t") {
  return duckdb.catalog_get_entry(catalog, context, duckdb.CatalogEntryType.TABLE, "main", name);
}

function entryName(entry: duckdb.CatalogEntry | null) {
  return entry && duckdb.catalog_entry_get_name(entry);
}

async function inTransaction<T>(connection: duckdb.Connection, fn: () => T): Promise<T> {
  await duckdb.query(connection, "BEGIN TRANSACTION");
  try {
    return fn();
  } finally {
    await duckdb.query(connection, "ROLLBACK");
  }
}

suite("catalog lifetime", () => {
  suite("lookups after DETACH", () => {
    test(
      "throw, even after the freed memory is reused",
      async () => {
        await expectSurvives("catalogLifetime", "detached_then_reused");
      },
      testTimeoutMs,
    );
    test(
      "throw through another connection's client context",
      async () => {
        await expectSurvives("catalogLifetime", "detached_then_reused_other_context");
      },
      testTimeoutMs,
    );
  });

  test("look up entries in an attached catalog across transactions", async () => {
    await withConnection(async (connection) => {
      await duckdb.query(connection, "ATTACH ':memory:' AS other");
      await duckdb.query(connection, "CREATE TABLE other.main.t(i INTEGER)");
      const context = duckdb.connection_get_client_context(connection);
      const catalog = await inTransaction(connection, () => {
        const catalog = must(duckdb.client_context_get_catalog(context, "other"));
        expect(entryName(lookUp(catalog, context))).toBe("t");
        expect(lookUp(catalog, context, "missing")).toBeNull();
        return catalog;
      });
      await inTransaction(connection, () => {
        expect(entryName(lookUp(catalog, context))).toBe("t");
      });
    });
  });

  test("look up in the database attached under the same name now", async () => {
    await withConnection(async (connection) => {
      await duckdb.query(connection, "ATTACH ':memory:' AS other");
      await duckdb.query(connection, "CREATE TABLE other.main.first(i INTEGER)");
      const context = duckdb.connection_get_client_context(connection);
      const catalog = await inTransaction(connection, () => {
        const catalog = must(duckdb.client_context_get_catalog(context, "other"));
        expect(entryName(lookUp(catalog, context, "first"))).toBe("first");
        return catalog;
      });
      await duckdb.query(connection, "DETACH other");
      await inTransaction(connection, () => {
        expect(() => lookUp(catalog, context, "first")).toThrowError(notFound("other"));
      });
      await duckdb.query(connection, "ATTACH ':memory:' AS other");
      await duckdb.query(connection, "CREATE TABLE other.main.second(i INTEGER)");
      await inTransaction(connection, () => {
        expect(lookUp(catalog, context, "first")).toBeNull();
        expect(entryName(lookUp(catalog, context, "second"))).toBe("second");
      });
      expect(duckdb.catalog_get_type_name(catalog)).toBe("duckdb");
    });
  });

  test("look up through another connection's client context on the same instance", async () => {
    await withConnection(async (connection, db) => {
      await duckdb.query(connection, "ATTACH ':memory:' AS other");
      await duckdb.query(connection, "CREATE TABLE other.main.t(i INTEGER)");
      const second = await duckdb.connect(db);
      try {
        const catalog = await inTransaction(connection, () =>
          must(duckdb.client_context_get_catalog(duckdb.connection_get_client_context(connection), "other")),
        );
        const secondContext = duckdb.connection_get_client_context(second);
        await inTransaction(second, () => {
          expect(entryName(lookUp(catalog, secondContext))).toBe("t");
        });
        await duckdb.query(second, "DETACH other");
        await inTransaction(second, () => {
          expect(() => lookUp(catalog, secondContext)).toThrowError(notFound("other"));
        });
      } finally {
        duckdb.disconnect_sync(second);
      }
    });
  });

  test("resolve temp through the lookup's client context", async () => {
    await withConnection(async (connection, db) => {
      await duckdb.query(connection, "CREATE TEMP TABLE t(i INTEGER)");
      const second = await duckdb.connect(db);
      try {
        const context = duckdb.connection_get_client_context(connection);
        const catalog = await inTransaction(connection, () => {
          const catalog = must(duckdb.client_context_get_catalog(context, "temp"));
          expect(entryName(lookUp(catalog, context))).toBe("t");
          return catalog;
        });
        await inTransaction(second, () => {
          expect(lookUp(catalog, duckdb.connection_get_client_context(second))).toBeNull();
        });
        await inTransaction(connection, () => {
          expect(entryName(lookUp(catalog, context))).toBe("t");
        });
      } finally {
        duckdb.disconnect_sync(second);
      }
    });
  });

  test("keep the name as looked up, up to a null byte", async () => {
    await withConnection(async (connection) => {
      const context = duckdb.connection_get_client_context(connection);
      const catalog = await inTransaction(connection, () =>
        must(duckdb.client_context_get_catalog(context, "memory\0suffix")),
      );
      expect(() => lookUp(catalog, context)).toThrowError(notFound("memory"));
    });
  });

  test("throw when no transaction is active", async () => {
    await withConnection(async (connection) => {
      await duckdb.query(connection, "CREATE TABLE t(i INTEGER)");
      const context = duckdb.connection_get_client_context(connection);
      const catalog = await inTransaction(connection, () => must(duckdb.client_context_get_catalog(context, "memory")));
      expect(() => lookUp(catalog, context)).toThrowError(notFound("memory"));
    });
  });

  test("check the connection and the pairing before the catalog name", async () => {
    await withConnection(async (connection) => {
      await withConnection(async (otherInstanceConnection) => {
        await duckdb.query(connection, "ATTACH ':memory:' AS other");
        const context = duckdb.connection_get_client_context(connection);
        const catalog = await inTransaction(connection, () =>
          must(duckdb.client_context_get_catalog(context, "other")),
        );
        await duckdb.query(connection, "DETACH other");
        expect(() => lookUp(catalog, duckdb.connection_get_client_context(otherInstanceConnection))).toThrowError(
          "Catalog belongs to a different instance than the client context",
        );
        duckdb.disconnect_sync(connection);
        expect(() => lookUp(catalog, context)).toThrowError("Connection disconnected");
      });
    });
  });
});
