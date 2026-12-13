import { type SqlDatabase, type SqlStatement } from "../../runtime/platform.ts";

const stmtCache = new WeakMap<SqlDatabase, Map<string, SqlStatement>>();

export function stmt(d: SqlDatabase, sql: string): SqlStatement {
  let map = stmtCache.get(d);
  if (!map) {
    map = new Map();
    stmtCache.set(d, map);
  }
  let s = map.get(sql);
  if (!s) {
    s = d.prepare(sql);
    map.set(sql, s);
  }
  return s;
}
