// `npm start`: serves the page, answers emails, and keeps the rounds going.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";
import { Keypair } from "@stellar/stellar-sdk";
import type { Deployment } from "./deploy.ts";
import { History } from "./history.ts";
import { lookUpKey } from "./keys.ts";
import { Limit, Refusal } from "./limit.ts";
import { Mailbox } from "./mailbox.ts";
import { dollars, type Message } from "./messages.ts";
import { Practice } from "./practice.ts";
import { Prover } from "./prover.ts";
import { Provider } from "./provider.ts";
import { Relay } from "./relay.ts";
import { Resend } from "./resend.ts";
import { Rounds } from "./rounds.ts";
import { allCodes, sealedIn, Sealer, toScVal } from "./seal.ts";
import { Stellar } from "./stellar.ts";
import { Store } from "./store.ts";
import { Tickets } from "./tickets.ts";

const PRACTICE_DOMAIN = "practice.test";
const TICK = 5_000;
const DAY = 24 * 60 * 60 * 1000;
const LARGEST_REQUEST = 1_000_000;
const PAGES: Record<string, string> = { "/": "/index.html", "/app": "/app.html" };
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

const QUICKLY = { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } };

const JSON_HEADERS = {
  "content-type": "application/json",
  "cache-control": "no-store",
  // Without this, nginx holds the lines back until there are more of them.
  "x-accel-buffering": "no",
};

const env = process.env;
const deployment: Deployment = JSON.parse(readFileSync("deployment.json", "utf8"));
const connect = (secret = "") =>
  new Stellar(deployment.rpc, deployment.passphrase, Keypair.fromSecret(secret));

const provider = Provider.restore(PRACTICE_DOMAIN, env.PRACTICE_KEY ?? "");
const store = new Store("data/owners.json");
const rounds = new Rounds(connect(env.BORROWER_SECRET), deployment, store);
const stellar = connect(env.OPERATOR_SECRET);
const sealer = new Sealer(
  stellar,
  deployment.contracts.mail,
  deployment.payTo,
  await Prover.install(),
  allCodes(Buffer.from(env.ACCOUNT_SECRET ?? "", "hex")),
);
const relay = new Relay(
  stellar,
  deployment,
  async (domain, selector) =>
    domain === PRACTICE_DOMAIN ? provider.key : lookUpKey(domain, selector),
  sealer,
  store,
  rounds,
);
const history = new History(stellar, deployment, rounds, "data/history.jsonl");
const nameOf = (account: string) => store.ownerOf(account) ?? account;
const practice = new Practice(provider, relay, deployment.payTo, (account) =>
  history.of(account, nameOf),
);
const tickets = new Tickets(env.ACCOUNT_SECRET ?? "");
const tries = new Limit(600, 600);
const looks = new Limit(3_000, 3_000);
/** Real email works once one of these is set up: our own domain, or a Gmail account. */
const resend = env.RESEND_API_KEY
  ? new Resend(env.RESEND_API_KEY, env.RESEND_WEBHOOK_SECRET ?? "", deployment.payTo)
  : null;
const mailbox = env.MAIL_PASSWORD ? new Mailbox(deployment.payTo, env.MAIL_PASSWORD) : null;
const mailer = resend ?? mailbox;

const complain = (error: unknown) => console.error(error);

const take = (raw: Buffer) =>
  relay
    .handle(raw)
    .then(({ messages, account }) => {
      if (account) tickets.take(raw, account);
      return deliver(messages);
    })
    .catch(complain);

async function deliver(messages: Message[]) {
  practice.deliver(messages.filter(({ to }) => practice.isOurs(to)));
  for (const message of messages.filter(({ to }) => !practice.isOurs(to))) {
    const key = message.account && tickets.keyOf(message.account);
    await mailer?.send({ ...message, key }).catch(complain);
  }
}

type Route = (request: IncomingMessage, url: URL, response: ServerResponse) => Promise<unknown>;

const routes: Record<string, Route> = {
  "GET /api/overview": async () => ({
    ...rounds.overview(),
    payTo: deployment.payTo,
    email: mailer !== null,
    contracts: deployment.contracts,
    daySeconds: deployment.daySeconds,
    roundSeconds: deployment.roundSeconds,
  }),

  "GET /api/practice": async (_, { searchParams: query }) =>
    practice.read(query.get("address") ?? "", Number(query.get("after"))),

  /**
   * Someone's own account. The page doesn't know which one it is until its ticket
   * came by email. Only owners see the names of others, and everyone else what
   * Stellar shows.
   */
  "POST /api/account": async (request) => {
    const { ticket, key, ...asked } = JSON.parse(await body(request));
    const own = tickets.accountOf(String(ticket));
    const id = own ?? String(asked.account);
    const account = await relay.look(id);
    const isOwner = own !== null || tickets.fits(id, String(key));
    const recent = history.of(id, isOwner ? nameOf : undefined);
    return { account: account && { ...account, recent }, key: own && tickets.keyOf(own) };
  },

  /** Answers with a line for each step as it happens. The last line is the mailbox. */
  "POST /api/practice": async (request, _, response) => {
    const { address, subject, after } = JSON.parse(await body(request));
    await practice.write(String(address), String(subject), (step) => {
      if (!response.headersSent) response.writeHead(200, JSON_HEADERS);
      response.write(`${JSON.stringify({ step })}\n`);
    });
    return practice.read(String(address), Number(after));
  },

  /** What is left of an email on Stellar, by its transaction. */
  "GET /api/letter": async (_, { searchParams: query }) => {
    const hash = query.get("hash") ?? "";
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Refusal("That isn't a transaction.");
    looks.count("anyone");
    const call = await stellar.callIn(hash);
    return { sealed: call && sealedIn(call) };
  },

  /** Asks the mail contract about a sealed letter, whatever became of it. */
  "POST /api/letter": async (request) => {
    tries.count("anyone");
    const text = await body(request);
    let letter: ReturnType<typeof toScVal>;
    try {
      letter = toScVal(JSON.parse(text));
    } catch {
      throw new Refusal("That isn't a sealed letter.");
    }
    return { refused: await relay.refusalOf(letter) };
  },

  /** Resend calls this when an email has arrived. */
  "POST /api/resend": async (request) => {
    const text = await body(request);
    if (!resend?.isAuthentic(request.headers, text)) throw new Refusal("Not from Resend.");
    const { type, data } = JSON.parse(text);
    // It gets its answer right away, because the work takes a few seconds.
    if (type === "email.received") {
      resend.original(data.email_id).then(take).catch(complain);
    }
    return {};
  },
};

await history.read().catch(complain);
rounds.resume(history.offers());

createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  const route = routes[`${request.method} ${url.pathname}`];
  try {
    if (route) json(response, 200, await route(request, url, response));
    else await file(request, response, url.pathname);
  } catch (error) {
    if (error instanceof Refusal) return json(response, 400, { error: error.message });
    console.error(error);
    json(response, 500, { error: "Something went wrong here. Please try again." });
  }
}).listen(env.PORT ?? 3000, () => console.log(`http://localhost:${env.PORT ?? 3000}`));

mailbox?.watch(take);

repeat(() => relay.checkIn(), DAY);
repeat(() => history.read(), TICK);
repeat(() => rounds.tick().then(deliver), TICK);

/** Does something again and again, with a pause after each time. */
async function repeat(task: () => Promise<unknown>, pause: number) {
  for (;;) {
    await task().catch(complain);
    await new Promise((resolve) => setTimeout(resolve, pause));
  }
}

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > LARGEST_REQUEST) throw new Refusal("That is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}

function json(response: ServerResponse, status: number, data: unknown) {
  if (!response.headersSent) response.writeHead(status, JSON_HEADERS);
  // The only big numbers we have are amounts of money.
  const amounts = (_: string, value: unknown) =>
    typeof value === "bigint" ? dollars(value) : value;
  response.end(JSON.stringify(data, amounts));
}

async function file(request: IncomingMessage, response: ServerResponse, path: string) {
  // `normalize` keeps "/../" from leaving the folder.
  const name = join("web", normalize(PAGES[path] ?? path));
  const content = await readFile(name).catch(() => null);
  if (!content) return json(response, 404, { error: "There is nothing here." });

  const { "if-none-match": known = "", "accept-encoding": encodings = "" } = request.headers;
  const version = `"${createHash("sha256").update(content).digest("base64url")}"`;
  const lasting = /^\/(art|font)\//.test(path);
  const headers = {
    "cache-control": lasting ? "public, max-age=86400, stale-while-revalidate=604800" : "no-cache",
    "content-security-policy": "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
    etag: version,
    "referrer-policy": "no-referrer",
    vary: "accept-encoding",
    "x-content-type-options": "nosniff",
  };
  if (known.includes(version)) {
    response.writeHead(304, headers).end();
    return;
  }
  // Pictures and fonts are as small as they get.
  const shrinks = !lasting && /\bbr\b/.test(String(encodings));
  response.writeHead(200, {
    ...headers,
    "content-type": TYPES[extname(name)] ?? "application/octet-stream",
    ...(shrinks && { "content-encoding": "br" }),
  });
  response.end(shrinks ? brotliCompressSync(content, QUICKLY) : content);
}
