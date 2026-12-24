// The page: a mailbox for a practice address, and what's happening on Stellar.

import { $, button, clock, EXPLORER, link, percent, tag } from "./dom.js";
import { showLetters, showSending } from "./letters.js";
import { preview, setUpTricks, showEmail } from "./proof.js";
import { showRound, showTime } from "./round.js";
import { post, setRound } from "./scene.js";

const REFRESH = 5_000;
const STEPS = [
  "Balance",
  "Send 5 USDC to tunde@practice.test",
  "Lend 100 USDC for 30 days at 3%",
];
const CONTRACTS = {
  mail: "Email accounts",
  seal: "Proof checker",
  auction: "Lending auction",
  usd: "Test dollars",
  fund: "Test Treasury fund",
  faucet: "Faucet",
};

const guest = guestAddress();
let overview = null;
let mailbox = { letters: [], account: null };
let waiting = false;

$("from").textContent = guest;
$("steps").append(
  ...STEPS.map((subject) => tag("li", button(subject, () => compose(subject)))),
);
$("compose").addEventListener("submit", (event) => {
  event.preventDefault();
  send($("subject").value);
});
$("subject").addEventListener("input", showPreview);
setUpTricks(ask);

await refresh(true);
setInterval(refresh, REFRESH);
setInterval(countDown, 1_000);

/** A random address, kept in this browser. */
function guestAddress() {
  const letters = "abcdefghijklmnopqrstuvwxyz234567";
  const random = crypto.getRandomValues(new Uint8Array(12));
  const fresh = `guest-${[...random].map((byte) => letters[byte % 32]).join("")}@practice.test`;
  try {
    localStorage.guest ??= fresh;
    return localStorage.guest;
  } catch {
    return fresh;
  }
}

async function api(method, path, body) {
  try {
    const response = await fetch(path, { method, body });
    return await response.json();
  } catch {
    return { error: "Can't reach the server. Check your connection and try again." };
  }
}

function compose(subject) {
  $("subject").value = subject;
  $("subject").focus();
  showPreview();
}

function showPreview() {
  preview(guest, $("to").textContent, $("subject").value);
}

async function send(subject) {
  if (waiting) return;
  busy(true);
  $("problem").hidden = true;
  post($("compose"));
  const sending = showSending(subject);
  sending.scrollIntoView({ block: "nearest" });

  const email = { address: guest, subject, after: newest() };
  const answer = await api("POST", "/api/practice", JSON.stringify(email));
  sending.remove();
  busy(false);
  if (answer.error) {
    $("problem").textContent = answer.error;
    $("problem").hidden = false;
  }
  showMailbox(answer.error ? mailbox : answer);
  if (!answer.error) $("subject").value = nextStep() ?? "";
  refresh();
}

/** Asks the contract what it makes of a sealed letter. */
async function ask(letter) {
  busy(true);
  const answer = await api("POST", "/api/letter", JSON.stringify(letter));
  busy(false);
  return answer;
}

/** One thing at a time, because each email changes what the next one can do. */
function busy(yes) {
  waiting = yes;
  for (const element of document.querySelectorAll("form button, .actions button, #tricks button")) {
    element.disabled = yes;
  }
}

async function refresh(first = false) {
  const [round, box] = await Promise.all([
    api("GET", "/api/overview"),
    api("GET", `/api/practice?address=${encodeURIComponent(guest)}&after=${newest()}`),
  ]);
  if (!round.error) showOverview(round);
  if (!box.error && !waiting) showMailbox(box, first === true);
  if (first === true) {
    $("subject").value = nextStep() ?? "";
    showPreview();
  }
}

/** When our newest letter came. We only ask for later ones. */
function newest() {
  return mailbox.letters[0]?.time ?? 0;
}

function showMailbox(box, old = false) {
  const arrived = box.letters.filter(({ time }) => time > newest());
  mailbox = { account: box.account, letters: [...arrived, ...mailbox.letters] };
  showLetters(mailbox.letters, { send, inspect, old });
  showAccount(box.account);
  if (overview) showRound(overview, box.account);
  for (const [index, item] of [...$("steps").children].entries()) {
    item.classList.toggle("done", isDone(STEPS[index]));
  }
  const answer = arrived.find(({ about }) => about);
  if (answer) showEmail(answer.about);
}

/** Puts an earlier email back on the table. */
function inspect(about) {
  showEmail(about);
  $("proof").scrollIntoView();
}

function isDone(step) {
  return (
    (step === "Balance" && mailbox.account !== null) ||
    mailbox.letters.some(({ about }) => about?.subject === step)
  );
}

function nextStep() {
  return STEPS.find((step) => !isDone(step));
}

function showAccount(account) {
  $("explorer").hidden = !account;
  if (!account) {
    $("account").replaceChildren(
      tag("p", "Your first email opens it, with 200 test dollars to try things with."),
    );
    return;
  }
  const positions = account.positions.map(({ days, amount, rate, closing, loan }) => {
    if (loan) {
      const back = `${loan.back} back at ${clock(loan.due * 1000)}`;
      return tag("li", `${amount} lent at ${percent(rate)}, ${back}`);
    }
    return tag(
      "li",
      closing
        ? `${amount} in the round that just closed. The rate comes in a moment`
        : `${amount} on offer for ${days} days, at ${percent(rate)} or more`,
    );
  });
  $("account").replaceChildren(
    tag("p", [account.balance, tag("small", "USDC")], "balance"),
    tag("ul", positions, "positions"),
  );
  $("explorer").href = `${EXPLORER}/contract/${account.account}`;
}

function showOverview(now) {
  overview = now;
  countDown();
  showRound(now, mailbox.account);
  $("to").textContent = now.payTo;
  $("day").textContent = now.daySeconds;
  $("month").textContent = Math.round((30 * now.daySeconds) / 60);
  $("real-email").replaceChildren(
    ...(now.email
      ? [
          "You can also write from your own Gmail, to ",
          link(now.payTo, `mailto:${now.payTo}?subject=Balance`),
          ". Only we and your mail provider see your address.",
        ]
      : ["Our address for real email isn't switched on yet."]),
  );
  $("contracts").replaceChildren(
    ...Object.entries(CONTRACTS).map(([name, label]) =>
      tag("li", link(label, `${EXPLORER}/contract/${now.contracts[name]}`)),
    ),
  );
}

function countDown() {
  if (!overview) return;
  const seconds = Math.max(0, Math.round(overview.closesAt - Date.now() / 1000));
  const left = `closes in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  const part = Math.min(1, seconds / overview.roundSeconds);
  $("closes").textContent = left;
  showTime(part);
  setRound(1 - part, `Lending round ${left}`);
}
