// `npm start`: serves the page, answers emails, and keeps the rounds going.

import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize } from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import type { Deployment } from "./deploy.ts";
import { lookUpKey } from "./keys.ts";
import { Limit, Refusal } from "./limit.ts";
import { Mailer } from "./mailer.ts";
import { dollars, type Message } from "./messages.ts";
import { Practice } from "./practice.ts";
import { Provider } from "./provider.ts";
import { Relay } from "./relay.ts";
import { Rounds } from "./rounds.ts";
import { Stellar } from "./stellar.ts";
import { Store } from "./store.ts";

const PRACTICE_DOMAIN = "practice.test";
const TICK = 5_000;
const LARGEST_EMAIL = 1_000_000;
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

const env = process.env;
const deployment: Deployment = JSON.parse(readFileSync("deployment.json", "utf8"));
const connect = (secret = "") =>
  new Stellar(deployment.rpc, deployment.passphrase, Keypair.fromSecret(secret));

const provider = Provider.restore(PRACTICE_DOMAIN, env.PRACTICE_KEY ?? "");
const store = new Store("data/owners.json");
const rounds = new Rounds(connect(env.BORROWER_SECRET), deployment, store);
const relay = new Relay(
  connect(env.OPERATOR_SECRET),
  deployment,
  async (domain, selector) =>
    domain === PRACTICE_DOMAIN ? provider.key : lookUpKey(domain, selector),
  store,
  rounds,
);
const practice = new Practice(provider, relay, deployment.payTo);
const handIns = new Limit(600, 600);
/** Real email works once both of these are set. */
const mailer =
  env.RESEND_API_KEY && env.RESEND_WEBHOOK_SECRET
    ? new Mailer(env.RESEND_API_KEY, env.RESEND_WEBHOOK_SECRET, deployment.payTo)
    : null;

async function deliver(messages: Message[]) {
  practice.deliver(messages.filter(({ to }) => practice.isOurs(to)));
  for (const message of messages.filter(({ to }) => !practice.isOurs(to))) {
    await mailer?.send(message).catch((error) => console.error(error));
  }
}

const routes: Record<string, (request: IncomingMessage, url: URL) => Promise<unknown>> = {
  "GET /api/overview": async () => ({
    ...rounds.overview(),
    payTo: deployment.payTo,
    email: mailer !== null,
    contracts: deployment.contracts,
    daySeconds: deployment.daySeconds,
    roundSeconds: deployment.roundSeconds,
  }),

  "GET /api/practice": async (_, url) => practice.read(url.searchParams.get("address") ?? ""),

  "POST /api/practice": async (request) => {
    const { address, subject } = JSON.parse(await body(request));
    await practice.write(String(address), String(subject));
    return practice.read(String(address));
  },

  /** A signed email, handed over by whoever has it. Answers go to its sender. */
  "POST /api/email": async (request) => {
    handIns.count("anyone");
    const raw = await bytes(request);
    const refused = await relay.refusalOf(raw);
    if (refused !== null) return { refused };
    const messages = await relay.handle(raw);
    if (!messages.length) throw new Refusal("We don't answer mail that nobody typed.");
    await deliver(messages);
    // The answer itself may hold a confirm code, which only the sender may see.
    return { subject: messages[0].subject.replace(/^Confirm .*/, "Check your email to confirm") };
  },

  "POST /api/resend": async (request) => {
    const text = await body(request);
    if (!mailer?.isAuthentic(request.headers, text)) throw new Refusal("Not from Resend.");
    const event = JSON.parse(text);
    if (event.type === "email.received") {
      // Answer right away; the work takes a few seconds.
      mailer
        .fetchRaw(event.data.email_id)
        .then((raw) => relay.handle(raw))
        .then(deliver)
        .catch((error) => console.error(error));
    }
    return {};
  },
};

createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  const route = routes[`${request.method} ${url.pathname}`];
  try {
    if (route) json(response, 200, await route(request, url));
    else await file(response, url.pathname);
  } catch (error) {
    if (error instanceof Refusal) return json(response, 400, { error: error.message });
    console.error(error);
    json(response, 500, { error: "Something went wrong here. Please try again." });
  }
}).listen(env.PORT ?? 3000, () => console.log(`http://localhost:${env.PORT ?? 3000}`));

for (;;) {
  await rounds
    .tick()
    .then(deliver)
    .catch((error) => console.error(error));
  await new Promise((resolve) => setTimeout(resolve, TICK));
}

async function bytes(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > LARGEST_EMAIL) throw new Refusal("That email is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function body(request: IncomingMessage) {
  return (await bytes(request)).toString();
}

function json(response: ServerResponse, status: number, data: unknown) {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  // The only big numbers we have are amounts of money.
  const amounts = (_: string, value: unknown) =>
    typeof value === "bigint" ? dollars(value) : value;
  response.end(JSON.stringify(data, amounts));
}

async function file(response: ServerResponse, path: string) {
  // `normalize` keeps "/../" from leaving the folder.
  const name = join("web", normalize(path === "/" ? "/index.html" : path));
  const content = await readFile(name).catch(() => null);
  if (!content) return json(response, 404, { error: "There is nothing here." });
  const lasting = /^\/(art|font)\//.test(path);
  response.writeHead(200, {
    "content-type": TYPES[extname(name)] ?? "application/octet-stream",
    "cache-control": lasting ? "public, max-age=86400" : "no-cache",
    "content-security-policy": "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
  });
  response.end(content);
}
