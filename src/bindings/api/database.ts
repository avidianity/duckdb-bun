// Instance cache, database, config, connection, client context and catalog
// functions of the @duckdb/node-bindings contract. Semantics and error text
// follow the official binding (bindings/src/duckdb_node_bindings.cpp and
// promise_workers.h at the fork tag).
import type { Pointer } from "bun:ffi";
import type {
  Catalog,
  CatalogEntry,
  CatalogEntryType,
  ClientContext,
  Config,
  ConfigFlag,
  Connection,
  Database,
  InstanceCache,
  QueryProgress,
  Value,
} from "../generated/contract.ts";
import {
  connectedContext,
  connectionClientContext,
  databaseOfContext,
  trackConnection,
} from "../runtime/connections.ts";
import { expectBoolean, expectString, integerFromNumber, uint32FromNumber } from "../runtime/convert.ts";
import { jobOut0, runJob } from "../runtime/dispatch.ts";
import { type Handle, handleOf, unwrap } from "../runtime/handle.ts";
import { borrow, own } from "../runtime/kinds.ts";
import { cstr, decode, readCString, slot, slotValue, structBuffer, utf8 } from "../runtime/marshal.ts";
import { duckdb, shim } from "../runtime/native.ts";
import { RingOp, record } from "../runtime/ring.ts";
import { callContext } from "../runtime/trace.ts";

/** The `duckdb_api` value the official binding sets on every config it creates. */
const DEFAULT_DUCKDB_API = "node-neo-bindings";

function asHandle<T>(handle: Handle): T {
  return handle as unknown as T;
}

function databaseFrom(job: Pointer): Database {
  return asHandle<Database>(own("database", jobOut0(job) as Pointer));
}

// --- instance cache and open ---------------------------------------------------------

export function create_instance_cache(): InstanceCache {
  return asHandle(own("instance cache", duckdb.duckdb_create_instance_cache() as Pointer));
}

// The official binding's async workers read the path before the handles.

export function get_or_create_from_cache(cache: InstanceCache, path?: string, config?: Config): Promise<Database> {
  const { bytes, length } = utf8(path === undefined ? "" : expectString(path));
  const cacheHandle = handleOf(cache, "instance cache");
  const configHandle = config === undefined ? undefined : handleOf(config, "config");
  const handles = configHandle ? [cacheHandle, configHandle] : [cacheHandle];
  return runJob(
    callContext("get_or_create_from_cache"),
    handles,
    () =>
      shim.dbs_job_get_or_create_from_cache(
        cacheHandle.ptr,
        bytes,
        length,
        path !== undefined,
        configHandle?.ptr ?? null,
      ) as Pointer | null,
    databaseFrom,
  );
}

export function open(path?: string, config?: Config): Promise<Database> {
  const { bytes, length } = utf8(path === undefined ? "" : expectString(path));
  const configHandle = config === undefined ? undefined : handleOf(config, "config");
  return runJob(
    callContext("open"),
    configHandle ? [configHandle] : [],
    () => shim.dbs_job_open(bytes, length, path !== undefined, configHandle?.ptr ?? null) as Pointer | null,
    databaseFrom,
  );
}

export function close_sync(database: Database): void {
  const handle = handleOf(database, "database");
  record(RingOp.close, handle.ptr);
  handle.requestDestroy();
}

export function library_version(): string {
  return readCString(duckdb.duckdb_library_version() as Pointer) ?? "";
}

// --- config -------------------------------------------------------------------------

export function create_config(): Config {
  const out = slot();
  if (duckdb.duckdb_create_config(out)) {
    duckdb.duckdb_destroy_config(out);
    throw new Error("Failed to create config");
  }
  const config = own("config", slotValue(out) as Pointer);
  if (duckdb.duckdb_set_config(config.ptr, cstr("duckdb_api"), cstr(DEFAULT_DUCKDB_API))) {
    throw new Error("Failed to set duckdb_api");
  }
  return asHandle(config);
}

export function config_count(): number {
  return Number(duckdb.duckdb_config_count());
}

export function get_config_flag(index: number): ConfigFlag {
  // Read as Number::Uint32Value, as the official binding does.
  const flag = uint32FromNumber(index);
  const name = slot();
  const description = slot();
  if (duckdb.duckdb_get_config_flag(flag, name, description)) throw new Error("Config option not found");
  return { name: readCString(slotValue(name)) ?? "", description: readCString(slotValue(description)) ?? "" };
}

export function set_config(config: Config, name: string, option: string): void {
  const ptr = unwrap(config, "config");
  if (duckdb.duckdb_set_config(ptr, cstr(expectString(name)), cstr(expectString(option)))) {
    throw new Error("Failed to set config");
  }
}

// --- connection ---------------------------------------------------------------------

export function connect(database: Database): Promise<Connection> {
  const handle = handleOf(database, "database");
  return runJob(
    callContext("connect"),
    [handle],
    () => shim.dbs_job_connect(handle.destroyRequested ? null : handle.ptr) as Pointer | null,
    (job) => {
      const connection = own("connection", jobOut0(job) as Pointer);
      if (handle.destroyRequested) {
        connection.requestDestroy();
        throw new Error("Failed to connect: instance closed");
      }
      trackConnection(connection, handle);
      return asHandle<Connection>(connection);
    },
  );
}

export function interrupt(connection: Connection): void {
  const ptr = unwrap(connection, "connection");
  record(RingOp.interrupt, ptr);
  duckdb.duckdb_interrupt(ptr);
}

export function query_progress(connection: Connection): QueryProgress {
  const out = structBuffer("query_progress_type");
  shim.dbs_query_progress(unwrap(connection, "connection"), out);
  return decode<QueryProgress>("query_progress_type", out);
}

export function disconnect_sync(connection: Connection): void {
  const handle = handleOf(connection, "connection");
  record(RingOp.disconnect, handle.ptr);
  handle.requestDestroy();
}

export function connection_get_client_context(connection: Connection): ClientContext {
  const handle = handleOf(connection, "connection");
  if (handle.destroyRequested) throw new Error("Failed to get client context: connection disconnected");
  return asHandle(connectionClientContext(handle));
}

export function client_context_get_connection_id(client_context: ClientContext): number {
  return Number(duckdb.duckdb_client_context_get_connection_id(connectedContext(client_context).ptr));
}

export function get_table_names(connection: Connection, query: string, qualified: boolean): Value {
  const ptr = unwrap(connection, "connection");
  const text = cstr(expectString(query));
  const value = duckdb.duckdb_get_table_names(ptr, text, expectBoolean(qualified)) as Pointer;
  return asHandle(own("value", value));
}

// --- catalog ------------------------------------------------------------------------

// DuckDB's catalog and catalog entry handles hold references that DETACH, DROP and
// ALTER free, so neither outlives the call that made it. A Catalog here is the
// catalog's name and type, looked up again for each entry, and a CatalogEntry is
// a copy of the entry's name and type.

interface CatalogFacts {
  readonly name: string;
  readonly typeName: string;
  readonly context: Handle;
}

const catalogs = new WeakMap<Handle, CatalogFacts>();
const entries = new WeakMap<Handle, { readonly name: string; readonly type: CatalogEntryType }>();

function catalogFacts(value: unknown): CatalogFacts {
  return catalogs.get(handleOf(value, "catalog")) as CatalogFacts;
}

function entryFacts(value: unknown): { readonly name: string; readonly type: CatalogEntryType } {
  return entries.get(handleOf(value, "catalog entry")) as { name: string; type: CatalogEntryType };
}

/** Refuses a client context of another database: a catalog is looked up by name in the context's own. */
function checkCatalogContext(catalog: CatalogFacts, context: Handle): void {
  if (context === catalog.context) return;
  const catalogDatabase = databaseOfContext(catalog.context);
  const database = databaseOfContext(context);
  if (!catalogDatabase || !database) {
    throw new Error("Catalog's instance is unknown; use the client context the catalog came from");
  }
  if (database !== catalogDatabase) {
    throw new Error("Catalog belongs to a different instance than the client context");
  }
}

/** DUCKDB_CATALOG_ENTRY_TYPE_DATABASE, the highest catalog entry type. */
const CATALOG_ENTRY_TYPE_DATABASE = 9;

/** Entry types the built-in duckdb catalog cannot look up, by duckdb_catalog_entry_type value. */
const UNSUPPORTED_DUCKDB_CATALOG_ENTRY_TYPES: Readonly<Record<number, string>> = {
  0: "INVALID",
  2: "SCHEMA",
  5: "PREPARED_STATEMENT",
  9: "DATABASE",
};

function lookUpCatalog(context: Handle, name: string): Pointer | null {
  return duckdb.duckdb_client_context_get_catalog(context.ptr, cstr(name)) as Pointer | null;
}

export function client_context_get_catalog(context: ClientContext, catalog_name: string): Catalog | null {
  const contextHandle = connectedContext(context);
  // DuckDB reads the name as a C string, so a later lookup must not see more of it than this one does.
  const name = expectString(catalog_name).split("\0", 1)[0] ?? "";
  const catalog = lookUpCatalog(contextHandle, name);
  if (catalog === null) return null;
  const typeName = readCString(duckdb.duckdb_catalog_get_type_name(catalog) as Pointer | null) ?? "";
  duckdb.duckdb_destroy_catalog(slot(catalog));
  const handle = borrow("catalog", null);
  catalogs.set(handle, { name, typeName, context: contextHandle });
  return asHandle(handle);
}

export function catalog_get_type_name(catalog: Catalog): string {
  return catalogFacts(catalog).typeName;
}

export function catalog_get_entry(
  catalog: Catalog,
  context: ClientContext,
  entry_type: CatalogEntryType,
  schema_name: string,
  entry_name: string,
): CatalogEntry | null {
  const facts = catalogFacts(catalog);
  const contextHandle = connectedContext(context);
  checkCatalogContext(facts, contextHandle);
  const type = integerFromNumber(entry_type, "uint32", "entry_type");
  if (type > CATALOG_ENTRY_TYPE_DATABASE) throw new RangeError("Invalid catalog entry type");
  const schema = expectString(schema_name);
  const name = expectString(entry_name);
  if (schema.includes("\0") || name.includes("\0")) {
    throw new Error("Catalog entry names must not contain null bytes");
  }
  const current = lookUpCatalog(contextHandle, facts.name);
  if (current === null) {
    throw new Error(`Catalog "${facts.name}" not found; it may have been detached, or no transaction is active`);
  }
  try {
    // Extension catalogs may support different lookup categories.
    const unsupported = UNSUPPORTED_DUCKDB_CATALOG_ENTRY_TYPES[type];
    if (unsupported && readCString(duckdb.duckdb_catalog_get_type_name(current) as Pointer | null) === "duckdb") {
      throw new Error(`Catalog entry type ${unsupported} is not supported by duckdb catalog lookups`);
    }
    const entry = duckdb.duckdb_catalog_get_entry(
      current,
      contextHandle.ptr,
      type,
      cstr(schema),
      cstr(name),
    ) as Pointer | null;
    if (entry === null) return null;
    const handle = borrow("catalog entry", null);
    entries.set(handle, {
      name: readCString(duckdb.duckdb_catalog_entry_get_name(entry) as Pointer | null) ?? "",
      type: duckdb.duckdb_catalog_entry_get_type(entry) as CatalogEntryType,
    });
    duckdb.duckdb_destroy_catalog_entry(slot(entry));
    return asHandle(handle);
  } finally {
    duckdb.duckdb_destroy_catalog(slot(current));
  }
}

export function catalog_entry_get_type(entry: CatalogEntry): CatalogEntryType {
  return entryFacts(entry).type;
}

export function catalog_entry_get_name(entry: CatalogEntry): string {
  return entryFacts(entry).name;
}
