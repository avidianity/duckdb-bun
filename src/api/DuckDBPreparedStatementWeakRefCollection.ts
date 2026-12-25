// Derived from duckdb-node-neo v2.0.0-r.1 (https://github.com/duckdb/duckdb-node-neo).
// Copyright 2018-2025 Stichting DuckDB Foundation. MIT License; src/api/LICENSE holds the notice.

import type { DuckDBPreparedStatement } from "./DuckDBPreparedStatement";
import type { DuckDBPreparedStatementCollection } from "./DuckDBPreparedStatementCollection";

export class DuckDBPreparedStatementWeakRefCollection implements DuckDBPreparedStatementCollection {
  preparedStatements: WeakRef<DuckDBPreparedStatement>[] = [];
  lastPruneTime: number = 0;
  private closed = false;
  /** Throws once the connection that owns the statements is disconnected. */
  public assertOpen() {
    if (this.closed) {
      throw new Error("Connection disconnected");
    }
  }
  /** Destroys `prepared` and throws if its connection disconnected while it was being prepared. */
  public add(prepared: DuckDBPreparedStatement) {
    if (this.closed) {
      prepared.destroySync();
    }
    this.assertOpen();
    const now = performance.now();
    if (now - this.lastPruneTime > 1000) {
      this.lastPruneTime = now;
      this.prune();
    }
    this.preparedStatements.push(new WeakRef(prepared));
  }
  public destroySync() {
    this.closed = true;
    for (const preparedRef of this.preparedStatements) {
      const prepared = preparedRef.deref();
      if (prepared) {
        prepared.destroySync();
      }
    }
    this.preparedStatements = [];
  }
  private prune() {
    this.preparedStatements = this.preparedStatements.filter((ref) => !!ref.deref());
  }
}
