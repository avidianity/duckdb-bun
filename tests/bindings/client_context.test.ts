// Derived from duckdb-node-neo v2.0.0-r.1 (https://github.com/duckdb/duckdb-node-neo).
// Copyright 2018-2025 Stichting DuckDB Foundation. MIT License; src/api/LICENSE holds the notice.

import duckdb from "../../src/bindings/index.ts";
import { expect, suite, test } from "../vitest-shim.ts";
import { withConnection } from "./utils/withConnection";

suite("client_context", () => {
  test("connection_id", async () => {
    await withConnection(async (connection) => {
      const client_context = duckdb.connection_get_client_context(connection);
      expect(client_context).toBeDefined();
      const connection_id = duckdb.client_context_get_connection_id(client_context);
      expect(connection_id).toBeDefined();
    });
  });
  test("throws after disconnect", async () => {
    const db = await duckdb.open();
    try {
      const connection = await duckdb.connect(db);
      duckdb.disconnect_sync(connection);
      expect(() => duckdb.connection_get_client_context(connection)).toThrow(
        "Failed to get client context: connection disconnected",
      );
    } finally {
      duckdb.close_sync(db);
    }
  });
});
