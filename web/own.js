// Your own Gmail in the app, without a login. The app prepares an email with a
// ticket in its text. Once you send it from your Gmail, the server knows which
// account to show for that ticket. The app can only look: what moves money is
// always an email that you send yourself.

import { api } from "./api.js";

const LETTERS = "abcdefghijklmnopqrstuvwxyz234567";
const memory = {};

/** What this browser remembers. If it won't, the page does until it is closed. */
export function recall(name) {
  try {
    return localStorage.getItem(name) ?? memory[name] ?? "";
  } catch {
    return memory[name] ?? "";
  }
}

export function keep(name, value) {
  memory[name] = value;
  try {
    localStorage.setItem(name, value);
  } catch {}
}

export function random(length) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return [...bytes].map((byte) => LETTERS[byte % 32]).join("");
}

/** The front page links to a way to start, and our emails to the account they are about. */
export function takeFromAddress() {
  const query = new URLSearchParams(location.search);
  const account = query.get("account") ?? "";
  const key = /^#key=([\w-]+)$/.exec(location.hash)?.[1] ?? "";
  if (/^C[A-Z2-7]{55}$/.test(account)) {
    if (key || account !== recall("account")) setAccount(account, key);
    keep("whose", "own");
  } else if (query.has("start")) {
    keep("whose", query.get("start") === "gmail" ? "own" : "practice");
  }
  if (location.search) {
    history.replaceState(null, "", location.pathname + (key ? "" : location.hash));
  }
}

/** Remembers an account, and the key that shows it to its owner. */
export function setAccount(account, key) {
  keep("account", account);
  keep("key", key);
}

/** Finds the account, by the ticket or else by its address. Null if it isn't there. */
export async function findOwn() {
  const asked = Object.fromEntries(["account", "key", "ticket"].map((name) => [name, recall(name)]));
  const found = await api("POST", "/api/account", JSON.stringify(asked));
  if (found.error || recall("account") !== asked.account) return found;
  setAccount(found.account?.account ?? "", found.key ?? asked.key);
  if (found.key) keep("ticket", "");
  return found;
}

/**
 * A ready-made email in Gmail itself: its app on phones, its page on computers. A
 * mailto: link would open whatever mail program the device has set.
 */
export function gmailLink(to, subject) {
  if (!recall("key") && !recall("ticket")) keep("ticket", `ticket-${random(26)}`);
  const text = recall("key")
    ? ""
    : "Send this email as it is. The line below shows your account in the browser where you " +
      `started.\n\n${recall("ticket")}`;
  const [line, body] = [subject, text].map(encodeURIComponent);

  const { userAgent, maxTouchPoints } = navigator;
  if (/Android/.test(userAgent)) {
    const gmail = "scheme=mailto;package=com.google.android.gm";
    return `intent:${to}?subject=${line}&body=${body}#Intent;${gmail};end`;
  }
  // iPads say that they are Macs.
  const isApple = /iPhone|iPad/.test(userAgent) || (/Mac/.test(userAgent) && maxTouchPoints > 1);
  return isApple
    ? `googlegmail:///co?to=${to}&subject=${line}&body=${body}`
    : `https://mail.google.com/mail/?view=cm&fs=1&to=${to}&su=${line}&body=${body}`;
}

export function openMail(url) {
  if (url.startsWith("https:")) open(url, "_blank", "noopener");
  else location.href = url;
}
