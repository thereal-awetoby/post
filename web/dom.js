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

/** One of the signs at the top of the app's page. */
export function icon(name) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  element.classList.add("icon");
  element.innerHTML = `<use href="#i-${name}" />`;
  return element;
}

export function link(label, url) {
  const element = tag("a", label);
  element.href = url;
  return element;
}

export const clock = (time) =>
  new Date(time).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** The time alone for today, and with the day for what is older. */
export function moment(time) {
  const [day, today] = [time, Date.now()].map((when) =>
    new Date(when).toLocaleDateString("en-GB", { day: "numeric", month: "short" }),
  );
  return day === today ? clock(time) : `${day}, ${clock(time)}`;
}

/** What an email says, without the long code of a confirm email. */
export const brief = (subject) => subject.replace(/^(confirm) .*/i, "$1");

/** Rates come in hundredths of a percent. */
export const percent = (rate) => `${(rate / 100).toFixed(2)}%`;
