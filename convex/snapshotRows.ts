// Snapshot rows checked once against today's schema (AUDIT 2026-12 F-15).
//
// A snapshot stores rows as they were when it was taken. The schema may have
// changed since: fields added (older rows lack them), removed (older rows
// still carry them) or retyped. Restore used to cast the rows and trust
// them, so a drifted row failed deep inside a patch or insert with a raw
// validator error (production shows "Server Error"). narrowSnapshotRows walks
// each table's own schema validator: fields the schema no longer has are
// dropped, anything else that doesn't fit is refused with a message naming
// the table and field, before restore changes anything.
import { ConvexError, type GenericValidator } from "convex/values";
import schema from "./schema";
import type { Doc, TableNames } from "./_generated/dataModel";
import type { SnapshotTable } from "./snapshots";

/** The schema table each snapshot table holds rows of. */
const SCHEMA_TABLE = {
  tournament: "tournaments",
  teams: "teams",
  players: "players",
  auctionRooms: "auctionRooms",
  liveBids: "liveBids",
  bids: "bids",
  auctionEvents: "auctionEvents",
  groupDraws: "groupDraws",
} as const satisfies Record<SnapshotTable, TableNames>;

export type SnapshotDoc<T extends SnapshotTable> = Doc<(typeof SCHEMA_TABLE)[T]>;

type Checked = { ok: true; value: unknown } | { ok: false; path: string; expected: string };

export const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof ArrayBuffer);

/**
 * Check value against a validator; objects come back without fields the
 * validator doesn't name. allowMissing lets this object (not nested ones)
 * lack required fields.
 */
function check(validator: GenericValidator, value: unknown, path: string, allowMissing = false): Checked {
  const fail = (expected: string): Checked => ({ ok: false, path, expected });
  const pass: Checked = { ok: true, value };
  switch (validator.kind) {
    case "id":
    case "string":
      return typeof value === "string" ? pass : fail("a string");
    case "float64":
      return typeof value === "number" ? pass : fail("a number");
    case "int64":
      return typeof value === "bigint" ? pass : fail("a bigint");
    case "boolean":
      return typeof value === "boolean" ? pass : fail("true or false");
    case "null":
      return value === null ? pass : fail("null");
    case "bytes":
      return value instanceof ArrayBuffer ? pass : fail("bytes");
    case "literal":
      return value === validator.value ? pass : fail(JSON.stringify(validator.value));
    case "array": {
      if (!Array.isArray(value)) return fail("a list");
      const out: unknown[] = [];
      for (const [i, item] of value.entries()) {
        const res = check(validator.element, item, `${path}[${i}]`);
        if (!res.ok) return res;
        out.push(res.value);
      }
      return { ok: true, value: out };
    }
    case "record": {
      if (!isPlainObject(value)) return fail("an object");
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) {
        const res = check(validator.value, item, `${path}.${key}`);
        if (!res.ok) return res;
        out[key] = res.value;
      }
      return { ok: true, value: out };
    }
    case "object": {
      if (!isPlainObject(value)) return fail("an object");
      const out: Record<string, unknown> = {};
      for (const [field, fieldValidator] of Object.entries(validator.fields as Record<string, GenericValidator>)) {
        const fieldPath = path ? `${path}.${field}` : field;
        if (value[field] === undefined) {
          if (fieldValidator.isOptional === "optional" || allowMissing) continue;
          return { ok: false, path: fieldPath, expected: "a value (it's missing)" };
        }
        const res = check(fieldValidator, value[field], fieldPath);
        if (!res.ok) return res;
        out[field] = res.value;
      }
      return { ok: true, value: out };
    }
    case "union": {
      let firstFailure: Checked | null = null;
      for (const member of validator.members as GenericValidator[]) {
        const res = check(member, value, path, allowMissing);
        if (res.ok) return res;
        firstFailure ??= res;
      }
      // One reason is enough: the first member's is usually the closest.
      return firstFailure ?? fail("one of the allowed values");
    }
    default:
      // "any", and any kind this version doesn't know: taken as stored.
      return pass;
  }
}

/**
 * The rows of one snapshot table as today's documents. Throws a ConvexError
 * naming the table and field when a row no longer fits.
 *
 * allowMissing: for tables restore only patches a few fields of (the live row
 * keeps the rest), a row may lack a field made required since, as it always
 * could. The type still says Doc: read only the fields restore copies.
 */
export function narrowSnapshotRows<T extends SnapshotTable>(
  table: T,
  rows: ReadonlyArray<unknown>,
  { allowMissing = false }: { allowMissing?: boolean } = {},
): SnapshotDoc<T>[] {
  const validator = schema.tables[SCHEMA_TABLE[table]].validator as GenericValidator;
  return rows.map((row, i) => {
    const refuse = (path: string, expected: string): never => {
      throw new ConvexError(
        `This snapshot can't be restored: its ${table} data no longer matches the app (row ${i + 1}, ${path}: expected ${expected}).`,
      );
    };
    if (!isPlainObject(row) || typeof row._id !== "string") return refuse("_id", "a document id");
    const res = check(validator, row, "", allowMissing);
    if (!res.ok) return refuse(res.path || "row", res.expected);
    const system = typeof row._creationTime === "number" ? { _creationTime: row._creationTime } : {};
    return { _id: row._id, ...system, ...(res.value as object) } as SnapshotDoc<T>;
  });
}
