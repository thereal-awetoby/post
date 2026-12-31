// The app: an inbox for a practice address, or your own Gmail instead, the
// account behind it, the lending round, what Stellar saw, and the way out if our
// server is ever gone.

import { api } from "./api.js";
import { $, button, EXPLORER, icon, percent, tag } from "./dom.js";
import { createFlights } from "./flight.js";
import { showLetters, showSending } from "./letters.js";
import { setUpOffer } from "./offer.js";
import {
  findOwn,
  gmailLink,
  keep,
  openMail,
  random,
  recall,
  setAccount,
  takeFromAddress,
} from "./own.js";
import { clear, isEmpty, preview, setUpTricks, showEmail, turn } from "./proof.js";
import { showRound, showTime } from "./round.js";

const REFRESH = 5_000;
/** How long we say that we wait for an email, in milliseconds. */
const PATIENCE = 300_000;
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
let mailbox = { letters: [], account: lastSeen("practice") };
/** What we have read back from Stellar, by transaction. */
const sealed = new Map();
let waiting = false;
/** Until when an email from Gmail could still arrive, and what we wrote for it. */
let awaited = 0;
let handedOver = "";
takeFromAddress();
/** Whether the page shows your own account. If not, it shows the practice one. */
let isOwn = recall("whose") === "own";
let ownAccount = lastSeen("own");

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
  setAccount("", "");
  keep("seen-own", "");
  choose(false);
});
$("open-gmail").addEventListener("click", () => waitForEmail(PATIENCE));
$("by-hand").addEventListener("click", () => {
  $("lines").hidden = !$("lines").hidden;
  $("by-hand").setAttribute("aria-expanded", !$("lines").hidden);
  waitForEmail(PATIENCE);
});
for (const copier of $("lines").querySelectorAll("button")) {
  copier.append(icon("copy"));
  copier.addEventListener("click", copy);
}
$("start").addEventListener("close", () => choose($("start").returnValue === "own"));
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
  askWhose();
  showLatest();
}

/** A random address, kept in this browser. */
function guestAddress() {
  if (!recall("guest")) keep("guest", `guest-${random(12)}@practice.test`);
  return recall("guest");
}

/** What an account looked like the last time, until Stellar answers again. */
function lastSeen(whose) {
  const seen = JSON.parse(recall(`seen-${whose}`) || "null");
  return whose === "own" && seen?.account !== recall("account") ? null : seen;
}

/** Switches between the practice account and your own. */
function choose(own) {
  isOwn = own;
  ownAccount = lastSeen("own");
  keep("whose", own ? "own" : "practice");
  document.body.classList.remove("reading");
  clear();
  showWhose();
  suggest();
  refresh(true);
}

/** The first email from your own Gmail, as a link and to copy by hand. */
function prepareFirst() {
  const gmail = gmailLink(overview.payTo, "Balance");
  $("open-gmail").href = gmail;
  $("open-gmail").target = gmail.startsWith("https:") ? "_blank" : "";
  $("line-to").textContent = overview.payTo;
  $("line-ticket").textContent = recall("ticket");
  for (const line of $("lines").querySelectorAll("code")) {
    line.nextElementSibling.dataset.copy = line.textContent;
  }
}

/** On the first visit, people choose which email they want to use. */
function askWhose() {
  const isNew = !recall("whose") && document.body.dataset.open === "mailbox";
  if (isNew && overview?.email && !$("start").open) $("start").showModal();
}

function showWhose() {
  document.body.dataset.whose = isOwn ? "own" : "practice";
  for (const choice of $("whose").children) {
    choice.setAttribute("aria-pressed", (choice.value === "own") === isOwn);
  }
  $("from").textContent = isOwn ? "your Gmail" : guest;
  $("send").querySelector("use").setAttribute("href", isOwn ? "#i-out" : "#i-up");
  $("list-title").textContent = isOwn ? "Recent" : "Inbox";
  $("none").textContent = isOwn
    ? "What you send, lend and get shows up here."
    : "No letters yet. Send your first email to open your account.";
  waitForEmail(0);
  showAccount(isOwn ? ownAccount : mailbox.account, true);
  showList({ first: true });
}

/** Letters in the practice inbox, or what happened in your own account. */
function shownLetters() {
  return isOwn ? ownAccount?.recent ?? [] : mailbox.letters;
}

function showList(how) {
  showLetters(shownLetters(), { send, inspect }, how);
  showLatest();
}

function waitForEmail(time) {
  awaited = Date.now() + time;
  showWaiting();
}

function showWaiting() {
  for (const note of document.querySelectorAll(".wait")) note.hidden = Date.now() >= awaited;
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
  let error = overview ? "" : "One moment, the page is still loading.";
  if (/\bto\s*$/i.test(subject)) error = "Add the Gmail address that you want to pay.";
  $("problem").textContent = error;
  $("problem").hidden = !error;
  if (error) {
    $("subject").focus();
    return { error };
  }
  openMail(gmailLink(overview.payTo, subject));
  handedOver = subject;
  // The answer to Balance only goes to Gmail.
  if (!ownAccount || !/^\s*balance\s*$/i.test(subject)) waitForEmail(PATIENCE);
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
  // The rest of the page doesn't wait for the account, which can take Stellar some time.
  const round = api("GET", "/api/overview").then((now) => now.error || showOverview(now));
  const box = own
    ? await findOwn()
    : await api("GET", `/api/practice?address=${encodeURIComponent(guest)}&after=${newest()}`);
  await round;
  if (own !== isOwn || box.error) return;
  if (own) showOwn(box.account, first === true);
  else if (!waiting) showMailbox(box, { first: first === true });
  if (first === true) suggest();
}

function showOwn(account, first) {
  const latest = (known) => known?.recent?.[0]?.time ?? 0;
  const isNew = account && !ownAccount && !first;
  const news = !first && latest(account) > latest(ownAccount);
  ownAccount = account;
  showAccount(account, first);
  showList({ first, news });
  if (overview) showRound(overview, account);
  if (isNew || news) {
    waitForEmail(0);
    flash();
    // Unless something else is being written there by now.
    if (isNew || $("subject").value === handedOver) suggest();
  }
  showWaiting();
  if (isNew) scrollTo({ top: 0, behavior: "smooth" });
}

/** When our newest letter came. We only ask for later ones. */
function newest() {
  return mailbox.letters[0]?.time ?? 0;
}

function showMailbox(box, how = {}) {
  const arrived = box.letters.filter(({ time }) => time > newest());
  mailbox = { account: box.account, letters: [...arrived, ...mailbox.letters] };
  showList(how);
  showAccount(box.account, how.first);
  if (overview) showRound(overview, box.account);
  const answer = arrived.find(({ about }) => about?.original);
  if (answer) showEmail({ hash: answer.hash, ...answer.about });
}

/** Shows an earlier email next to what became of it on Stellar. */
async function inspect(about) {
  turn("stellar");
  location.hash = "stellar";
  showEmail(await withSealed(about));
}

/** Whoever opens the page about Stellar sees the newest email that got there. */
async function showLatest() {
  if (!isEmpty || !overview || document.body.dataset.open !== "stellar") return;
  const own = isOwn;
  const last = shownLetters().find(({ about }) => about?.letter || about?.sealed);
  if (!last) return;
  const email = await withSealed({ hash: last.hash, ...last.about });
  if (isEmpty && own === isOwn) showEmail(email);
}

/** Emails from before come without the letter that Stellar got, but Stellar still has it. */
async function withSealed(about) {
  const { letter, ...email } = about;
  if (!letter) return about;
  if (!sealed.has(letter)) {
    const found = await api("GET", `/api/letter?hash=${letter}`);
    if (!found.error) sealed.set(letter, found.sealed);
  }
  return { ...email, to: overview.payTo, sealed: sealed.get(letter) ?? null, hash: letter };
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
  if (account) keep(`seen-${isOwn ? "own" : "practice"}`, JSON.stringify(account));
  count($("amount").firstElementChild, Number(account?.balance.replaceAll(",", "") ?? 0), old);
  for (const [index, item] of [...$("actions").children].entries()) {
    item.classList.toggle("next", ACTIONS[index][2] === nextStep());
  }
  const isKnown = isOwn && recall("account") !== "";
  document.body.classList.toggle("connected", isKnown);
  $("who").textContent = isOwn
    ? isKnown ? "In your Gmail account" : "Not connected yet"
    : guest.replace(/^(.{10}).*@/, "$1…@");
  $("standing").textContent = account
    ? standing(account.positions)
    : isKnown ? "Asking Stellar" : isOwn ? "Send one email to see it" : "Opens with your first email";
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
  if (!newest) return "Nothing on offer or lent out";
  const { amount, rate, closing, loan } = newest;
  const more = others.length ? `, plus ${others.length} more` : "";
  if (loan) return `${amount} USDC lent at ${percent(rate)} per year${more}`;
  if (closing) return `${amount} USDC in the round that just closed${more}`;
  return `${amount} USDC on offer at ${percent(rate)} or more per year${more}`;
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
  if (isOwn && !ownAccount) prepareFirst();
  askWhose();
  if ($("practice-note").childNodes.length) return;
  $("practice-note").append(
    "Practice account: test USDC only. The lending round uses an automated test borrower.",
  );
  if (now.email) {
    $("practice-note").append(button("Use my own Gmail", () => choose(true), "button quiet"));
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
