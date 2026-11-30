/**
 * Run a parsed base over a vault's notes: filter, sort, limit, and group each
 * view's rows and work out its cells. The result is plain data, so the HTML
 * page, the raw Markdown, and a future `![[x.base]]` embed render the same
 * rows. A filter that cannot be evaluated drops the row (fail closed) and
 * leaves a one-line warning.
 */
import type { Base, Filter, Layout, SortKey } from "./base.js";
import {
  compare,
  display,
  evaluate,
  EvaluationError,
  FileRef,
  property,
  TEXT_ORDER,
  truthy,
  UnsupportedError,
  type Scope,
  type Value,
} from "./evaluate.js";
import { ExpressionSyntaxError, parseExpression, type Expr } from "./expression.js";
import type { Note } from "./notes.js";

export interface Column {
  id: string;
  label: string;
}

export interface Row {
  note: Note;
  /** One value per column; a `file.name` cell is the row's file. */
  cells: Value[];
  /** A cards view's image property value; `null` when it has none. */
  image: Value;
}

export interface Group {
  /** The grouped value as text; `undefined` without `groupBy`. */
  label: string | undefined;
  rows: Row[];
}

export interface ViewResult {
  name: string;
  /** The view type as written. */
  type: string;
  /** How to draw the view; without one, as a table. */
  layout: Layout | undefined;
  columns: Column[];
  groups: Group[];
}

export interface BaseResult {
  views: ViewResult[];
  /** One line per distinct problem, in the order first met. */
  warnings: string[];
}

export interface QueryInput {
  /** Candidate rows: the vault's public notes. */
  notes: readonly Note[];
  /** `this`: the base file itself, or the note that embeds it. */
  thisNote: Note;
  /** Resolve a link target written in `from` to a note, if one matches. */
  resolve: (target: string, from: Note) => Note | undefined;
  now?: Date;
}

export function runBase(base: Base, input: QueryInput): BaseResult {
  const warnings = new Set<string>();
  const compiled = new Map<string, Expr | undefined>();
  const compile = (source: string): Expr | undefined => {
    if (!compiled.has(source)) {
      try {
        compiled.set(source, parseExpression(source));
      } catch (error) {
        if (!(error instanceof ExpressionSyntaxError)) throw error;
        warnings.add(`Could not read the expression ${JSON.stringify(source)}: ${error.message}.`);
        compiled.set(source, undefined);
      }
    }
    return compiled.get(source);
  };
  const now = input.now ?? new Date();

  /** A scope for one row, with that row's formulas memoized. */
  const scopeFor = (row: Note): Scope => {
    const values = new Map<string, Value>();
    const pending = new Set<string>();
    const scope: Scope = {
      row,
      this: input.thisNote,
      resolve: input.resolve,
      now,
      formula: (name) => {
        if (values.has(name)) return values.get(name)!;
        const source = base.formulas[name];
        if (source === undefined) throw new EvaluationError(`No formula named ${name}`);
        if (pending.has(name)) throw new EvaluationError(`Formula ${name} refers to itself`);
        const expr = compile(source);
        if (expr === undefined) throw new EvaluationError(`Formula ${name} cannot be read`);
        pending.add(name);
        try {
          const value = evaluate(expr, scope);
          values.set(name, value);
          return value;
        } finally {
          pending.delete(name);
        }
      },
    };
    return scope;
  };

  /** Throws when the filter cannot be decided; the caller drops the row. */
  const passes = (filter: Filter, scope: Scope): boolean => {
    switch (filter.kind) {
      case "expression": {
        const expr = compile(filter.source);
        if (expr === undefined) throw new EvaluationError("unreadable");
        return truthy(evaluate(expr, scope));
      }
      case "and":
        return filter.filters.every((f) => passes(f, scope));
      case "or":
        return filter.filters.some((f) => passes(f, scope));
      case "not":
        return !filter.filters.some((f) => passes(f, scope));
    }
  };

  const guarded = <T>(fallback: T, run: () => T): T => {
    try {
      return run();
    } catch (error) {
      if (error instanceof UnsupportedError) {
        warnings.add(`Unsupported: ${error.message}. Rows that need it are left out.`);
        return fallback;
      }
      if (error instanceof EvaluationError) return fallback;
      throw error;
    }
  };

  const scopes = new Map<Note, Scope>();
  const scopeOf = (note: Note) => {
    let scope = scopes.get(note);
    if (!scope) scopes.set(note, (scope = scopeFor(note)));
    return scope;
  };
  const cell = (id: string, note: Note): Value =>
    guarded<Value>(null, () => columnValue(id, scopeOf(note)));

  const baseRows = input.notes.filter(
    (note) => base.filters === undefined || guarded(false, () => passes(base.filters!, scopeOf(note))),
  );

  const views = base.views.map((view): ViewResult => {
    const notes = baseRows.filter(
      (note) => view.filters === undefined || guarded(false, () => passes(view.filters!, scopeOf(note))),
    );
    const keys: SortKey[] = [...(view.groupBy ? [view.groupBy] : []), ...view.sort];
    const sortValues = new Map(notes.map((note) => [note, keys.map((k) => cell(k.property, note))]));
    const ordered = [...notes].sort((a, b) => {
      const va = sortValues.get(a)!;
      const vb = sortValues.get(b)!;
      for (const [i, key] of keys.entries()) {
        const c = compareForSort(va[i]!, vb[i]!, key.descending);
        if (c !== 0) return c;
      }
      // As Obsidian orders rows with no sort, and breaks ties: by file name, A to Z.
      return TEXT_ORDER.compare(a.name, b.name) || TEXT_ORDER.compare(a.path, b.path);
    });
    const limited = view.limit === undefined ? ordered : ordered.slice(0, view.limit);

    const order = view.order.length > 0 ? view.order : ["file.name"];
    const columns = order.map((id) => ({ id, label: label(id, base.displayNames) }));
    const image = view.layout?.kind === "cards" ? view.layout.image : undefined;
    const rows = limited.map((note) => ({
      note,
      cells: order.map((id) => cell(id, note)),
      image: image === undefined ? null : cell(image, note),
    }));
    const result = { name: view.name, type: view.type, layout: view.layout, columns };

    if (!view.groupBy) return { ...result, groups: [{ label: undefined, rows }] };
    const groups: Group[] = [];
    for (const row of rows) {
      const value = sortValues.get(row.note)![0]!;
      const text = display(value);
      const last = groups.at(-1);
      if (last && last.label === text) last.rows.push(row);
      else groups.push({ label: text, rows: [row] });
    }
    return { ...result, groups };
  });

  return { views, warnings: [...warnings] };
}

/** Empty values sort last in either direction; others by {@link compare}. */
function compareForSort(a: Value, b: Value, descending: boolean): number {
  const emptyA = isBlank(a);
  const emptyB = isBlank(b);
  if (emptyA || emptyB) return Number(emptyA) - Number(emptyB);
  const c = compare(a, b) ?? TEXT_ORDER.compare(display(a), display(b));
  return descending ? -c : c;
}

function isBlank(value: Value): boolean {
  return value === null || value === "" || (Array.isArray(value) && value.length === 0);
}

/**
 * A column's value for a row. Ids name properties directly rather than as
 * expressions, so a property whose name has spaces still works.
 */
function columnValue(id: string, scope: Scope): Value {
  if (id === "file.name") return new FileRef(scope.row);
  if (id.startsWith("formula.")) return scope.formula(id.slice("formula.".length));
  if (id.startsWith("file.")) {
    return evaluate({ kind: "member", object: { kind: "name", name: "file" }, property: id.slice(5) }, scope);
  }
  const name = id.startsWith("note.") ? id.slice("note.".length) : id;
  return property(scope.row, name);
}

/** The header for a property id: its display name, else the id minus its namespace. */
function label(id: string, displayNames: Record<string, string>): string {
  const bare = id.startsWith("note.") ? id.slice(5) : id;
  const named = displayNames[id] ?? displayNames[bare] ?? displayNames[`note.${bare}`];
  if (named !== undefined) return named;
  if (id === "file.name") return "Name";
  const dot = id.indexOf(".");
  return /^(note|file|formula)\./.test(id) ? id.slice(dot + 1) : id;
}
