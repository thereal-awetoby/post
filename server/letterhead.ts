// What our emails look like. Mail apps know little CSS, so it is plain here.

import type { Message } from "./messages.ts";

const EXPLORER = "https://stellar.expert/explorer/testnet/tx/";

const STYLE = {
  desk: "padding:28px 12px;background:#060d24",
  paper: "max-width:520px;margin:0 auto;padding:36px 32px 40px;background:#fbfaf5;color:#0b1433",
  text: "font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.55",
  title: "margin:0 0 18px;font:400 29px/1.18 Georgia,'Times New Roman',serif;letter-spacing:-0.01em",
  line: "margin:0 0 12px",
  button:
    "display:inline-block;margin:16px 12px 0 0;padding:12px 22px;background:#0b1433;color:#ffffff;" +
    "font-weight:600;text-decoration:none",
  row: "width:100%;margin-top:14px;border-collapse:collapse",
  link: "color:#0b3fd1",
  foot: "max-width:520px;margin:18px auto 0;color:#b9c6ec;font-size:13px",
};

/** The wax seal, for letters about something that happened on Stellar. */
const SEAL = { filename: "seal.webp", path: "web/art/seal-small.webp", cid: "seal" };

/** An email as text and as HTML. Its actions become ready-made emails. */
export function render({ subject, text, actions, hash }: Message, payTo: string) {
  const mail = (subject: string) => `mailto:${payTo}?subject=${encodeURIComponent(subject)}`;
  const foot = "Post runs on Stellar's test network. No real money is involved.";
  return {
    text: [
      ...text,
      ...actions.map((action) => `${action.label}: ${mail(action.subject)}`),
      ...(hash ? [`See it on Stellar: ${EXPLORER}${hash}`] : []),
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
