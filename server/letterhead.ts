// What our emails look like. Mail apps know little CSS, so it is plain here.

import type { Message } from "./messages.ts";

const EXPLORER = "https://stellar.expert/explorer/testnet/tx/";

const STYLE = {
  // Dark mode turns every colour around, so there is only one, on the buttons.
  desk: "padding:8px 0 20px",
  paper:
    "max-width:520px;margin:0 auto;padding:32px 28px 34px;border-radius:28px;" +
    "background:#eff1f5;color:#0a0a0b",
  text:
    "font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;" +
    "font-size:16px;line-height:1.55",
  title:
    "margin:0 0 16px;font-size:24px;font-weight:600;line-height:1.2;letter-spacing:-0.02em;" +
    "word-break:break-word",
  line: "margin:0 0 12px",
  keep: "margin:28px 0 0;font-size:13px;color:#62646c;word-break:break-word",
  button:
    "display:inline-block;margin:16px 10px 0 0;padding:13px 24px;border-radius:99px;" +
    "background:#0b57d0;color:#ffffff;font-weight:600;text-decoration:none",
  quiet:
    "display:inline-block;margin:16px 10px 0 0;padding:13px 24px;border-radius:99px;" +
    "background:#dbe5fb;color:#0b57d0;font-weight:600;text-decoration:none",
  row: "width:100%;margin-top:14px;border-collapse:collapse",
  link: "color:#0b57d0",
  foot: "max-width:520px;margin:16px auto 0;padding:0 28px;color:#62646c;font-size:13px",
};

/**
 * The wax seal, for letters about something that happened on Stellar. Gmail turns
 * what is transparent in a WebP black, but not in a PNG.
 */
const SEAL = { filename: "seal.png", path: "web/art/seal-small.png", cid: "seal" };

/**
 * An email as text and as HTML. Its actions become ready-made emails. `site` is
 * where the app is, if there is one for these accounts.
 */
export function render(message: Message, payTo: string, site?: string) {
  const { subject, text, actions, hash, code, account, key } = message;
  // What comes after the # isn't sent to any server.
  const app = site && account ? `${site}/app?account=${account}${key ? `#key=${key}` : ""}` : "";
  const mail = (subject: string) => `mailto:${payTo}?subject=${encodeURIComponent(subject)}`;
  const keep = code && `Keep this email. With your account's code, you can use it even if we are gone: ${code}`;
  const foot = "Post runs on Stellar's test network. No real money is involved.";
  return {
    text: [
      ...text,
      ...actions.map((action) => `${action.label}: ${mail(action.subject)}`),
      ...(app ? [`Open my account: ${app}`] : []),
      ...(hash ? [`See it on Stellar: ${EXPLORER}${hash}`] : []),
      ...(keep ? [keep] : []),
      foot,
    ].join("\n\n"),
    html: tag(
      "div",
      STYLE.desk,
      tag(
        "div",
        `${STYLE.paper};${STYLE.text}`,
        tag("h1", STYLE.title, escape(subject)),
        ...text.map((line) => tag("p", STYLE.line, escape(line))),
        ...actions.map((action) => link(STYLE.button, mail(action.subject), action.label)),
        app && link(STYLE.quiet, app, "Open my account"),
        hash ? receipt(EXPLORER + hash) : "",
        keep ? tag("p", STYLE.keep, escape(keep)) : "",
      ),
      tag("p", `${STYLE.text};${STYLE.foot}`, foot),
    ),
    attachments: hash ? [SEAL] : [],
  };
}

function receipt(url: string) {
  const seal = `<img src="cid:${SEAL.cid}" width="76" alt="">`;
  const cells = [
    tag("td", "vertical-align:bottom", link(STYLE.link, url, "See it on Stellar")),
    tag("td", "text-align:right", seal),
  ];
  return tag("table", STYLE.row, tag("tr", "", ...cells));
}

const tag = (name: string, style: string, ...content: string[]) =>
  `<${name} style="${style}">${content.join("")}</${name}>`;

const link = (style: string, url: string, label: string) =>
  `<a style="${style}" href="${escape(url)}">${escape(label)}</a>`;

const escape = (text: string) =>
  text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`);
