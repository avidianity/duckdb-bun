// Derived from duckdb-node-neo v2.0.1-r.2 (https://github.com/duckdb/duckdb-node-neo).
// Copyright 2018-2025 Stichting DuckDB Foundation. MIT License; src/api/LICENSE holds the notice.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import duckdb from "../../src/bindings/index.ts";
import { expect, suite, test } from "../vitest-shim.ts";
import { expectSurvives } from "./utils/expectSurvives";

// Without the guards these scenarios can crash the process, so they run in a
// child process, which checks each error itself.

const testTimeoutMs = 30000;

suite("lifetime guards", () => {
  test(
    "a client context throws once its connection disconnects",
    async () => {
      await expectSurvives("lifetimeGuards", "connection_context_disconnected");
    },
    testTimeoutMs,
  );
  test(
    "a callback client context throws once the connection running the query disconnects",
    async () => {
      await expectSurvives("lifetimeGuards", "callback_contexts_disconnected");
    },
    testTimeoutMs,
  );
  test(
    "closing while a connect is in flight fails the connect",
    async () => {
      await expectSurvives("lifetimeGuards", "connect_during_close");
    },
    testTimeoutMs,
  );
});

suite("closing while a connect is in flight", () => {
  test("still closes the database once the connect is done", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "duckdb-lifetime-guards-"));
    try {
      // The cache reuses an instance until all its handles close, and connection
      // ids count up within an instance, so a repeated id shows it was closed.
      const cache = duckdb.create_instance_cache();
      const db_path = path.join(dir, "deferred.db");
      const connectionId = async (db: duckdb.Database) => {
        const connection = await duckdb.connect(db);
        const id = duckdb.client_context_get_connection_id(duckdb.connection_get_client_context(connection));
        duckdb.disconnect_sync(connection);
        return id;
      };

      const db = await duckdb.get_or_create_from_cache(cache, db_path);
      const first_id = await connectionId(db);
      const connecting = duckdb.connect(db);
      duckdb.close_sync(db);
      await expect(connecting).rejects.toThrow("Failed to connect: instance closed");

      const reopened = await duckdb.get_or_create_from_cache(cache, db_path);
      try {
        expect(await connectionId(reopened)).toBe(first_id);
      } finally {
        duckdb.close_sync(reopened);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
