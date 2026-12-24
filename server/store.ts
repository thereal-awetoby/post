// The little that isn't on the ledger: which email address an account belongs
// to, so its owner can be told when money arrives. Losing it loses no money.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export class Store {
  readonly #path?: string;
  /** Account, to its owner's email address. */
  readonly #owners: Record<string, string> = {};

  /** Without a path, everything is forgotten when the program ends. */
  constructor(path?: string) {
    this.#path = path;
    if (!path) return;
    mkdirSync(dirname(path), { recursive: true });
    try {
      Object.assign(this.#owners, JSON.parse(readFileSync(path, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  ownerOf(account: string): string | undefined {
    return this.#owners[account];
  }

  accountOf(email: string): string | undefined {
    return Object.keys(this.#owners).find((account) => this.#owners[account] === email);
  }

  setOwner(account: string, email: string) {
    if (this.#owners[account] === email) return;
    this.#owners[account] = email;
    this.#save();
  }

  #save() {
    if (!this.#path) return;
    writeFileSync(`${this.#path}.new`, JSON.stringify(this.#owners));
    renameSync(`${this.#path}.new`, this.#path);
  }
}
