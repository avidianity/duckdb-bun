# Provenance of the API layer

The API layer in this directory, the bindings contract and the API and bindings suites are forked from the official DuckDB Node "Neo" monorepo.
They are ours since the fork ([ADR 0009](../../docs/adr/0009-the-api-layer-is-ours.md)): we edit them like any other code, and upstream is not re-vendored.

|                                 |                                                   |
| ------------------------------- | ------------------------------------------------- |
| Upstream repository             | https://github.com/duckdb/duckdb-node-neo         |
| Fork tag                        | `v2.0.0-r.1`                                      |
| Fork commit                     | `769e55196b7e68c953c72618adbce553d54b777d`        |
| `@duckdb/node-api` version      | `2.0.0-r.1`                                       |
| `@duckdb/node-bindings` version | `2.0.0-r.1` (DuckDB core v2.0.0)                  |
| License                         | MIT, Stichting DuckDB Foundation, see `./LICENSE` |

## File mapping

| Upstream path                                     | Here                              |
| ------------------------------------------------- | --------------------------------- |
| `api/src/`                                        | `src/api/`                        |
| `bindings/pkgs/@duckdb/node-bindings/duckdb.d.ts` | `src/bindings/node-bindings.d.ts` |
| `api/test/`, without `bench/`                     | `tests/api/`                      |
| `bindings/test/`                                  | `tests/bindings/`                 |
| `LICENSE`                                         | `src/api/LICENSE`                 |

## Changes at the fork

- Imports of `@duckdb/node-bindings` point at `src/bindings/index.ts`, and imports of `vitest` at `tests/vitest-shim.ts`, by relative path.
- `tests/bindings/worker_threads.test.ts` and `tests/bindings/fixtures/scalarFunctionExit.cjs` load `src/bindings/index.ts` by path instead of resolving the package name.
- Biome formatted and linted every file; non-null assertions in the suites became `must()` from `tests/must.ts`.
- Each file starts with a two-line DuckDB Foundation copyright notice that points at `./LICENSE`.
- Upstream's `tsconfig.json` files and the API suite's Vitest benchmarks were left out.

Later changes are in the Git history of these paths.

## Ported since the fork

From `v2.0.1-r.2`, with its tests:

- VARIANT and GEOMETRY values can be written, bound and appended (`src/api/vectors/encodeVariant.ts`, `VariantLogicalType.ts`).
- Infinite DATE, TIMESTAMP_S and TIMESTAMP_MS values print as `infinity` and `-infinity`, and VARCHAR values keep a leading U+FEFF.
- Values written to a vector can be read back, and slices share the storage and validity of their vector.
- The bindings check vector ranges, refuse handles whose callback, connection, database or statement is gone, and let work in flight finish (`src/bindings/runtime/vector-bounds.ts`, `connections.ts`, [ADR 0002](../../docs/adr/0002-handles-are-objects-freed-by-a-finalization-registry.md)).

Differences from `v2.0.1-r.2` kept on purpose:

- `DuckDBVector.create`, the public vector constructors, `DuckDBPreparedStatementCollection` and `get_data_from_pointer`, which upstream removed, stay, because removing them breaks the API.
- A prepared statement in flight holds its connection, so `disconnectSync` cannot fail it.
