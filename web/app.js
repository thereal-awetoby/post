// The app: an inbox for a practice address, or your own Gmail instead, the
// account behind it, the lending round, what Stellar saw, and the way out if our
// server is ever gone.

import { api } from "./api.js";
import { $, button, EXPLORER, icon, percent, tag } from "./dom.js";
import { createFlights } from "./flight.js";
import { showLetters, showSending } from "./letters.js";
import { setUpOffer } from "./offer.js";
import { findOwn, keep, mailLinks, openMail, random, recall, takeFromAddress } from "./own.js";
import { preview, setUpTricks, showEmail, turn } from "./proof.js";
import { showRound, showTime } from "./round.js";

const REFRESH = 5_000;
const CENTS = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** What the three buttons write, in the order that a new visitor tries them. */
const ACTIONS = [
  ["Balance", "sync", "Balance"],
  ["Send", "out", "Send 5 USDC to tunde@practice.test"],
  ["Lend", "lend", "Lend 100 USDC for 30 days at 3%"],
];

const views = [...document.querySelectorAll("[data-view]")];
const flights = createFlights(document.body, star, flash);
const guest = guestAddress();
let overview = null;
let mailbox = { letters: [], account: null };
let waiting = false;
takeFromAddress();
/** Whether the page shows your own account. If not, it shows the practice one. */
let isOwn = recall("whose") === "own";
let ownAccount = null;

addEventListener("hashchange", showView);
showView();
$("actions").append(
  ...ACTIONS.map(([label, sign, subject]) =>
    tag("li", button([icon(sign), label], () => compose(subject), "glass")),
  ),
);
$("compose").addEventListener("submit", (event) => {
  event.preventDefault();
  send($("subject").value, event.submitter ?? $("send"));
});
$("subject").addEventListener("input", showPreview);
$("subject").addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  $("compose").requestSubmit($("send"));
});
for (const choice of $("whose").children) {
  choice.addEventListener("click", () => choose(choice.value === "own"));
}
$("forget").addEventListener("click", () => {
  keep("account", "");
  choose(false);
});
for (const id of ["open-gmail", "open-mail"]) $(id).addEventListener("click", showWaiting);
document.addEventListener("visibilitychange", () => document.hidden || refresh());
$("copy-code").addEventListener("click", copy);
$("copy-command").addEventListener("click", copy);
setUpOffer(send);
setUpTricks(ask);

showWhose();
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
  if (!recall("guest")) keep("guest", `guest-${random(12)}@practice.test`);
  return recall("guest");
}

/** Switches between the practice account and your own. */
function choose(own) {
  isOwn = own;
  if (!own) ownAccount = null;
  keep("whose", own ? "own" : "practice");
  document.body.classList.remove("reading");
  showWhose();
  suggest();
  refresh(true);
}

function showWhose() {
  document.body.dataset.whose = isOwn ? "own" : "practice";
  for (const choice of $("whose").children) {
    choice.setAttribute("aria-pressed", (choice.value === "own") === isOwn);
  }
  $("from").textContent = isOwn ? "your Gmail" : guest;
  $("send").querySelector("use").setAttribute("href", isOwn ? "#i-out" : "#i-up");
  $("own-wait").hidden = true;
  showAccount(isOwn ? ownAccount : mailbox.account, true);
}

function showWaiting() {
  $("own-wait").hidden = ownAccount !== null;
}

function compose(subject) {
  if (document.body.dataset.open !== "mailbox") location.hash = "mailbox";
  const asksWho = isOwn && subject.startsWith("Send");
  $("subject").value = asksWho ? "Send 5 USDC to " : subject;
  // On phones this would bring up the keyboard, and mostly the words are there already.
  if (asksWho || matchMedia("(pointer: fine)").matches) {
    $("subject").focus({ preventScroll: true });
  }
  showPreview();
}

function showPreview() {
  // As high as its words need.
  $("subject").style.height = "auto";
  $("subject").style.height = `${$("subject").scrollHeight}px`;
  preview(isOwn ? "you@gmail.com" : guest, $("to").textContent, $("subject").value);
}

/** Your own emails go out from Gmail, so all we can do is open one there. */
function sendOwn(subject) {
  const error = /\bto\s*$/i.test(subject) ? "Add the Gmail address that you want to pay." : "";
  $("problem").textContent = error;
  $("problem").hidden = !error;
  if (error) {
    $("subject").focus();
    return { error };
  }
  openMail(mailLinks(overview.payTo, subject).gmail);
  showWaiting();
  return { answer: { subject: "Now send the email that opened in Gmail" } };
}

/** Sends an email from a button. `report` gets each step on its way. */
async function send(subject, from, report) {
  if (waiting) return {};
  if (isOwn) return sendOwn(subject);
  busy(true);
  $("subject").blur();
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
  if (!error && ["", subject].includes($("subject").value)) suggest();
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
  for (const element of document.querySelectorAll("form .button, #page .button, #tricks button")) {
    element.disabled = yes;
  }
}

async function refresh(first = false) {
  const own = isOwn;
  const [round, box] = await Promise.all([
    api("GET", "/api/overview"),
    own
      ? findOwn()
      : api("GET", `/api/practice?address=${encodeURIComponent(guest)}&after=${newest()}`),
  ]);
  if (!round.error) showOverview(round);
  if (own !== isOwn || box.error) return;
  if (own) showOwn(box.account, first === true);
  else if (!waiting) showMailbox(box, { first: first === true });
  if (first === true) suggest();
}

function showOwn(account, first) {
  const arrived = account && !ownAccount && !first;
  ownAccount = account;
  showAccount(account, first);
  if (overview) {
    showRound(overview, account);
    const { gmail, any } = mailLinks(overview.payTo, "Balance");
    $("open-gmail").href = gmail;
    $("open-gmail").target = gmail.startsWith("https:") ? "_blank" : "";
    $("open-mail").href = any;
  }
  if (!arrived) return;
  suggest();
  scrollTo({ top: 0, behavior: "smooth" });
  flash();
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
  const answer = arrived.find(({ about }) => about);
  if (answer) showEmail(answer.about);
}

/** Shows an earlier email next to what became of it on Stellar. */
function inspect(about) {
  showEmail(about);
  turn("stellar");
  location.hash = "stellar";
}

function isDone(step) {
  return (
    (step === "Balance" && mailbox.account !== null) ||
    mailbox.letters.some(({ about }) => about?.subject === step)
  );
}

function nextStep() {
  if (isOwn) return ownAccount ? "" : "Balance";
  return ACTIONS.map(([, , subject]) => subject).find((step) => !isDone(step));
}

/** Writes the email that a new visitor could send next. */
function suggest() {
  $("subject").value = nextStep() ?? "";
  showPreview();
}

function showAccount(account, old) {
  count($("amount").firstElementChild, Number(account?.balance.replaceAll(",", "") ?? 0), old);
  for (const [index, item] of [...$("actions").children].entries()) {
    item.classList.toggle("next", ACTIONS[index][2] === nextStep());
  }
  document.body.classList.toggle("connected", isOwn && account !== null);
  $("who").textContent = isOwn
    ? account ? "In your Gmail account" : "Not connected yet"
    : guest.replace(/^(.{10}).*@/, "$1…@");
  $("standing").textContent = account
    ? standing(account.positions)
    : isOwn ? "Send one email to see it" : "Opens with your first email";
  if (account) $("explorer").href = `${EXPLORER}/contract/${account.account}`;
  const code = account?.code;
  $("copy-code").hidden = $("copy-command").hidden = !code;
  if (!code) {
    $("code").textContent = isOwn ? "It's in our answer to Balance" : "Open your account to get it";
    $("command").textContent = "npm run leave";
    return;
  }
  const brief = `${code.slice(0, 8)}…${code.slice(-8)}`;
  $("code").textContent = brief;
  $("copy-code").dataset.copy = code;
  $("command").textContent = `npm run leave -- ${code.slice(0, 4)}… letter.eml`;
  $("copy-command").dataset.copy = `npm run leave -- ${code} letter.eml`;
}

/** The newest offer or loan in one line, with how many more there are. */
function standing([newest, ...others]) {
  if (!newest) return "";
  const { amount, rate, closing, loan } = newest;
  const more = others.length ? `, and ${others.length} more` : "";
  if (loan) return `${amount} lent at ${percent(rate)}${more}`;
  if (closing) return `${amount} in the round that just closed${more}`;
  return `${amount} on offer at ${percent(rate)}${more}`;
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
  const account = isOwn ? ownAccount : mailbox.account;
  showRound(now, account);
  if (!account) $("explorer").href = `${EXPLORER}/contract/${now.contracts.mail}`;
  $("to").textContent = now.payTo;
  $("pay-to").textContent = now.payTo;
  // Without real email there is nothing but practice.
  $("whose").hidden = !now.email;
  $("account-title").hidden = now.email;
  if (!now.email && isOwn) choose(false);
  if ($("real-email").childNodes.length) return;
  $("real-email").append("We made this practice address for you, with test dollars.");
  if (now.email) {
    $("real-email").append(button("Use my own Gmail", () => choose(true), "button quiet"));
  }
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

/** Copies what belongs to the button, and says so with a tick. */
async function copy({ currentTarget: pressed }) {
  await navigator.clipboard.writeText(pressed.dataset.copy);
  pressed.replaceChildren(icon("check"));
  setTimeout(() => pressed.replaceChildren(icon("copy")), 2_000);
}
