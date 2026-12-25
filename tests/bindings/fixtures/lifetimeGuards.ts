// Derived from duckdb-node-neo v2.0.1-r.2 (https://github.com/duckdb/duckdb-node-neo).
// Copyright 2018-2025 Stichting DuckDB Foundation. MIT License; src/api/LICENSE holds the notice.

// Keeps client contexts past a disconnect or a close, or races connect against close. Without the guards these can crash the
// process.

import duckdb from "../../../src/bindings/index.ts";
import { collect, expectEqual, expectThrows, messageOf, runScenario } from "./support.ts";

function connectionId(connection: duckdb.Connection) {
  return duckdb.client_context_get_connection_id(duckdb.connection_get_client_context(connection));
}

// Every client context call must throw this.
function expectContextThrows(
  label: string,
  client_context: duckdb.ClientContext,
  catalog: duckdb.Catalog | null,
  message: string,
) {
  expectThrows(`${label} connection id`, () => duckdb.client_context_get_connection_id(client_context), message);
  expectThrows(`${label} catalog`, () => duckdb.client_context_get_catalog(client_context, "memory"), message);
  if (catalog) {
    expectThrows(
      `${label} catalog entry`,
      () => duckdb.catalog_get_entry(catalog, client_context, duckdb.CatalogEntryType.TABLE, "main", "missing"),
      message,
    );
  }
}

type Kept = { label: string; client_context: duckdb.ClientContext }[];

// Registers, through `connection`, a scalar function and a table function whose
// callbacks keep their client contexts.
function registerKeepingFunctions(connection: duckdb.Connection, kept: Kept) {
  const keep = (label: string, client_context: duckdb.ClientContext) => {
    kept.push({ label, client_context });
  };
  const bigint = duckdb.create_logical_type(duckdb.Type.BIGINT);

  const scalar_function = duckdb.create_scalar_function();
  duckdb.scalar_function_set_name(scalar_function, "keep_scalar");
  duckdb.scalar_function_set_return_type(scalar_function, bigint);
  duckdb.scalar_function_set_bind(scalar_function, (info) => {
    keep("scalar bind", duckdb.scalar_function_get_client_context(info));
  });
  duckdb.scalar_function_set_init(scalar_function, (info) => {
    keep("scalar init", duckdb.scalar_function_init_get_client_context(info));
  });
  duckdb.scalar_function_set_function(scalar_function, (_info, input, output) => {
    const n = duckdb.data_chunk_get_size(input);
    const data = duckdb.vector_get_data(output, 8 * n);
    new BigInt64Array(data.buffer, data.byteOffset, n).fill(1n);
  });
  duckdb.register_scalar_function(connection, scalar_function);
  duckdb.destroy_scalar_function_sync(scalar_function);

  const table_function = duckdb.create_table_function();
  duckdb.table_function_set_name(table_function, "keep_table");
  duckdb.table_function_set_bind(table_function, (info) => {
    keep("table bind", duckdb.table_function_get_client_context(info));
    duckdb.bind_add_result_column(info, "a", bigint);
  });
  duckdb.table_function_set_init(table_function, () => {});
  duckdb.table_function_set_function(table_function, (_info, output) => {
    duckdb.data_chunk_set_size(output, 0);
  });
  duckdb.register_table_function(connection, table_function);
  duckdb.destroy_table_function_sync(table_function);
}

const keepingQuery = "select keep_scalar(), (select count(*) from keep_table())";

const scenarios = {
  async connection_context_disconnected() {
    const db = await duckdb.open();
    const connection = await duckdb.connect(db);
    const client_context = duckdb.connection_get_client_context(connection);
    await duckdb.query(connection, "begin transaction");
    const catalog = duckdb.client_context_get_catalog(client_context, "memory");
    if (!catalog) {
      throw new Error("no catalog");
    }
    duckdb.disconnect_sync(connection);
    await collect();
    expectContextThrows("disconnected", client_context, catalog, "Connection disconnected");
    duckdb.close_sync(db);
    await collect();
    expectContextThrows("disconnected and closed", client_context, catalog, "Connection disconnected");
  },

  // Registered on one connection and run on another.
  async callback_contexts_disconnected() {
    const db = await duckdb.open();
    const registering = await duckdb.connect(db);
    const running = await duckdb.connect(db);
    const kept: Kept = [];
    registerKeepingFunctions(registering, kept);

    await duckdb.query(running, keepingQuery);
    expectEqual("kept contexts", kept.length, 3);
    const running_id = connectionId(running);
    for (const { label, client_context } of kept) {
      expectEqual(label, duckdb.client_context_get_connection_id(client_context), running_id);
    }

    duckdb.disconnect_sync(registering);
    await collect();
    for (const { label, client_context } of kept) {
      expectEqual(
        `${label} after the other disconnects`,
        duckdb.client_context_get_connection_id(client_context),
        running_id,
      );
    }

    duckdb.disconnect_sync(running);
    await collect();
    for (const { label, client_context } of kept) {
      expectContextThrows(label, client_context, null, "Connection disconnected");
    }
    duckdb.close_sync(db);
    await collect();
    for (const { label, client_context } of kept) {
      expectContextThrows(`${label} closed`, client_context, null, "Connection disconnected");
    }
  },

  async connect_during_close() {
    for (let i = 0; i < 50; i++) {
      const db = await duckdb.open();
      const connecting = duckdb.connect(db);
      duckdb.close_sync(db);
      try {
        await connecting;
      } catch (e) {
        if (messageOf(e) === "Failed to connect: instance closed") {
          continue;
        }
        throw e;
      }
      throw new Error("connected to a closed database");
    }
  },
};

await runScenario(scenarios);
