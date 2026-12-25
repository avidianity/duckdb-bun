// Which database a connection was made through, and which connection a client
// context belongs to. DuckDB's client context wrapper points into the connection
// and dangles once it closes, so a client context keeps its connection alive and
// is refused once the connection is disconnected (the official binding's
// duckdb_connection_holder and duckdb_function_database_record, externals.h in
// duckdb-node-neo v2.0.1-r.2).
import type { Pointer } from "bun:ffi";
import { type Handle, handleOf } from "./handle.ts";
import { own } from "./kinds.ts";
import { slot, slotValue } from "./marshal.ts";
import { duckdb } from "./native.ts";

/** Connections made through one database, by connection id, which DuckDB never reuses within an instance. */
type Connections = Map<bigint, WeakRef<Handle>>;

const connectionsOf = new WeakMap<Handle, Connections>();
const databaseOf = new WeakMap<Handle, Handle>();
const connectionOf = new WeakMap<Handle, Handle>();

const collected = new FinalizationRegistry<{ connections: Connections; id: bigint }>(({ connections, id }) => {
  connections.delete(id);
});

function clientContextOf(connection: Pointer): Pointer | null {
  const out = slot();
  duckdb.duckdb_connection_get_client_context(connection, out);
  return slotValue(out);
}

function idOf(clientContext: Pointer): bigint {
  return BigInt(duckdb.duckdb_client_context_get_connection_id(clientContext));
}

/** Records `connection` as made through `database`. */
export function trackConnection(connection: Handle, database: Handle): void {
  const context = clientContextOf(connection.ptr as Pointer);
  if (context === null) {
    connection.requestDestroy();
    throw new Error("Failed to connect: failed to get client context");
  }
  const id = idOf(context);
  duckdb.duckdb_destroy_client_context(slot(context));
  let connections = connectionsOf.get(database);
  if (!connections) {
    connections = new Map();
    connectionsOf.set(database, connections);
  }
  connections.set(id, new WeakRef(connection));
  collected.register(connection, { connections, id });
  databaseOf.set(connection, database);
}

/** A client context of `connection`, which it keeps alive. */
export function connectionClientContext(connection: Handle): Handle {
  const pointer = clientContextOf(connection.ptr as Pointer);
  if (pointer === null) throw new Error("Failed to get client context");
  const context = own("client context", pointer);
  connectionOf.set(context, connection);
  return context;
}

/** The client context behind `value`, refused once its connection is disconnected. */
export function connectedContext(value: unknown): Handle {
  const context = handleOf(value, "client context");
  if (connectionOf.get(context)?.destroyRequested) throw new Error("Connection disconnected");
  return context;
}

/** The database a client context's connection was made through, if known. */
export function databaseOfContext(context: Handle): Handle | undefined {
  const connection = connectionOf.get(context);
  return connection && databaseOf.get(connection);
}

/**
 * The database a function is registered through, so that a callback's client
 * context can be matched to its connection. Connection ids are unique only
 * within an instance, so a function registered through two databases matches none.
 *
 * DuckDB keeps the function for as long as the database is open, so this holds
 * the database's connection table, never the database.
 */
export class FunctionDatabase {
  #connections: Connections | undefined;
  #ambiguous = false;

  record(connection: Handle): void {
    const database = databaseOf.get(connection);
    const connections = database && connectionsOf.get(database);
    if (this.#connections && this.#connections !== connections) this.#ambiguous = true;
    this.#connections = connections;
  }

  /** Wraps the client context a callback read with `read`. */
  callbackContext(read: (out: BigUint64Array) => void): Handle {
    const out = slot();
    read(out);
    const pointer = slotValue(out);
    if (pointer === null) throw new Error("Failed to get client context");
    const context = own("client context", pointer);
    const connection = this.#ambiguous ? undefined : this.#connections?.get(idOf(pointer))?.deref();
    if (connection) connectionOf.set(context, connection);
    return context;
  }
}
