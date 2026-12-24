// What our emails look like. Mail apps know little CSS, so it is plain here.

import type { Message } from "./messages.ts";

const EXPLORER = "https://stellar.expert/explorer/testnet/tx/";

const STYLE = {
  desk: "padding:32px 12px 28px;background:#1546cf",
  paper: "max-width:520px;margin:0 auto;padding:36px 32px 40px;background:#ffffff;color:#0a0a0b",
  text:
    "font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;" +
    "font-size:16px;line-height:1.55",
  title: "margin:0 0 18px;font-size:28px;font-weight:600;line-height:1.15;letter-spacing:-0.025em",
  line: "margin:0 0 12px",
  keep: "margin:28px 0 0;font-size:13px;color:#62646c;word-break:break-word",
  button:
    "display:inline-block;margin:16px 12px 0 0;padding:12px 20px;background:#0a0a0b;color:#ffffff;" +
    "font-weight:600;text-decoration:none",
  row: "width:100%;margin-top:14px;border-collapse:collapse",
  link: "color:#1546cf",
  foot: "max-width:520px;margin:18px auto 0;color:#dbe5ff;font-size:13px",
};

/** The wax seal, for letters about something that happened on Stellar. */
const SEAL = { filename: "seal.webp", path: "web/art/seal-small.webp", cid: "seal" };

/** An email as text and as HTML. Its actions become ready-made emails. */
export function render({ subject, text, actions, hash, code }: Message, payTo: string) {
  const mail = (subject: string) => `mailto:${payTo}?subject=${encodeURIComponent(subject)}`;
  const keep = code && `Keep this email. With your account's code, you can use it even if we are gone: ${code}`;
  const foot = "Post runs on Stellar's test network. No real money is involved.";
  return {
    text: [
      ...text,
      ...actions.map((action) => `${action.label}: ${mail(action.subject)}`),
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
