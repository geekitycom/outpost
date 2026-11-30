/**
 * An interpreter for the Bases expression language over a vault's notes. It
 * walks the tree from `expression.ts`; nothing is ever handed to `eval` or
 * `Function`. A function, method, or field it does not support throws
 * {@link UnsupportedError}, so a caller can fail closed and say why.
 */
import type { Expr } from "./expression.js";
import type { Note } from "./notes.js";

/** A link to a vault file, as `[[target|display]]` or `link(target)` writes it. */
export class Link {
  constructor(
    readonly target: string,
    readonly display?: string,
  ) {}
}

/** A file value: `file`, `link.asFile()`, or `this.file`. */
export class FileRef {
  constructor(readonly note: Note) {}
}

/** `this`: a file whose bare members are its properties, plus `.file`. */
export class ThisRef {
  constructor(readonly note: Note) {}
}

/** A span of time in milliseconds: date minus date, or `duration("1d")`. */
export class Duration {
  constructor(readonly ms: number) {}
}

export type Value =
  | null
  | string
  | number
  | boolean
  | Date
  | Duration
  | Link
  | FileRef
  | ThisRef
  | Value[]
  | { [key: string]: Value };

/** The expression uses a function, method, or field this server lacks. */
export class UnsupportedError extends Error {}

/** The expression went wrong for this row: a type mismatch, a bad argument. */
export class EvaluationError extends Error {}

/** Everything an expression can see while it is evaluated for one row. */
export interface Scope {
  row: Note;
  this: Note;
  /** Resolve a link target written in `from` to a vault note, if one matches. */
  resolve: (target: string, from: Note) => Note | undefined;
  /** A formula's value for the current row, by name. */
  formula: (name: string) => Value;
  now: Date;
  /** `value`, `index`, `acc` inside list `filter`/`map`/`reduce`. */
  locals?: Record<string, Value>;
}

export function evaluate(expr: Expr, scope: Scope): Value {
  switch (expr.kind) {
    case "literal":
      return expr.value;
    case "list":
      return expr.items.map((item) => evaluate(item, scope));
    case "name":
      return nameValue(expr.name, scope);
    case "member":
      if (isFormulaNamespace(expr.object, scope)) return scope.formula(expr.property);
      return member(evaluate(expr.object, scope), expr.property);
    case "index": {
      const index = evaluate(expr.index, scope);
      if (isFormulaNamespace(expr.object, scope) && typeof index === "string") return scope.formula(index);
      const object = evaluate(expr.object, scope);
      if (Array.isArray(object) && typeof index === "number") return object.at(index) ?? null;
      if (typeof index === "string") return member(object, index);
      return null;
    }
    case "call":
      return call(expr, scope);
    case "unary": {
      const value = evaluate(expr.operand, scope);
      if (expr.op === "!") return !truthy(value);
      if (typeof value !== "number") throw new EvaluationError("Cannot negate a non-number");
      return -value;
    }
    case "binary":
      return binary(expr, scope);
  }
}

function isFormulaNamespace(expr: Expr, scope: Scope): boolean {
  return expr.kind === "name" && expr.name === "formula" && !Object.hasOwn(scope.locals ?? {}, "formula");
}

/** JavaScript truthiness, the rule a filter statement's result follows. */
export function truthy(value: Value): boolean {
  if (value instanceof Duration) return value.ms !== 0;
  return Boolean(value);
}

function nameValue(name: string, scope: Scope): Value {
  if (scope.locals && Object.hasOwn(scope.locals, name)) return scope.locals[name]!;
  switch (name) {
    case "file":
      return new FileRef(scope.row);
    case "note":
      return propertiesOf(scope.row);
    case "this":
      return new ThisRef(scope.this);
    case "formula":
      throw new EvaluationError("formula needs a name: formula.x");
    default:
      return property(scope.row, name);
  }
}

/** A front matter value as a Bases value: `"[[X]]"` strings become links. */
export function fromYaml(value: unknown): Value {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    const m = /^\s*\[\[([^[\]|]+?)(?:\|([^[\]]*))?\]\]\s*$/.exec(value);
    return m ? new Link(m[1]!.trim(), m[2]?.trim() || undefined) : value;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Date) return value;
  if (Array.isArray(value)) {
    // YAML reads an unquoted [[X]] as a list holding a list holding "X".
    if (value.length === 1 && Array.isArray(value[0]) && value[0].length === 1 && typeof value[0][0] === "string") {
      return new Link(value[0][0]);
    }
    return value.map(fromYaml);
  }
  if (typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fromYaml(v)]));
  }
  return null;
}

/** A front matter property by name; only the note's own keys count. */
export function property(note: Note, name: string): Value {
  return Object.hasOwn(note.properties, name) ? fromYaml(note.properties[name]) : null;
}

function propertiesOf(note: Note): { [key: string]: Value } {
  return fromYaml(note.properties) as { [key: string]: Value };
}

function member(object: Value, name: string): Value {
  if (object instanceof ThisRef) {
    if (name === "file") return new FileRef(object.note);
    return property(object.note, name);
  }
  if (object instanceof FileRef) return fileField(object.note, name);
  if (object instanceof Date) return dateField(object, name);
  if (object instanceof Duration) return durationField(object, name);
  if (typeof object === "string" || Array.isArray(object)) {
    if (name === "length") return object.length;
    return null;
  }
  if (object instanceof Link || object === null) return null;
  if (typeof object === "object") return Object.hasOwn(object, name) ? object[name]! : null;
  return null;
}

function fileField(note: Note, name: string): Value {
  switch (name) {
    case "name":
      return note.name;
    case "basename":
      return note.basename;
    case "path":
      return note.path;
    case "folder":
      return note.folder;
    case "ext":
      return note.ext;
    case "size":
      return note.size;
    case "ctime":
      return note.ctime;
    case "mtime":
      return note.mtime;
    case "tags":
      return [...note.tags];
    case "links":
      return note.links.map((target) => new Link(target));
    case "properties":
      return propertiesOf(note);
    case "file":
      return new FileRef(note);
    default:
      throw new UnsupportedError(`file.${name}`);
  }
}

function dateField(date: Date, name: string): Value {
  switch (name) {
    case "year":
      return date.getUTCFullYear();
    case "month":
      return date.getUTCMonth() + 1;
    case "day":
      return date.getUTCDate();
    case "hour":
      return date.getUTCHours();
    case "minute":
      return date.getUTCMinutes();
    case "second":
      return date.getUTCSeconds();
    case "millisecond":
      return date.getUTCMilliseconds();
    default:
      return null;
  }
}

const DAY = 86_400_000;

/** Milliseconds per duration unit, with each unit's spellings. */
const UNITS: [RegExp, number][] = [
  [/^(?:y|years?)$/, 365 * DAY],
  [/^(?:M|months?)$/, 30 * DAY],
  [/^(?:w|weeks?)$/, 7 * DAY],
  [/^(?:d|days?)$/, DAY],
  [/^(?:h|hours?)$/, 3_600_000],
  [/^(?:m|minutes?)$/, 60_000],
  [/^(?:s|seconds?)$/, 1000],
];

function durationField(duration: Duration, name: string): Value {
  const per: Record<string, number> = {
    years: 365 * DAY,
    months: 30 * DAY,
    weeks: 7 * DAY,
    days: DAY,
    hours: 3_600_000,
    minutes: 60_000,
    seconds: 1000,
    milliseconds: 1,
  };
  return Object.hasOwn(per, name) ? duration.ms / per[name]! : null;
}

/**
 * Parse `"1d"`, `"2 weeks"`, or `"1M 4h"` into a {@link Duration}, or
 * `undefined` when the text is not one. `M` is months and `m` minutes.
 */
export function parseDuration(text: string): Duration | undefined {
  const parts = [...text.trim().matchAll(/(-?\d+(?:\.\d+)?)\s*([a-zA-Z]+)\s*/g)];
  if (parts.length === 0 || parts.map((p) => p[0]).join("").trim() !== text.trim()) return undefined;
  let ms = 0;
  for (const [, amount, unit] of parts) {
    const match = UNITS.find(([re]) => re.test(unit!.length > 1 ? unit!.toLowerCase() : unit!));
    if (!match) return undefined;
    ms += Number(amount) * match[1];
  }
  return new Duration(ms);
}

/**
 * Add a duration to a date. Years and months move the calendar, so
 * `date("2024-12-01") + "1M"` is January 1; smaller units add milliseconds.
 */
function addDuration(date: Date, text: string, sign: 1 | -1): Date | undefined {
  const parts = [...text.trim().matchAll(/(-?\d+(?:\.\d+)?)\s*([a-zA-Z]+)\s*/g)];
  if (parseDuration(text) === undefined) return undefined;
  const out = new Date(date.getTime());
  for (const [, amount, rawUnit] of parts) {
    const n = Number(amount) * sign;
    const unit = rawUnit!.length > 1 ? rawUnit!.toLowerCase() : rawUnit!;
    if (/^(?:y|years?)$/.test(unit)) out.setUTCFullYear(out.getUTCFullYear() + n);
    else if (/^(?:M|months?)$/.test(unit)) out.setUTCMonth(out.getUTCMonth() + n);
    else out.setTime(out.getTime() + n * parseDuration(`1${rawUnit}`)!.ms);
  }
  return out;
}

/**
 * A date from a value: a Date, or text as `YYYY-MM-DD`, `YYYY-MM-DD HH:mm:ss`,
 * or ISO 8601. Text without a zone is read as UTC.
 */
export function toDate(value: Value): Date | undefined {
  if (value instanceof Date) return value;
  if (typeof value !== "string") return undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(value.trim());
  if (!m) return undefined;
  if (m[8]) {
    const d = new Date(value.trim().replace(" ", "T"));
    return Number.isNaN(d.getTime()) ? undefined : d;
  }
  const d = new Date(
    Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0), Number((m[7] ?? "0").slice(0, 3).padEnd(3, "0"))),
  );
  return Number.isNaN(d.getTime()) ? undefined : d;
}

function binary(expr: Extract<Expr, { kind: "binary" }>, scope: Scope): Value {
  if (expr.op === "&&") {
    const left = evaluate(expr.left, scope);
    return truthy(left) ? evaluate(expr.right, scope) : left;
  }
  if (expr.op === "||") {
    const left = evaluate(expr.left, scope);
    return truthy(left) ? left : evaluate(expr.right, scope);
  }
  const left = evaluate(expr.left, scope);
  const right = evaluate(expr.right, scope);
  switch (expr.op) {
    case "==":
      return equals(left, right, scope);
    case "!=":
      return !equals(left, right, scope);
    case "<":
    case "<=":
    case ">":
    case ">=": {
      const c = compare(left, right);
      if (c === undefined) return false;
      return expr.op === "<" ? c < 0 : expr.op === "<=" ? c <= 0 : expr.op === ">" ? c > 0 : c >= 0;
    }
    case "+":
    case "-":
      return addOrSubtract(left, right, expr.op === "+" ? 1 : -1);
    case "*":
    case "/":
    case "%": {
      const l = left instanceof Duration ? left.ms : left;
      if (typeof l !== "number" || typeof right !== "number") {
        throw new EvaluationError(`"${expr.op}" needs numbers`);
      }
      const n = expr.op === "*" ? l * right : expr.op === "/" ? l / right : l % right;
      return left instanceof Duration ? new Duration(n) : n;
    }
  }
}

function addOrSubtract(left: Value, right: Value, sign: 1 | -1): Value {
  if (typeof left === "number" && typeof right === "number") return left + sign * right;
  const leftDate = left instanceof Date ? left : undefined;
  if (leftDate) {
    if (typeof right === "string") {
      const moved = addDuration(leftDate, right, sign);
      if (moved) return moved;
      if (sign === -1) {
        const other = toDate(right);
        if (other) return new Duration(leftDate.getTime() - other.getTime());
      }
      throw new EvaluationError(`"${right}" is not a duration`);
    }
    if (right instanceof Duration) return new Date(leftDate.getTime() + sign * right.ms);
    if (sign === -1) {
      const other = toDate(right);
      if (other) return new Duration(leftDate.getTime() - other.getTime());
    }
    throw new EvaluationError("Cannot add that to a date");
  }
  if (left instanceof Duration) {
    const other = right instanceof Duration ? right : typeof right === "string" ? parseDuration(right) : undefined;
    if (other) return new Duration(left.ms + sign * other.ms);
  }
  if (sign === 1 && (typeof left === "string" || typeof right === "string")) {
    return display(left) + display(right);
  }
  if (sign === -1 && typeof left === "string") {
    // A date-like property minus a date: Bases types such properties as dates.
    const date = toDate(left);
    if (date) return addOrSubtract(date, right, -1);
  }
  throw new EvaluationError(`Cannot ${sign === 1 ? "add" : "subtract"} those values`);
}

/** The vault path a value names when it stands for a file, if it does. */
function filePath(value: Value, scope: Scope): string | undefined {
  if (value instanceof FileRef || value instanceof ThisRef) return value.note.path;
  if (value instanceof Link) return scope.resolve(value.target, scope.row)?.path;
  return undefined;
}

function isFileLike(value: Value): value is Link | FileRef | ThisRef {
  return value instanceof Link || value instanceof FileRef || value instanceof ThisRef;
}

/**
 * Equality: by value for primitives and dates, item by item for lists, and
 * by the file they name for links and files. Two unresolved links are equal
 * when their targets match ignoring case.
 */
export function equals(a: Value, b: Value, scope: Scope): boolean {
  if (isFileLike(a) && isFileLike(b)) {
    const pa = filePath(a, scope);
    const pb = filePath(b, scope);
    if (pa !== undefined || pb !== undefined) return pa === pb;
    return a instanceof Link && b instanceof Link && a.target.toLowerCase() === b.target.toLowerCase();
  }
  if (isFileLike(a) || isFileLike(b)) return false;
  if (a instanceof Date || b instanceof Date) {
    const da = toDate(a);
    const db = toDate(b);
    return da !== undefined && db !== undefined && da.getTime() === db.getTime();
  }
  if (a instanceof Duration && b instanceof Duration) return a.ms === b.ms;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => equals(item, b[i]!, scope));
  }
  return a === b;
}

/** Text order for sorting: ignores case and accents, reads digit runs as numbers. */
export const TEXT_ORDER = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/**
 * Order two values of one kind: numbers, dates (text that reads as a date
 * counts), durations, strings, booleans. `undefined` when they do not compare.
 */
export function compare(a: Value, b: Value): number | undefined {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (a instanceof Date || b instanceof Date) {
    const da = toDate(a);
    const db = toDate(b);
    return da && db ? da.getTime() - db.getTime() : undefined;
  }
  if (a instanceof Duration || b instanceof Duration) {
    const ms = (v: Value) => (v instanceof Duration ? v.ms : typeof v === "string" ? parseDuration(v)?.ms : undefined);
    const ma = ms(a);
    const mb = ms(b);
    return ma !== undefined && mb !== undefined ? ma - mb : undefined;
  }
  if (typeof a === "string" && typeof b === "string") {
    return TEXT_ORDER.compare(a, b);
  }
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  return undefined;
}

/** A value as plain text, as `toString()` and string concatenation see it. */
export function display(value: Value): string {
  if (value === null) return "";
  if (value instanceof Date) return isoDate(value);
  if (value instanceof Duration) return formatDuration(value);
  if (value instanceof Link) return value.display ?? value.target;
  if (value instanceof FileRef || value instanceof ThisRef) return value.note.basename;
  if (Array.isArray(value)) return value.map(display).join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** `YYYY-MM-DD`, with ` HH:mm` when the time is not midnight UTC. */
export function isoDate(date: Date): string {
  const iso = date.toISOString();
  const time = iso.slice(11, 16);
  return time === "00:00" ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${time}`;
}

function formatDuration(duration: Duration): string {
  const days = Math.round(duration.ms / DAY);
  if (Math.abs(days) >= 1) return `${days} day${Math.abs(days) === 1 ? "" : "s"}`;
  const hours = Math.round(duration.ms / 3_600_000);
  return `${hours} hour${Math.abs(hours) === 1 ? "" : "s"}`;
}

function isEmpty(value: Value): boolean {
  if (value === null || value === "") return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "number") return Number.isNaN(value);
  if (typeof value === "object" && value.constructor === Object) return Object.keys(value).length === 0;
  return false;
}

function call(expr: Extract<Expr, { kind: "call" }>, scope: Scope): Value {
  const { callee, args } = expr;
  if (callee.kind === "name") return globalCall(callee.name, args, scope);
  if (callee.kind === "member") {
    if (callee.object.kind === "name" && callee.object.name === "formula") {
      throw new UnsupportedError(`formula.${callee.property}()`);
    }
    return method(evaluate(callee.object, scope), callee.property, args, scope);
  }
  throw new EvaluationError("That is not a function");
}

const GLOBALS = new Set([
  "if", "date", "now", "today", "number", "link", "list", "duration", "max", "min", "file", "not", "empty",
]);

/** The global functions this evaluator knows, for the docs and warnings. */
export const SUPPORTED_GLOBALS: readonly string[] = [...GLOBALS];

function globalCall(name: string, args: Expr[], scope: Scope): Value {
  if (!GLOBALS.has(name)) throw new UnsupportedError(`${name}()`);
  const arg = (i: number): Value => (args[i] === undefined ? null : evaluate(args[i]!, scope));
  switch (name) {
    case "if":
      return truthy(arg(0)) ? arg(1) : arg(2);
    case "now":
      return new Date(scope.now.getTime());
    case "today": {
      const d = new Date(scope.now.getTime());
      d.setUTCHours(0, 0, 0, 0);
      return d;
    }
    case "date": {
      const date = toDate(arg(0));
      if (!date) throw new EvaluationError("date() needs YYYY-MM-DD text");
      return date;
    }
    case "duration": {
      const value = arg(0);
      const duration = typeof value === "string" ? parseDuration(value) : undefined;
      if (!duration) throw new EvaluationError("duration() needs text like 1d");
      return duration;
    }
    case "number": {
      const value = arg(0);
      if (typeof value === "number") return value;
      if (typeof value === "boolean") return value ? 1 : 0;
      if (value instanceof Date) return value.getTime();
      if (value instanceof Duration) return value.ms;
      if (typeof value === "string" && value.trim() !== "" && !Number.isNaN(Number(value))) return Number(value);
      throw new EvaluationError("number() cannot read that value");
    }
    case "link": {
      const target = arg(0);
      const shown = args[1] === undefined ? undefined : display(arg(1));
      if (target instanceof FileRef || target instanceof ThisRef) return new Link(target.note.path, shown);
      if (target instanceof Link) return new Link(target.target, shown ?? target.display);
      if (typeof target !== "string") throw new EvaluationError("link() needs a path");
      const inner = /^\[\[([^[\]|]+)(?:\|[^[\]]*)?\]\]$/.exec(target.trim());
      return new Link(inner ? inner[1]!.trim() : target, shown);
    }
    case "list": {
      const value = arg(0);
      if (Array.isArray(value)) return value;
      return value === null ? [] : [value];
    }
    case "max":
    case "min": {
      const numbers = args.map((_, i) => arg(i)).filter((v): v is number => typeof v === "number");
      if (numbers.length === 0) return null;
      return name === "max" ? Math.max(...numbers) : Math.min(...numbers);
    }
    case "file": {
      const value = arg(0);
      if (value instanceof FileRef) return value;
      if (value instanceof ThisRef) return new FileRef(value.note);
      const target = value instanceof Link ? value.target : typeof value === "string" ? value : undefined;
      const note = target === undefined ? undefined : scope.resolve(target, scope.row);
      return note ? new FileRef(note) : null;
    }
    case "not":
      return !truthy(arg(0));
    case "empty":
      return isEmpty(arg(0));
  }
  throw new UnsupportedError(`${name}()`);
}

/** The methods this evaluator knows, by receiver type, for the docs. */
export const SUPPORTED_METHODS = {
  any: ["isEmpty", "isTruthy", "isType", "toString"],
  string: ["contains", "containsAll", "containsAny", "startsWith", "endsWith", "lower", "upper", "title", "trim", "replace", "split", "slice", "repeat", "reverse"],
  number: ["abs", "ceil", "floor", "round", "toFixed"],
  date: ["date", "format", "time"],
  list: ["contains", "containsAll", "containsAny", "join", "slice", "sort", "unique", "reverse", "flat", "filter", "map", "reduce"],
  link: ["asFile", "linksTo"],
  file: ["hasTag", "hasLink", "hasProperty", "inFolder", "asLink"],
  object: ["keys", "values"],
} as const;

function method(receiver: Value, name: string, args: Expr[], scope: Scope): Value {
  const arg = (i: number): Value => (args[i] === undefined ? null : evaluate(args[i]!, scope));
  const all = (): Value[] => args.map((_, i) => arg(i));

  switch (name) {
    case "isEmpty":
      return isEmpty(receiver);
    case "isTruthy":
      return truthy(receiver);
    case "toString":
      return display(receiver);
    case "isType":
      return typeName(receiver) === display(arg(0)).toLowerCase();
  }

  if (receiver instanceof ThisRef) return method(new FileRef(receiver.note), name, args, scope);
  if (receiver instanceof FileRef) return fileMethod(receiver.note, name, all(), scope);
  if (receiver instanceof Link) {
    if (name === "asFile") {
      const note = scope.resolve(receiver.target, scope.row);
      return note ? new FileRef(note) : null;
    }
    if (name === "linksTo") {
      const note = scope.resolve(receiver.target, scope.row);
      return note ? fileMethod(note, "hasLink", all(), scope) : false;
    }
    throw new UnsupportedError(`link.${name}()`);
  }
  if (typeof receiver === "string") return stringMethod(receiver, name, all());
  if (typeof receiver === "number") return numberMethod(receiver, name, all());
  if (receiver instanceof Date) return dateMethod(receiver, name, all());
  if (Array.isArray(receiver)) return listMethod(receiver, name, args, scope);
  if (receiver === null) {
    // A missing property: a test on it is false, as in Obsidian.
    if (/^(contains|containsAll|containsAny|startsWith|endsWith|hasTag|hasLink|hasProperty|inFolder)$/.test(name)) return false;
    return null;
  }
  if (receiver instanceof Duration) throw new UnsupportedError(`duration.${name}()`);
  if (typeof receiver === "object" && !(receiver instanceof Date)) {
    if (name === "keys") return Object.keys(receiver);
    if (name === "values") return Object.values(receiver);
  }
  throw new UnsupportedError(`${typeName(receiver)}.${name}()`);
}

function typeName(value: Value): string {
  if (value === null) return "null";
  if (value instanceof Date) return "date";
  if (value instanceof Duration) return "duration";
  if (value instanceof Link) return "link";
  if (value instanceof FileRef || value instanceof ThisRef) return "file";
  if (Array.isArray(value)) return "list";
  return typeof value;
}

function text(value: Value): string {
  if (typeof value !== "string") throw new EvaluationError("Expected text");
  return value;
}

function stringMethod(s: string, name: string, args: Value[]): Value {
  switch (name) {
    case "contains":
      return s.includes(text(args[0] ?? null));
    case "containsAll":
      return args.every((a) => s.includes(text(a)));
    case "containsAny":
      return args.some((a) => s.includes(text(a)));
    case "startsWith":
      return s.startsWith(text(args[0] ?? null));
    case "endsWith":
      return s.endsWith(text(args[0] ?? null));
    case "lower":
      return s.toLowerCase();
    case "upper":
      return s.toUpperCase();
    case "title":
      return s.replace(/\p{L}[^\s]*/gu, (w) => w[0]!.toUpperCase() + w.slice(1).toLowerCase());
    case "trim":
      return s.trim();
    case "replace":
      return s.replaceAll(text(args[0] ?? null), text(args[1] ?? null));
    case "split": {
      const parts = s.split(text(args[0] ?? null));
      return typeof args[1] === "number" ? parts.slice(0, args[1]) : parts;
    }
    case "slice":
      return s.slice(num(args[0]), args[1] === undefined || args[1] === null ? undefined : num(args[1]));
    case "repeat":
      return s.repeat(Math.max(0, num(args[0])));
    case "reverse":
      return [...s].reverse().join("");
  }
  throw new UnsupportedError(`string.${name}()`);
}

function num(value: Value | undefined): number {
  if (typeof value !== "number") throw new EvaluationError("Expected a number");
  return value;
}

function numberMethod(n: number, name: string, args: Value[]): Value {
  switch (name) {
    case "abs":
      return Math.abs(n);
    case "ceil":
      return Math.ceil(n);
    case "floor":
      return Math.floor(n);
    case "round": {
      const digits = typeof args[0] === "number" ? args[0] : 0;
      const factor = 10 ** digits;
      return Math.round(n * factor) / factor;
    }
    case "toFixed":
      return n.toFixed(Math.min(100, Math.max(0, num(args[0]))));
  }
  throw new UnsupportedError(`number.${name}()`);
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/**
 * Format a date with the common Moment.js tokens: `YYYY YY MMMM MMM MM M DD
 * D dddd ddd HH H hh h mm ss A a`, and `[literal]` text. Times are UTC.
 */
export function formatDate(date: Date, format: string): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const h12 = date.getUTCHours() % 12 || 12;
  const tokens: Record<string, string> = {
    YYYY: String(date.getUTCFullYear()),
    YY: String(date.getUTCFullYear()).slice(-2),
    MMMM: MONTHS[date.getUTCMonth()]!,
    MMM: MONTHS[date.getUTCMonth()]!.slice(0, 3),
    MM: pad(date.getUTCMonth() + 1),
    M: String(date.getUTCMonth() + 1),
    DD: pad(date.getUTCDate()),
    D: String(date.getUTCDate()),
    dddd: WEEKDAYS[date.getUTCDay()]!,
    ddd: WEEKDAYS[date.getUTCDay()]!.slice(0, 3),
    HH: pad(date.getUTCHours()),
    H: String(date.getUTCHours()),
    hh: pad(h12),
    h: String(h12),
    mm: pad(date.getUTCMinutes()),
    ss: pad(date.getUTCSeconds()),
    A: date.getUTCHours() < 12 ? "AM" : "PM",
    a: date.getUTCHours() < 12 ? "am" : "pm",
  };
  return format.replace(/\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd|HH|H|hh|h|mm|ss|A|a/g, (token, literal?: string) =>
    literal !== undefined ? literal : tokens[token]!,
  );
}

function dateMethod(date: Date, name: string, args: Value[]): Value {
  switch (name) {
    case "date": {
      const d = new Date(date.getTime());
      d.setUTCHours(0, 0, 0, 0);
      return d;
    }
    case "format":
      return formatDate(date, typeof args[0] === "string" ? args[0] : "YYYY-MM-DD");
    case "time":
      return formatDate(date, "HH:mm:ss");
  }
  throw new UnsupportedError(`date.${name}()`);
}

function listMethod(list: Value[], name: string, args: Expr[], scope: Scope): Value {
  const arg = (i: number): Value => (args[i] === undefined ? null : evaluate(args[i]!, scope));
  const has = (item: Value) => list.some((element) => equals(element, item, scope));
  const withLocals = (locals: Record<string, Value>): Scope => ({
    ...scope,
    locals: { ...scope.locals, ...locals },
  });
  switch (name) {
    case "contains":
      return has(arg(0));
    case "containsAll":
      return args.every((_, i) => has(arg(i)));
    case "containsAny":
      return args.some((_, i) => {
        const value = arg(i);
        // `list(x).containsAny(this.related)` passes a list: any of its items.
        return Array.isArray(value) ? value.some(has) : has(value);
      });
    case "join":
      return list.map(display).join(args[0] === undefined ? "," : display(arg(0)));
    case "slice": {
      const end = arg(1);
      return list.slice(num(arg(0)), end === null ? undefined : num(end));
    }
    case "sort":
      return [...list].sort((a, b) => compare(a, b) ?? 0);
    case "unique":
      return list.filter((item, i) => list.findIndex((other) => equals(other, item, scope)) === i);
    case "reverse":
      return [...list].reverse();
    case "flat":
      return list.flatMap((item) => (Array.isArray(item) ? item : [item]));
    case "filter":
      return list.filter((value, index) => truthy(evaluate(lambda(args), withLocals({ value, index }))));
    case "map":
      return list.map((value, index) => evaluate(lambda(args), withLocals({ value, index })));
    case "reduce": {
      let acc = arg(1);
      list.forEach((value, index) => {
        acc = evaluate(lambda(args), withLocals({ value, index, acc }));
      });
      return acc;
    }
  }
  throw new UnsupportedError(`list.${name}()`);
}

function lambda(args: Expr[]): Expr {
  if (args[0] === undefined) throw new EvaluationError("Expected an expression");
  return args[0];
}

function fileMethod(note: Note, name: string, args: Value[], scope: Scope): Value {
  switch (name) {
    case "hasTag":
      return args.some((arg) => {
        const tag = display(arg).replace(/^#/, "").toLowerCase();
        return note.tags.some((t) => {
          const own = t.toLowerCase();
          return own === tag || own.startsWith(`${tag}/`);
        });
      });
    case "hasLink": {
      const target = args[0] ?? null;
      const path =
        target instanceof FileRef || target instanceof ThisRef
          ? target.note.path
          : target instanceof Link
            ? scope.resolve(target.target, scope.row)?.path
            : typeof target === "string"
              ? scope.resolve(target, scope.row)?.path
              : undefined;
      if (path === undefined) return false;
      return note.links.some((link) => scope.resolve(link, note)?.path === path);
    }
    case "hasProperty":
      return Object.hasOwn(note.properties, display(args[0] ?? null));
    case "inFolder": {
      const folder = display(args[0] ?? null).replace(/^\/+|\/+$/g, "");
      if (folder === "") return true;
      const own = note.folder === "/" ? "" : note.folder;
      return own === folder || own.startsWith(`${folder}/`);
    }
    case "asLink":
      return new Link(note.path, args[0] === undefined ? undefined : display(args[0]));
  }
  throw new UnsupportedError(`file.${name}()`);
}
