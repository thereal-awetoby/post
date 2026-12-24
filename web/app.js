// The page: a mailbox for a practice address, and what's happening on Stellar.

import { $, button, clock, EXPLORER, link, percent, tag } from "./dom.js";
import { showLetters, showSending } from "./letters.js";
import { preview, setUpTricks, showEmail } from "./proof.js";
import { showRound, showTime } from "./round.js";
import { openStage, sendLetter } from "./stage.js";

const REFRESH = 5_000;
const CENTS = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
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
lightWords($("statement").querySelector("p"));
openStage();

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

/** Some answers come in lines: first the steps, as they happen, for `onStep`. */
async function api(method, path, body, onStep) {
  try {
    const response = await fetch(path, { method, body });
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return JSON.parse(text);
      const lines = (text + value).split("\n");
      text = lines.pop();
      for (const line of lines) onStep(JSON.parse(line).step);
    }
  } catch {
    return { error: "Can't reach the server. Check your connection and try again." };
  }
}

function compose(subject) {
  $("subject").value = subject;
  $("subject").focus({ preventScroll: true });
  showPreview();
}

function showPreview() {
  preview(guest, $("to").textContent, $("subject").value);
}

async function send(subject) {
  if (waiting) return;
  busy(true);
  $("problem").hidden = true;
  const letter = sendLetter($("compose").querySelector("button"));
  const sending = showSending(subject);
  sending.item.scrollIntoView({ block: "nearest" });

  const email = { address: guest, subject, after: newest() };
  const answer = await api("POST", "/api/practice", JSON.stringify(email), (step) => {
    letter.reach(step);
    sending.reach(step);
  });
  letter.arrive(!answer.error);
  sending.item.remove();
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
  showAccount(box.account, old);
  if (overview) showRound(overview, box.account);
  for (const [index, item] of [...$("steps").children].entries()) {
    item.classList.toggle("done", isDone(STEPS[index]));
  }
  const answer = arrived.find(({ about }) => about);
  if (answer) showEmail(answer.about);
}

/** Shows an earlier email in the section about the proof. */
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

function showAccount(account, old) {
  $("explorer").hidden = !account;
  $("standing").textContent = !account
    ? "Your first email opens it, with 200 test dollars to try things with."
    : account.positions.length
      ? ""
      : "Nothing is lent out at the moment.";
  count($("amount").firstChild, Number(account?.balance.replaceAll(",", "") ?? 0), old);
  const positions = account?.positions ?? [];
  $("positions").replaceChildren(
    ...positions.map(({ days, amount, rate, closing, loan }) => {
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
    }),
  );
  if (account) $("explorer").href = `${EXPLORER}/contract/${account.account}`;
}

/** Counts an amount up or down to its new value. */
function count(element, to, now) {
  const from = Number(element.dataset.value ?? 0);
  if (to === from) return;
  element.dataset.value = to;
  const show = (value) => (element.textContent = CENTS.format(value));
  if (now || matchMedia("(prefers-reduced-motion: reduce)").matches) return show(to);
  const start = performance.now();
  requestAnimationFrame(function next(time) {
    if (Number(element.dataset.value) !== to) return;
    const part = Math.min(1, Math.max(0, time - start) / 1100);
    show(from + (to - from) * (1 - (1 - part) ** 4));
    if (part < 1) requestAnimationFrame(next);
  });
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
  showTime(seconds, overview.roundSeconds);
}

/** Each word lights up as it is scrolled past. The style sheet does the lighting. */
function lightWords(paragraph) {
  const words = paragraph.textContent.trim().split(/\s+/);
  paragraph.replaceChildren(
    ...words.flatMap((word, index) => {
      const element = tag("span", word);
      element.style.setProperty("--place", index / words.length);
      return [element, " "];
    }),
  );
}
