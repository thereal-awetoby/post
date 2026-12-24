// An email, next to what became of it on Stellar. Everyone can see that part
// there, so here everyone can try to cheat with it.

import { $, button, clock, percent, tag } from "./dom.js";

/** Ways to cheat, each as what it does to a sealed letter. */
const TRICKS = {
  "Add a zero": ({ request, ...rest }) => ({ ...rest, request: request.with(2, request[2] * 10) }),
  "Change the sender": ({ name, ...rest }) => ({ ...rest, name: `00${name.slice(0, -2)}` }),
  "Use it twice": (letter) => letter,
};

/** In the order the contract goes through them, with the errors it gives. */
const CHECKS = [
  ["It was written less than a day ago", { 110: "It's more than a day old" }],
  ["The mail provider's key is a known one", { 107: "The contract doesn't know this key" }],
  [
    "A signed email to us asks for exactly this",
    { 112: "No signed email to us asks for this" },
  ],
  ["It hasn't been used before", { 111: "This email was used already" }],
];

const WHOLE = "/art/seal.webp";
const BROKEN = "/art/seal-broken.webp";
new Image().src = BROKEN;

/** The letter on the table. It stays as it was sent, whatever is tried with it. */
let genuine = null;
let empty = true;

/** Shows an email as it will be, until one was sent. */
export function preview(from, to, subject) {
  if (!empty) return;
  $("original").textContent = `From: ${from}\nTo: ${to}\nSubject: ${subject}`;
  showLetter(null, "Nothing yet. Send an email that moves money to see what others can see of it.");
}

/** `sealed` is only there if the contract accepted the email. */
export function showEmail({ original, sealed = null }) {
  empty = false;
  genuine = sealed;
  $("original").textContent = original;
  $("letter").classList.add("fresh");
  showLetter(genuine, "Nothing. This email moved no money, so there was nothing to approve.");
  showChecks(genuine ? null : undefined);
}

/** `ask` hands a letter to the contract and returns what it says. */
export function setUpTricks(ask) {
  $("tricks").append(
    ...Object.entries(TRICKS).map(([label, change]) =>
      tag(
        "li",
        button(label, async () => {
          const letter = change(genuine);
          $("letter").classList.remove("fresh");
          showLetter(letter);
          showChecks();
          showVerdict(await ask(letter));
        }),
      ),
    ),
  );
}

function showVerdict({ error, refused = null }) {
  showChecks(error ? undefined : refused);
  const words = error ?? (refused === null ? "ACCEPTED" : "REFUSED");
  $("verdict").replaceChildren(tag("b", words, error ? "" : "stamp"));
  $("verdict").classList.toggle("bad", refused !== null);
  if ($("verdict").getBoundingClientRect().bottom > innerHeight) {
    $("verdict").scrollIntoView({ block: "center" });
  }
}

/** `refused` is an error number, null if all is well, or undefined if nobody asked. */
function showChecks(refused) {
  const asked = refused !== undefined && refused !== null;
  $("seal").src = asked ? BROKEN : WHOLE;
  $("letter").classList.toggle("broken", asked);
  const failed = asked ? CHECKS.findIndex(([, errors]) => refused in errors) : -1;
  $("verdict").replaceChildren();
  $("checks").replaceChildren(
    ...CHECKS.map(([text, errors], index) => {
      if (index === failed) return tag("li", `${errors[refused]} (error ${refused})`, "failed");
      return tag("li", text, refused === null || index < failed ? "passed" : "");
    }),
  );
}

function showLetter(letter, note = "") {
  $("seal").hidden = letter === null;
  $("bait").textContent = genuine
    ? "Anyone can copy this letter from Stellar and change it. " +
      "Try that, and see what the contract says."
    : "This takes a letter that went on Stellar. Send a payment first.";
  // An amount is the only thing that can get another zero.
  for (const [index, element] of [...$("tricks").children].entries()) {
    element.hidden = !genuine || (index === 0 && !["Send", "Lend"].includes(genuine.request[0]));
  }
  if (!letter) {
    $("sealed").replaceChildren(tag("p", note));
    showChecks();
    return;
  }
  const [before, now] = [lines(genuine), lines(letter)];
  $("sealed").replaceChildren(
    ...Object.entries(now).flatMap(([label, content]) => {
      const row = tag("dd", content);
      const changed = row.textContent !== tag("dd", before[label]).textContent;
      row.classList.toggle("changed", changed);
      row.classList.toggle("long", label === "Proof");
      return [tag("dt", label), row];
    }),
  );
}

/** All that a sealed letter holds. */
function lines({ domain, name, request, signed_at, id, key, proof }) {
  const day = new Date(signed_at * 1000).toLocaleDateString("en-GB", { dateStyle: "medium" });
  return {
    From: hidden(domain),
    "Their account": short(name),
    ...wishes(request, domain),
    Written: `${day}, ${clock(signed_at * 1000)}`,
    Number: short(id),
    "Mail key": short(key),
    // The end of it, because it begins with many zeros.
    Proof: `${(proof.length / 2).toLocaleString("en-US")} bytes\n…${proof.slice(-600)}`,
  };
}

function wishes([kind, first, cents, rate]) {
  const amount = `${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })} USDC`;
  if (kind === "Send") {
    const [type, to, provider] = first;
    if (type === "Stellar") return { "Asks to": `Send ${amount}`, "Into account": short(to) };
    return { "Asks to": [`Send ${amount} to `, hidden(provider)], "Into account": short(to) };
  }
  if (kind === "Lend") {
    return { "Asks to": `Lend ${amount} for ${first} days at ${percent(rate)} or more` };
  }
  return { "Asks to": kind === "Confirm" ? "Confirm a payment" : "Take back an offer" };
}

/** An address without its name. The real one could be longer or shorter. */
function hidden(provider) {
  const bar = tag("span", "", "bar");
  bar.role = "img";
  bar.ariaLabel = "someone";
  return tag("span", [bar, `@${provider}`], "address");
}

const short = (text) => `${text.slice(0, 10)}…${text.slice(-8)}`;
