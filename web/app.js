// The app: an inbox for a practice address, the account behind it, the lending
// round, what Stellar saw, and the way out if our server is ever gone.

import { api } from "./api.js";
import { $, button, clock, EXPLORER, link, percent, tag } from "./dom.js";
import { createFlights } from "./flight.js";
import { showLetters, showSending } from "./letters.js";
import { setUpOffer } from "./offer.js";
import { preview, setUpTricks, showEmail } from "./proof.js";
import { showRound, showTime } from "./round.js";

const REFRESH = 5_000;
const CENTS = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const STEPS = [
  "Balance",
  "Send 5 USDC to tunde@practice.test",
  "Lend 100 USDC for 30 days at 3%",
];

const views = [...document.querySelectorAll("[data-view]")];
const flights = createFlights(document.body, star, flash);
const guest = guestAddress();
let overview = null;
let mailbox = { letters: [], account: null };
let waiting = false;

addEventListener("hashchange", showView);
showView();
$("from").textContent = guest;
$("steps").append(
  ...STEPS.map((subject) => tag("li", button(subject, () => compose(subject)))),
);
$("compose").addEventListener("submit", (event) => {
  event.preventDefault();
  send($("subject").value, event.submitter ?? $("send"));
});
$("subject").addEventListener("input", showPreview);
$("copy-code").addEventListener("click", copy);
$("copy-command").addEventListener("click", copy);
setUpOffer(send);
setUpTricks(ask);

await refresh(true);
setInterval(refresh, REFRESH);
setInterval(countDown, 1_000);

/** Shows the view that the address asks for. */
function showView() {
  const name = location.hash.slice(1);
  const chosen = views.find(({ dataset }) => dataset.view === name) ?? views[0];
  for (const view of views) view.hidden = view !== chosen;
  document.body.dataset.open = chosen.dataset.view;
  for (const tab of $("tabs").children) {
    const current = tab.hash === `#${chosen.dataset.view}`;
    current ? tab.setAttribute("aria-current", "page") : tab.removeAttribute("aria-current");
  }
  scrollTo(0, 0);
}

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

function compose(subject) {
  $("subject").value = subject;
  $("subject").focus({ preventScroll: true });
  showPreview();
}

function showPreview() {
  preview(guest, $("to").textContent, $("subject").value);
}

/** Sends an email from a button. `report` gets each step on its way. */
async function send(subject, from, report) {
  if (waiting) return {};
  busy(true);
  $("problem").hidden = true;
  const letter = flights.send(from);
  const sending = showSending(subject);
  const email = { address: guest, subject, after: newest() };
  const box = await api("POST", "/api/practice", JSON.stringify(email), (step) => {
    letter.reach(step);
    sending.reach(step);
    report?.(step);
  });
  const { error } = box;
  letter.arrive(!error);
  busy(false);
  $("problem").textContent = error ?? "";
  $("problem").hidden = !error;
  showMailbox(error ? mailbox : box, { answered: true });
  if (!error && ["", subject].includes($("subject").value)) $("subject").value = nextStep() ?? "";
  refresh();
  return { error, answer: mailbox.letters[0] };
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
  for (const element of document.querySelectorAll("form .button, .actions button, #tricks button")) {
    element.disabled = yes;
  }
}

async function refresh(first = false) {
  const [round, box] = await Promise.all([
    api("GET", "/api/overview"),
    api("GET", `/api/practice?address=${encodeURIComponent(guest)}&after=${newest()}`),
  ]);
  if (!round.error) showOverview(round);
  if (!box.error && !waiting) showMailbox(box, { first: first === true });
  if (first === true) {
    $("subject").value = nextStep() ?? "";
    showPreview();
  }
}

/** When our newest letter came. We only ask for later ones. */
function newest() {
  return mailbox.letters[0]?.time ?? 0;
}

function showMailbox(box, how = {}) {
  const arrived = box.letters.filter(({ time }) => time > newest());
  mailbox = { account: box.account, letters: [...arrived, ...mailbox.letters] };
  showLetters(mailbox.letters, { send, inspect }, how);
  showAccount(box.account, how.first);
  if (overview) showRound(overview, box.account);
  for (const [index, item] of [...$("steps").children].entries()) {
    item.classList.toggle("done", isDone(STEPS[index]));
  }
  const answer = arrived.find(({ about }) => about);
  if (answer) showEmail(answer.about);
}

/** Shows an earlier email next to what became of it on Stellar. */
function inspect(about) {
  showEmail(about);
  location.hash = "stellar";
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
  if (!account) return;
  $("explorer").href = `${EXPLORER}/contract/${account.account}`;
  $("code").textContent = account.code;
  $("command").textContent = `npm run leave -- ${account.code} letter.eml`;
  $("copy-code").hidden = $("copy-command").hidden = false;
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
  $("pay-to").textContent = now.payTo;
  $("real-email").replaceChildren(
    "This inbox is for practice, with test dollars. ",
    ...(now.email
      ? [
          "You can do all of it from your own email too: write to ",
          link(now.payTo, `mailto:${now.payTo}?subject=Balance`),
          ".",
        ]
      : ["Our address for real email isn't switched on yet."]),
  );
}

function countDown() {
  if (!overview) return;
  const seconds = Math.max(0, Math.round(overview.closesAt - Date.now() / 1000));
  showTime(seconds, overview.roundSeconds);
}

/** Where the letter in Mercury's hand is. */
function star() {
  const [{ left, top }, room] = [$("star"), document.body].map((element) =>
    element.getBoundingClientRect(),
  );
  return [left - room.left, top - room.top];
}

function flash() {
  $("star").classList.remove("lit");
  // Reading a size makes the browser notice, so the light starts over.
  void $("star").offsetWidth;
  $("star").classList.add("lit");
}

/** Copies what is written next to the button. */
async function copy({ currentTarget: pressed }) {
  await navigator.clipboard.writeText(pressed.previousElementSibling.textContent);
  pressed.textContent = "Copied";
  setTimeout(() => (pressed.textContent = "Copy"), 2_000);
}
