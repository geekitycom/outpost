/**
 * A `.base` file parsed into a typed model. Parsing checks shape only; the
 * expressions inside stay text until a query compiles them, so one bad
 * expression costs one filter, not the page.
 */
import { parseDocument } from "yaml";

/** A filter: one expression, or an `and`/`or`/`not` list of filters. */
export type Filter =
  | { kind: "expression"; source: string }
  | { kind: "and" | "or" | "not"; filters: Filter[] };

export interface SortKey {
  /** A property id: `note.x`, bare `x`, `file.name`, `formula.x`. */
  property: string;
  descending: boolean;
}

export interface View {
  /** As written; renderers fall back to a table for any type but `table`. */
  type: string;
  name: string;
  filters: Filter | undefined;
  /** Property ids, one column each. */
  order: string[];
  sort: SortKey[];
  limit: number | undefined;
  groupBy: SortKey | undefined;
}

export interface Base {
  filters: Filter | undefined;
  /** Formula name to expression source. */
  formulas: Record<string, string>;
  /** Property id to the header a view shows for it. */
  displayNames: Record<string, string>;
  views: View[];
}

/** The `.base` source is not YAML, or not shaped like a base. */
export class BaseSyntaxError extends Error {}

/**
 * Parse a `.base` file's YAML. Unknown keys are ignored. A file with no views
 * gets one table view of file names, which is what Obsidian shows.
 */
export function parseBase(source: string): Base {
  const doc = parseDocument(source);
  if (doc.errors.length > 0) throw new BaseSyntaxError(doc.errors[0]!.message.split("\n")[0]!.replace(/:$/, ""));
  const data: unknown = doc.toJS() ?? {};
  if (!isRecord(data)) throw new BaseSyntaxError("A base must be a YAML mapping");

  const views = data.views ?? [];
  if (!Array.isArray(views)) throw new BaseSyntaxError("views must be a list");
  const parsedViews = views.map((view, i) => parseView(view, i));

  return {
    filters: parseFilter(data.filters, "filters"),
    formulas: stringMap(data.formulas, "formulas"),
    displayNames: { ...displayKey(data.display), ...displayNames(data.properties) },
    views: parsedViews.length > 0 ? parsedViews : [defaultView()],
  };
}

function defaultView(): View {
  return { type: "table", name: "Table", filters: undefined, order: [], sort: [], limit: undefined, groupBy: undefined };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseView(value: unknown, index: number): View {
  if (!isRecord(value)) throw new BaseSyntaxError(`views[${index}] must be a mapping`);
  const where = `views[${index}]`;
  const order = value.order ?? [];
  if (!Array.isArray(order)) throw new BaseSyntaxError(`${where}.order must be a list`);
  const sort = value.sort ?? [];
  if (!Array.isArray(sort)) throw new BaseSyntaxError(`${where}.sort must be a list`);
  const limit = value.limit;
  return {
    type: typeof value.type === "string" ? value.type : "table",
    name: value.name === undefined || value.name === null ? `View ${index + 1}` : String(value.name),
    filters: parseFilter(value.filters, `${where}.filters`),
    order: order.map(String),
    sort: sort.map((key, i) => parseSortKey(key, `${where}.sort[${i}]`)),
    limit: typeof limit === "number" && limit > 0 ? Math.floor(limit) : undefined,
    groupBy: value.groupBy === undefined || value.groupBy === null ? undefined : parseSortKey(value.groupBy, `${where}.groupBy`),
  };
}

/** `{property, direction}`; some vaults write `column` for `property`. */
function parseSortKey(value: unknown, where: string): SortKey {
  if (typeof value === "string") return { property: value, descending: false };
  if (!isRecord(value)) throw new BaseSyntaxError(`${where} must be a mapping`);
  const property = value.property ?? value.column;
  if (typeof property !== "string") throw new BaseSyntaxError(`${where} needs a property`);
  return { property, descending: String(value.direction ?? "ASC").toUpperCase() === "DESC" };
}

/** A filter mapping, a string, or a bare list of filters (read as `and`). */
function parseFilter(value: unknown, where: string): Filter | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return { kind: "expression", source: value };
  if (typeof value === "number" || typeof value === "boolean") return { kind: "expression", source: String(value) };
  if (Array.isArray(value)) return { kind: "and", filters: list(value, where) };
  if (isRecord(value)) {
    const keys = Object.keys(value).filter((k) => k === "and" || k === "or" || k === "not");
    if (keys.length !== 1) throw new BaseSyntaxError(`${where} needs exactly one of and, or, not`);
    const kind = keys[0] as "and" | "or" | "not";
    const items = value[kind];
    if (!Array.isArray(items)) throw new BaseSyntaxError(`${where}.${kind} must be a list`);
    return { kind, filters: list(items, `${where}.${kind}`) };
  }
  throw new BaseSyntaxError(`${where} is not a filter`);
}

function list(items: unknown[], where: string): Filter[] {
  return items.map((item, i) => parseFilter(item, `${where}[${i}]`) ?? { kind: "expression", source: "false" });
}

function stringMap(value: unknown, where: string): Record<string, string> {
  if (value === undefined || value === null) return {};
  if (!isRecord(value)) throw new BaseSyntaxError(`${where} must be a mapping`);
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, String(v)]));
}

function displayNames(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const out: Record<string, string> = {};
  for (const [id, config] of Object.entries(value)) {
    if (isRecord(config) && config.displayName !== undefined && config.displayName !== null) {
      out[id] = String(config.displayName);
    }
  }
  return out;
}

/** The older `display: {id: label}` form, still found in real vaults. */
function displayKey(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => typeof v === "string").map(([k, v]) => [k, v as string]),
  );
}
