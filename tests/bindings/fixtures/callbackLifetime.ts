// Derived from duckdb-node-neo v2.0.1-r.2 (https://github.com/duckdb/duckdb-node-neo).
// Copyright 2018-2025 Stichting DuckDB Foundation. MIT License; src/api/LICENSE holds the notice.

// Keeps the info objects, data chunks and vectors passed to function callbacks
// past the callback, then uses them. Without the guards these read freed memory, which can crash the
// process.

import duckdb from "../../../src/bindings/index.ts";
import { must } from "../../must.ts";
import { collect, expectEqual, expectThrows, messageOf, runScenario } from "./support.ts";

const infoEnded = "Callback info used after its callback returned";
const chunkEnded = "Data chunk used after its callback returned";
const vectorEnded = "Vector used after its callback returned";

type Kept = { label: string; calls: Record<string, () => unknown> }[];

// Each kept entry has a label and the calls to try on its object once the
// callback has returned.
function expectAllThrow(kept: Kept, message: string) {
  for (const { label, calls } of kept) {
    for (const [name, call] of Object.entries(calls)) {
      expectThrows(`${label} ${name}`, call, message);
    }
  }
}

function expectLabels(kept: Kept, labels: string) {
  expectEqual("kept", [...new Set(kept.map(({ label }) => label))].join(), labels);
}

const bigint = duckdb.create_logical_type(duckdb.Type.BIGINT);
const bigintList = duckdb.create_list_type(bigint);
const bigintStruct = duckdb.create_struct_type([bigint], ["x"]);
const bigintArray = duckdb.create_array_type(bigint, 2);

function chunkCalls(chunk: duckdb.DataChunk) {
  return {
    size: () => duckdb.data_chunk_get_size(chunk),
    set_size: () => duckdb.data_chunk_set_size(chunk, 0),
    column_count: () => duckdb.data_chunk_get_column_count(chunk),
    vector: () => duckdb.data_chunk_get_vector(chunk, 0),
  };
}

function vectorCalls(vector: duckdb.Vector) {
  return {
    data: () => duckdb.vector_get_data(vector, 8),
    validity: () => duckdb.vector_get_validity(vector, 8),
    column_type: () => duckdb.vector_get_column_type(vector),
    copy_data: () => duckdb.copy_data_to_vector(vector, 0, new ArrayBuffer(8), 0, 8),
  };
}

function fillOutput(input: duckdb.DataChunk, output: duckdb.Vector) {
  const n = duckdb.data_chunk_get_size(input);
  duckdb.copy_data_to_vector(output, 0, new BigInt64Array(n).fill(1n).buffer, 0, 8 * n);
}

function registerScalar(
  connection: duckdb.Connection,
  name: string,
  callbacks: {
    bind?: duckdb.ScalarFunctionBindFunction;
    init?: duckdb.ScalarFunctionInitFunction;
    main: duckdb.ScalarFunctionMainFunction;
  },
) {
  const scalar_function = duckdb.create_scalar_function();
  duckdb.scalar_function_set_name(scalar_function, name);
  duckdb.scalar_function_add_parameter(scalar_function, bigint);
  duckdb.scalar_function_set_return_type(scalar_function, bigint);
  if (callbacks.bind) {
    duckdb.scalar_function_set_bind(scalar_function, callbacks.bind);
  }
  if (callbacks.init) {
    duckdb.scalar_function_set_init(scalar_function, callbacks.init);
  }
  duckdb.scalar_function_set_function(scalar_function, callbacks.main);
  duckdb.register_scalar_function(connection, scalar_function);
  duckdb.destroy_scalar_function_sync(scalar_function);
}

function registerTable(
  connection: duckdb.Connection,
  name: string,
  callbacks: {
    bind: duckdb.TableFunctionBindFunction;
    init?: duckdb.TableFunctionInitFunction;
    local_init?: duckdb.TableFunctionInitFunction;
    main: duckdb.TableFunctionMainFunction;
  },
) {
  const table_function = duckdb.create_table_function();
  duckdb.table_function_set_name(table_function, name);
  duckdb.table_function_set_bind(table_function, callbacks.bind);
  duckdb.table_function_set_init(table_function, callbacks.init ?? (() => {}));
  if (callbacks.local_init) {
    duckdb.table_function_set_local_init(table_function, callbacks.local_init);
  }
  duckdb.table_function_set_function(table_function, callbacks.main);
  duckdb.register_table_function(connection, table_function);
  duckdb.destroy_table_function_sync(table_function);
}

async function withConnection(fn: (connection: duckdb.Connection) => Promise<void>) {
  const db = await duckdb.open();
  const connection = await duckdb.connect(db);
  await fn(connection);
  duckdb.disconnect_sync(connection);
  duckdb.close_sync(db);
}

async function expectQueryFails(connection: duckdb.Connection, sql: string, message: string) {
  try {
    await duckdb.query(connection, sql);
  } catch (e) {
    if (messageOf(e).includes(message)) {
      return;
    }
    throw new Error(`query failed with "${messageOf(e)}", expected "${message}"`);
  }
  throw new Error(`query succeeded, expected "${message}"`);
}

const scenarios = {
  async scalar_infos() {
    const kept: Kept = [];
    await withConnection(async (connection) => {
      registerScalar(connection, "keep_infos", {
        bind: (info) => {
          duckdb.scalar_function_bind_get_extra_info(info);
          kept.push({
            label: "scalar bind",
            calls: {
              extra_info: () => duckdb.scalar_function_bind_get_extra_info(info),
              client_context: () => duckdb.scalar_function_get_client_context(info),
              set_bind_data: () => duckdb.scalar_function_set_bind_data(info, {}),
              set_error: () => duckdb.scalar_function_bind_set_error(info, "late"),
            },
          });
        },
        init: (info) => {
          duckdb.scalar_function_init_get_extra_info(info);
          kept.push({
            label: "scalar init",
            calls: {
              extra_info: () => duckdb.scalar_function_init_get_extra_info(info),
              bind_data: () => duckdb.scalar_function_init_get_bind_data(info),
              client_context: () => duckdb.scalar_function_init_get_client_context(info),
              set_error: () => duckdb.scalar_function_init_set_error(info, "late"),
            },
          });
        },
        main: (info, input, output) => {
          duckdb.scalar_function_get_extra_info(info);
          kept.push({
            label: "scalar function",
            calls: {
              extra_info: () => duckdb.scalar_function_get_extra_info(info),
              bind_data: () => duckdb.scalar_function_get_bind_data(info),
              state: () => duckdb.scalar_function_get_state(info),
              set_error: () => duckdb.scalar_function_set_error(info, "late"),
            },
          });
          fillOutput(input, output);
        },
      });
      await duckdb.query(connection, "select keep_infos(1)");
    });
    expectLabels(kept, "scalar bind,scalar init,scalar function");
    await collect();
    expectAllThrow(kept, infoEnded);
  },

  async table_infos() {
    const kept: Kept = [];
    await withConnection(async (connection) => {
      registerTable(connection, "keep_infos", {
        bind: (info) => {
          duckdb.bind_add_result_column(info, "a", bigint);
          kept.push({
            label: "table bind",
            calls: {
              extra_info: () => duckdb.bind_get_extra_info(info),
              parameter_count: () => duckdb.bind_get_parameter_count(info),
              client_context: () => duckdb.table_function_get_client_context(info),
              add_result_column: () => duckdb.bind_add_result_column(info, "b", bigint),
              set_error: () => duckdb.bind_set_error(info, "late"),
            },
          });
        },
        init: (info) => {
          duckdb.init_get_column_count(info);
          kept.push({
            label: "table init",
            calls: {
              column_count: () => duckdb.init_get_column_count(info),
              bind_data: () => duckdb.init_get_bind_data(info),
              set_error: () => duckdb.init_set_error(info, "late"),
            },
          });
        },
        local_init: (info) => {
          duckdb.init_get_column_count(info);
          kept.push({
            label: "table local init",
            calls: {
              column_count: () => duckdb.init_get_column_count(info),
              extra_info: () => duckdb.init_get_extra_info(info),
            },
          });
        },
        main: (info, output) => {
          duckdb.function_get_bind_data(info);
          kept.push({
            label: "table function",
            calls: {
              bind_data: () => duckdb.function_get_bind_data(info),
              init_data: () => duckdb.function_get_init_data(info),
              local_init_data: () => duckdb.function_get_local_init_data(info),
              set_error: () => duckdb.function_set_error(info, "late"),
            },
          });
          duckdb.data_chunk_set_size(output, 0);
        },
      });
      await duckdb.query(connection, "select * from keep_infos()");
    });
    expectLabels(kept, "table bind,table init,table local init,table function");
    await collect();
    expectAllThrow(kept, infoEnded);
  },

  async scalar_chunk() {
    const kept: Kept = [];
    await withConnection(async (connection) => {
      registerScalar(connection, "keep_chunk", {
        main: (_info, input, output) => {
          const vector = duckdb.data_chunk_get_vector(input, 0);
          kept.push({ label: "scalar input chunk", calls: chunkCalls(input) });
          kept.push({ label: "scalar input vector", calls: vectorCalls(vector) });
          kept.push({ label: "scalar output vector", calls: vectorCalls(output) });
          fillOutput(input, output);
        },
      });
      await duckdb.query(connection, "select keep_chunk(1)");
    });
    expectLabels(kept, "scalar input chunk,scalar input vector,scalar output vector");
    await collect();
    for (const entry of kept) {
      expectAllThrow([entry], entry.label.endsWith("chunk") ? chunkEnded : vectorEnded);
    }
  },

  async table_chunk() {
    const kept: Kept = [];
    await withConnection(async (connection) => {
      let done = false;
      registerTable(connection, "keep_chunk", {
        bind: (info) => {
          duckdb.bind_add_result_column(info, "l", bigintList);
          duckdb.bind_add_result_column(info, "s", bigintStruct);
          duckdb.bind_add_result_column(info, "a", bigintArray);
        },
        main: (_info, output) => {
          if (done) {
            duckdb.data_chunk_set_size(output, 0);
            return;
          }
          done = true;
          const list = duckdb.data_chunk_get_vector(output, 0);
          const struct = duckdb.data_chunk_get_vector(output, 1);
          const array = duckdb.data_chunk_get_vector(output, 2);
          kept.push({ label: "table output chunk", calls: chunkCalls(output) });
          kept.push({
            label: "table list vector",
            calls: {
              ...vectorCalls(list),
              child: () => duckdb.list_vector_get_child(list),
              size: () => duckdb.list_vector_get_size(list),
              set_size: () => duckdb.list_vector_set_size(list, 0),
            },
          });
          kept.push({ label: "table list child vector", calls: vectorCalls(duckdb.list_vector_get_child(list)) });
          kept.push({
            label: "table struct vector",
            calls: {
              child: () => duckdb.struct_vector_get_child(struct, 0),
            },
          });
          kept.push({
            label: "table struct child vector",
            calls: vectorCalls(duckdb.struct_vector_get_child(struct, 0)),
          });
          kept.push({ label: "table array child vector", calls: vectorCalls(duckdb.array_vector_get_child(array)) });
          duckdb.vector_ensure_validity_writable(list);
          duckdb.vector_ensure_validity_writable(struct);
          duckdb.vector_ensure_validity_writable(array);
          for (const vector of [list, struct, array]) {
            const validity = duckdb.vector_get_validity(vector, 8);
            validity.fill(0);
            duckdb.copy_data_to_vector_validity(vector, 0, validity.buffer as ArrayBuffer, validity.byteOffset, 8);
          }
          duckdb.data_chunk_set_size(output, 1);
        },
      });
      await duckdb.query(connection, "select * from keep_chunk()");
    });
    expectLabels(
      kept,
      [
        "table output chunk",
        "table list vector",
        "table list child vector",
        "table struct vector",
        "table struct child vector",
        "table array child vector",
      ].join(),
    );
    await collect();
    for (const entry of kept) {
      expectAllThrow([entry], entry.label.endsWith("chunk") ? chunkEnded : vectorEnded);
    }
  },

  // Chunks and vectors created during a callback belong to the caller, and keep
  // working after it returns. So do buffers read from callback vectors, which
  // are copies.
  async created_in_callback() {
    const created: { chunk: duckdb.DataChunk; vector: duckdb.Vector; data: Uint8Array }[] = [];
    await withConnection(async (connection) => {
      registerScalar(connection, "create_in_callback", {
        main: (_info, input, output) => {
          const chunk = duckdb.create_data_chunk([bigint, bigintList]);
          const vector = duckdb.create_vector(bigintStruct, 4);
          const data = duckdb.vector_get_data(duckdb.data_chunk_get_vector(input, 0), 8);
          created.push({ chunk, vector, data });
          fillOutput(input, output);
        },
      });
      await duckdb.query(connection, "select create_in_callback(7)");
    });
    await collect();
    const { chunk, vector, data } = must(created[0]);
    duckdb.data_chunk_set_size(chunk, 1);
    expectEqual("chunk size", duckdb.data_chunk_get_size(chunk), 1);
    const list = duckdb.data_chunk_get_vector(chunk, 1);
    duckdb.list_vector_set_size(list, 1);
    duckdb.vector_get_data(duckdb.list_vector_get_child(list), 8);
    duckdb.vector_get_data(duckdb.struct_vector_get_child(vector, 0), 8);
    expectEqual("kept data", new BigInt64Array(data.buffer, data.byteOffset, 1)[0], 7n);
  },

  // The scope also ends when the callback throws.
  async thrown_callback_infos() {
    const kept: Kept = [];
    await withConnection(async (connection) => {
      registerTable(connection, "throw_in_bind", {
        bind: (info) => {
          kept.push({
            label: "table bind",
            calls: {
              parameter_count: () => duckdb.bind_get_parameter_count(info),
            },
          });
          throw new Error("bind threw");
        },
        main: () => {},
      });
      registerScalar(connection, "throw_in_function", {
        main: (info) => {
          kept.push({
            label: "scalar function",
            calls: {
              extra_info: () => duckdb.scalar_function_get_extra_info(info),
            },
          });
          throw new Error("function threw");
        },
      });
      await expectQueryFails(connection, "select * from throw_in_bind()", "bind threw");
      await expectQueryFails(connection, "select throw_in_function(1)", "function threw");
    });
    expectLabels(kept, "table bind,scalar function");
    await collect();
    expectAllThrow(kept, infoEnded);
  },
};

await runScenario(scenarios);
