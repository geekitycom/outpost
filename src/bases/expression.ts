/**
 * The Bases expression language as a syntax tree, and a parser for it. The
 * language is a small JavaScript-like subset: literals, names, member access,
 * indexing, calls, unary `!`/`-`, and binary arithmetic, comparison, and
 * boolean operators. Parsing never evaluates anything; see `evaluate.ts`.
 */

export type Expr =
  | { kind: "literal"; value: string | number | boolean | null }
  | { kind: "list"; items: Expr[] }
  | { kind: "name"; name: string }
  | { kind: "member"; object: Expr; property: string }
  | { kind: "index"; object: Expr; index: Expr }
  | { kind: "call"; callee: Expr; args: Expr[] }
  | { kind: "unary"; op: "!" | "-"; operand: Expr }
  | { kind: "binary"; op: BinaryOp; left: Expr; right: Expr };

export type BinaryOp =
  | "||" | "&&"
  | "==" | "!="
  | "<" | "<=" | ">" | ">="
  | "+" | "-"
  | "*" | "/" | "%";

/** A syntax error, with the offset where parsing stopped. */
export class ExpressionSyntaxError extends Error {
  constructor(message: string, readonly offset: number) {
    super(message);
  }
}

type Token =
  | { type: "number"; value: number; at: number }
  | { type: "string"; value: string; at: number }
  | { type: "name"; value: string; at: number }
  | { type: "punct"; value: string; at: number }
  | { type: "end"; at: number };

/** Longest first, so `<=` is not read as `<` then `=`. */
const PUNCTUATION = [
  "===", "!==", "&&", "||", "==", "!=", "<=", ">=",
  "<", ">", "+", "-", "*", "/", "%", "!", "(", ")", "[", "]", ".", ",",
];

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r" };

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const c = source[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const at = i;
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(source[i + 1] ?? ""))) {
      const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(source.slice(i))!;
      tokens.push({ type: "number", value: Number(m[0]), at });
      i += m[0].length;
      continue;
    }
    if (c === '"' || c === "'") {
      let value = "";
      i++;
      while (i < source.length && source[i] !== c) {
        if (source[i] === "\\" && i + 1 < source.length) {
          const next = source[i + 1]!;
          value += ESCAPES[next] ?? next;
          i += 2;
        } else {
          value += source[i]!;
          i++;
        }
      }
      if (i >= source.length) throw new ExpressionSyntaxError("Unterminated string", at);
      i++;
      tokens.push({ type: "string", value, at });
      continue;
    }
    if (/[\p{L}_$]/u.test(c)) {
      const m = /^[\p{L}\p{N}_$]+/u.exec(source.slice(i))!;
      tokens.push({ type: "name", value: m[0], at });
      i += m[0].length;
      continue;
    }
    const punct = PUNCTUATION.find((p) => source.startsWith(p, i));
    if (punct === undefined) {
      throw new ExpressionSyntaxError(`Unexpected character "${c}"`, at);
    }
    // JavaScript's strict operators mean the same here: there is no coercion.
    tokens.push({ type: "punct", value: punct === "===" ? "==" : punct === "!==" ? "!=" : punct, at });
    i += punct.length;
  }
  tokens.push({ type: "end", at: source.length });
  return tokens;
}

/** Binding power per binary operator; higher binds tighter. */
const PRECEDENCE: Record<BinaryOp, number> = {
  "||": 1,
  "&&": 2,
  "==": 3, "!=": 3,
  "<": 4, "<=": 4, ">": 4, ">=": 4,
  "+": 5, "-": 5,
  "*": 6, "/": 6, "%": 6,
};

function isBinaryOp(value: string): value is BinaryOp {
  return Object.hasOwn(PRECEDENCE, value);
}

/** Parse one expression, or throw {@link ExpressionSyntaxError}. */
export function parseExpression(source: string): Expr {
  const tokens = tokenize(source);
  let pos = 0;
  const peek = () => tokens[pos]!;
  const next = () => tokens[pos++]!;
  const isPunct = (value: string) => {
    const t = peek();
    return t.type === "punct" && t.value === value;
  };
  const expect = (value: string) => {
    if (!isPunct(value)) {
      throw new ExpressionSyntaxError(`Expected "${value}"`, peek().at);
    }
    next();
  };

  const binary = (minPrecedence: number): Expr => {
    let left = unary();
    for (;;) {
      const t = peek();
      if (t.type !== "punct" || !isBinaryOp(t.value)) return left;
      const precedence = PRECEDENCE[t.value];
      if (precedence < minPrecedence) return left;
      next();
      const right = binary(precedence + 1);
      left = { kind: "binary", op: t.value, left, right };
    }
  };

  const unary = (): Expr => {
    if (isPunct("!") || isPunct("-")) {
      const op = (next() as { value: "!" | "-" }).value;
      return { kind: "unary", op, operand: unary() };
    }
    return postfix(primary());
  };

  const args = (close: string): Expr[] => {
    const list: Expr[] = [];
    if (isPunct(close)) {
      next();
      return list;
    }
    for (;;) {
      list.push(binary(1));
      if (isPunct(",")) {
        next();
        if (isPunct(close)) break; // trailing comma
        continue;
      }
      break;
    }
    expect(close);
    return list;
  };

  const postfix = (expr: Expr): Expr => {
    for (;;) {
      if (isPunct(".")) {
        next();
        const t = next();
        if (t.type !== "name") throw new ExpressionSyntaxError("Expected a name after \".\"", t.at);
        expr = { kind: "member", object: expr, property: t.value };
      } else if (isPunct("[")) {
        next();
        const index = binary(1);
        expect("]");
        expr = { kind: "index", object: expr, index };
      } else if (isPunct("(")) {
        next();
        expr = { kind: "call", callee: expr, args: args(")") };
      } else {
        return expr;
      }
    }
  };

  const primary = (): Expr => {
    const t = next();
    switch (t.type) {
      case "number":
      case "string":
        return { kind: "literal", value: t.value };
      case "name":
        if (t.value === "true" || t.value === "false") {
          return { kind: "literal", value: t.value === "true" };
        }
        if (t.value === "null") return { kind: "literal", value: null };
        return { kind: "name", name: t.value };
      case "punct":
        if (t.value === "(") {
          const inner = binary(1);
          expect(")");
          return inner;
        }
        if (t.value === "[") return { kind: "list", items: args("]") };
        throw new ExpressionSyntaxError(`Unexpected "${t.value}"`, t.at);
      case "end":
        throw new ExpressionSyntaxError("Unexpected end of expression", t.at);
    }
  };

  const expr = binary(1);
  if (peek().type !== "end") {
    throw new ExpressionSyntaxError("Unexpected text after expression", peek().at);
  }
  return expr;
}
