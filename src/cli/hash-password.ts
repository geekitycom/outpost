/**
 * Print an scrypt hash for an admin `passwordHash`. Reads the password from
 * the first line of stdin, prompting on stderr when stdin is a terminal.
 *
 *   pnpm hash-password
 *   docker exec -it outpost node dist/cli/hash-password.js
 */

import { createInterface } from "node:readline";
import { hashPassword, MIN_PASSWORD_LENGTH } from "../auth.js";

if (process.stdin.isTTY) process.stderr.write("Password: ");

const lines = createInterface({ input: process.stdin, terminal: false });
let password: string | undefined;
for await (const line of lines) {
  password = line;
  break;
}
lines.close();

if (password === undefined || password.length < MIN_PASSWORD_LENGTH) {
  process.stderr.write(
    `hash-password: the password must be at least ${MIN_PASSWORD_LENGTH} characters\n`,
  );
  process.exit(1);
}
process.stdout.write(`${await hashPassword(password)}\n`);
