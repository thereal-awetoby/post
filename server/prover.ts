// Runs Barretenberg, Aztec's program that makes the proofs. It is downloaded
// the first time, and so is the public setup data it works with.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

const VERSION = "6.1.0";
const RELEASES = "https://github.com/AztecProtocol/aztec-packages/releases/download";
/** The builds we know, with the SHA-256 of each. */
const BUILDS: Record<string, [string, string]> = {
  "linux-x64": [
    "amd64-linux",
    "6146d8a9fbe15f6b200397bddd29dde4dc154ae9736be7a4040fb0783ada5ceb",
  ],
  "linux-arm64": [
    "arm64-linux",
    "92cfa2d2b4143caf722e21ea60ecda27f1e3453177743d835fdddb7898739f78",
  ],
  "darwin-x64": [
    "amd64-darwin",
    "6c2eff9dc7b3e6bdbda3879aa821269fbb6cb1ba3356b0667fccb2f1a9af2b5b",
  ],
  "darwin-arm64": [
    "arm64-darwin",
    "ae98e57a3a8ad0623276325808a72771ad23afbf119c1725efbdeba9b1fa9a3d",
  ],
};
const PATIENCE = 180_000;

export class Prover {
  readonly #program: string;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(program: string) {
    this.#program = program;
  }

  /** Fails if there is no prover for this machine. */
  static async install(folder = "data"): Promise<Prover> {
    const program = join(folder, `bb-${VERSION}`);
    const there = await access(program).then(() => true, () => false);
    if (!there) await download(folder, program);
    await run(program, ["--version"]);
    return new Prover(program);
  }

  /** Proves one letter at a time, since each takes all the processors there are. */
  prove(witness: Uint8Array): Promise<Buffer> {
    const proof = this.#queue.then(() => this.#prove(witness));
    this.#queue = proof.catch(() => {});
    return proof;
  }

  async #prove(witness: Uint8Array): Promise<Buffer> {
    // The witness holds the whole email, so it can't stay on the disk.
    const folder = await mkdtemp(join(tmpdir(), "post-"));
    try {
      const path = join(folder, "witness.gz");
      await writeFile(path, witness, { mode: 0o600 });
      const files = { b: "circuit/letter.json", k: "circuit/letter.vk", w: path, o: folder };
      const options = Object.entries(files).flatMap(([name, value]) => [`-${name}`, value]);
      // "evm" is the kind of proof that hides everything but the public facts.
      await run(this.#program, ["prove", "-t", "evm", ...options], { timeout: PATIENCE });
      return await readFile(join(folder, "proof"));
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }
}

async function download(folder: string, program: string) {
  const build = BUILDS[`${process.platform}-${process.arch}`];
  if (!build) throw new Error(`no prover for ${process.platform} on ${process.arch}`);
  const [name, hash] = build;
  const response = await fetch(`${RELEASES}/v${VERSION}/barretenberg-${name}.tar.gz`);
  if (!response.ok) throw new Error(`the prover's download failed: ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  const found = createHash("sha256").update(archive).digest("hex");
  if (found !== hash) throw new Error("the prover's download isn't what it should be");

  await mkdir(folder, { recursive: true });
  const unpacked = await mkdtemp(join(folder, "download-"));
  try {
    await writeFile(join(unpacked, "bb.tar.gz"), archive);
    await run("tar", ["-xzf", "bb.tar.gz", "bb"], { cwd: unpacked });
    await rename(join(unpacked, "bb"), program);
  } finally {
    await rm(unpacked, { recursive: true, force: true });
  }
}
