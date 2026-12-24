// An email, next to what became of it on Stellar. Everyone can see that part
// there, so here everyone can try to cheat with it.

import { $, button, clock, percent, tag } from "./dom.js";

/** Ways to cheat, each as what it does to a sealed letter. */
const TRICKS = {
  "Add a zero": ({ request, ...rest }) => ({ ...rest, request: request.with(2, request[2] * 10) }),
  "Use it twice": (letter) => letter,
  "Change the sender": ({ name, ...rest }) => ({ ...rest, name: `00${name.slice(0, -2)}` }),
};

/** In the order the contract goes through them, with the errors it gives. */
const CHECKS = [
  ["Written less than a day ago", { 110: "More than a day old" }],
  ["Signed with a known mail key", { 107: "Not a known mail key" }],
  ["A signed email asks for exactly this", { 112: "No signed email asks for this" }],
  ["Never used before", { 111: "This email was used already" }],
];

const WHOLE = "/art/seal.webp";
const BROKEN = "/art/seal-broken.webp";

/** The letter on the table. It stays as it was sent, whatever is tried with it. */
let genuine = null;
let empty = true;

/** Shows an email as it will be, until one was sent. */
export function preview(from, to, subject) {
  if (!empty) return;
  $("original").replaceChildren(...rows({ From: brief(from), To: to, Subject: subject }));
  showLetter(null, "Nothing yet. Send an email that moves money, and see what is left of it here.");
}

/** `sealed` is only there if the contract accepted the email. */
export function showEmail({ original, sealed = null }) {
  empty = false;
  genuine = sealed;
  const field = (name) => original.match(new RegExp(`^${name}: (.*)$`, "im"))?.[1] ?? "";
  const provider = original.match(/\bd=([^;\s]+)/)?.[1] ?? "";
  const signature = original.match(/\bb=([\s\S]+)$/)?.[1].replace(/\s/g, "") ?? "";
  $("original").replaceChildren(
    ...rows({
      From: brief(field("From")),
      To: field("To"),
      Subject: field("Subject"),
      Written: moment(Date.parse(field("Date"))),
      "Signed by": provider,
      Signature: `${signature.slice(0, 18)}…`,
    }),
  );
  $("letter").classList.add("fresh");
  showLetter(genuine, "Nothing. This email moved no money, so there was nothing to approve.");
  showChecks(genuine ? null : undefined);
}

/** `ask` hands a letter to the contract and returns what it says. */
export function setUpTricks(ask) {
  for (const choice of $("flip").children) {
    choice.addEventListener("click", () => turn(choice.dataset.side));
  }
  $("tricks").append(
    ...Object.entries(TRICKS).map(([label, change]) =>
      tag(
        "li",
        button(
          label,
          async () => {
            const letter = change(genuine);
            $("letter").classList.remove("fresh");
            turn("stellar");
            showLetter(letter);
            showChecks();
            showVerdict(await ask(letter));
          },
          "button quiet",
        ),
      ),
    ),
  );
}

/** Phones show one side at a time: "email" or "stellar". */
export function turn(side) {
  $("pair").dataset.side = side;
  for (const choice of $("flip").children) {
    choice.setAttribute("aria-pressed", choice.dataset.side === side);
  }
}

function showVerdict({ error, refused = null }) {
  showChecks(error ? undefined : refused);
  const words = error ?? (refused === null ? "Accepted" : "Refused");
  $("verdict").replaceChildren(tag("b", words, error ? "" : "stamp"));
  $("verdict").classList.toggle("bad", refused !== null);
  $("checks").scrollIntoView({ block: "nearest", behavior: "smooth" });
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
    ? "Anyone can copy this letter from Stellar. Change it, and ask the contract."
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
  const [before, now] = [genuine, letter].map((one) =>
    Object.values(lines(one)).map((value) => tag("p", value).textContent),
  );
  $("sealed").replaceChildren(...rows(lines(letter)));
  for (const [index, row] of [...$("sealed").children].entries()) {
    row.classList.toggle("changed", before[index] !== now[index]);
  }
}

/** An address that fits on a phone. */
const brief = (address) => address.replace(/^(.{9}).{5,}@/, "$1…@");

const rows = (fields) =>
  Object.entries(fields).map(([label, value]) => tag("div", [tag("dt", label), tag("dd", value)]));

/** All that a sealed letter holds. */
function lines({ domain, name, request, signed_at, proof }) {
  return {
    From: hidden(domain),
    Account: `${name.slice(0, 8)}…${name.slice(-6)}`,
    Written: moment(signed_at * 1000),
    "Asks to": wish(request),
    Proof: `${(proof.length / 2).toLocaleString("en-US")} bytes`,
    Also: `${request[0] === "Send" ? "Three" : "Two"} more hashes`,
  };
}

function wish([kind, first, cents, rate]) {
  const amount = `${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })} USDC`;
  if (kind === "Send") {
    const [type, to, provider] = first;
    if (type === "Stellar") return `Send ${amount} to ${to.slice(0, 6)}…${to.slice(-6)}`;
    return [`Send ${amount} to `, hidden(provider)];
  }
  if (kind === "Lend") return `Lend ${amount} for ${first} days at ${percent(rate)} or more`;
  return kind === "Confirm" ? "Confirm a payment" : "Take back an offer";
}

/** An address without its name. The real one could be longer or shorter. */
function hidden(provider) {
  const bar = tag("span", "", "bar");
  bar.role = "img";
  bar.ariaLabel = "someone";
  return tag("span", [bar, `@${provider}`], "address");
}

function moment(time) {
  const day = new Date(time).toLocaleDateString("en-GB", { dateStyle: "medium" });
  return `${day}, ${clock(time)}`;
}
