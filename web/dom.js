// Small helpers that the other files share.

export const EXPLORER = "https://stellar.expert/explorer/testnet";

export const $ = (id) => document.getElementById(id);

export function tag(name, content = "", className = "") {
  const element = document.createElement(name);
  element.append(...[content].flat());
  if (className) element.className = className;
  return element;
}

export function button(label, action, className = "") {
  const element = tag("button", label, className);
  element.type = "button";
  element.addEventListener("click", action);
  return element;
}

export function link(label, url) {
  const element = tag("a", label);
  element.href = url;
  return element;
}

export const clock = (time) =>
  new Date(time).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** What an email says, without the long code of a confirm email. */
export const brief = (subject) => subject.replace(/^(confirm) .*/i, "$1");

/** Rates come in hundredths of a percent. */
export const percent = (rate) => `${(rate / 100).toFixed(2)}%`;
