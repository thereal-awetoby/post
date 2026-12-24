// The signed email, open for tampering, and what the mail contract says about it.

import { $, button, tag } from "./dom.js";

/** Ways to cheat, each as what it does to the email. */
const TRICKS = {
  "Add a zero": (email) =>
    email.replace(/^(Subject: \w+ )(\d+)/m, (_, start, amount) => `${start}${amount}0`),
  "Change the sender": (email) => email.replace(/^From: .*/m, "From: tunde@practice.test"),
  "Use it twice": (email) => email,
};

/** In the order the contract goes through them, with the errors it gives. */
const CHECKS = [
  ["It was written less than a day ago", { 110: "It's more than a day old" }],
  [
    "It was sent to us and to nobody else",
    { 109: "It's addressed to someone else", 104: "Someone else was copied in" },
  ],
  [
    "The sender's mail provider signed it, word for word",
    {
      0: "There is no signature from the sender's mail provider",
      106: "The sender is at another provider than the one that signed",
      107: "The contract doesn't know this provider's key",
      108: "The signature doesn't fit these words",
    },
  ],
  [
    "Its subject is an instruction",
    {
      105: "The money would go to an address that doesn't work",
      120: "The subject isn't an instruction",
      121: "The money would go to a mail provider we don't support",
    },
  ],
  ["It hasn't been used before", { 111: "This email was used already" }],
];
const UNREADABLE = "The contract can't read this as a signed email";
/** Errors up to this one come before the first check. */
const NOT_CHECKED = 106;

/** What the provider signed, or null if nothing was sent yet. */
let signed = null;

const WHOLE = "/art/seal.webp";
const BROKEN = "/art/seal-broken.webp";
new Image().src = BROKEN;

/** Shows the email as it will be, until there is a signed one. */
export function preview(from, to, subject) {
  if (signed !== null) return;
  fill(`From: ${from}\nTo: ${to}\nSubject: ${subject}`);
  showChecks();
}

/** `hash` is there if this email approved a transaction, so it passed everything. */
export function showOriginal({ original }, hash) {
  signed = original;
  fill(signed);
  showChecks(hash ? null : undefined);
}

/** `answer` is what the server gave back for the email that was handed in. */
export function showVerdict({ error, refused = null }) {
  showChecks(error ? undefined : refused);
  const words = error ?? (refused === null ? "ACCEPTED" : "REFUSED");
  $("verdict").replaceChildren(tag("b", words, error ? "" : "stamp"));
  $("verdict").classList.toggle("bad", refused !== null);
}

function fill(text) {
  $("original").value = text;
  $("restore").hidden = signed === null || text === signed;
  // Reading a balance changes nothing, so those emails can be used again.
  const moves = signed !== null && !/^Subject: Balance$/im.test(signed);
  for (const element of $("tricks").children) element.hidden = !moves;
}

/** `refused` is an error number, null if all is well, or undefined if nobody asked. */
function showChecks(refused) {
  const asked = refused !== undefined && refused !== null;
  $("seal").src = asked ? BROKEN : WHOLE;
  $("hand-in").classList.toggle("broken", asked);
  const found = CHECKS.findIndex(([, errors]) => refused in errors);
  // An email that can't be read has nothing on it that we could call signed.
  const failed = asked && found < 0 ? 2 : found;
  $("verdict").replaceChildren();
  $("checks").replaceChildren(
    ...CHECKS.map(([text, errors], index) => {
      if (index === failed) {
        const code = refused ? ` (error ${refused})` : "";
        return tag("li", (errors[refused] ?? UNREADABLE) + code, "failed");
      }
      const passed = refused === null || (refused > NOT_CHECKED && index < failed);
      return tag("li", text, passed ? "passed" : "");
    }),
  );
}

$("tricks").append(
  ...Object.entries(TRICKS).map(([label, change]) =>
    tag(
      "li",
      button(label, () => {
        fill(change(signed));
        $("hand-in").requestSubmit();
      }),
    ),
  ),
);
$("restore").addEventListener("click", () => {
  fill(signed);
  showChecks();
});
$("original").addEventListener("input", () => {
  $("restore").hidden = signed === null || $("original").value === signed;
  showChecks();
});
