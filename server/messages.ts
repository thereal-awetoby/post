// Everything we say to people, in one place.

import { USD } from "./deploy.ts";
import type { Entry } from "./history.ts";
import type { Position } from "./rounds.ts";

export interface Message {
  to: string;
  subject: string;
  text: string[];
  /** Ready-made emails to send back. */
  actions: Action[];
  /** The transaction this is about. */
  hash?: string;
  /** The account's code, for its owner to keep. */
  code?: string | null;
  /** The account, to open it in the app, and the key that shows it to its owner. */
  account?: string;
  key?: string;
}

export interface Action {
  label: string;
  /** The subject it fills in. */
  subject: string;
  /** When it stops working, in milliseconds. */
  until?: number;
}

type Body = Omit<Message, "to">;

/** Something that happened in an account, told like the email about it. */
export interface Line extends Body {
  time: number;
  /** The email that asked for it, and the transaction that has what became of it. */
  about?: { from: string; subject: string; letter: string };
}

/** 1234.5 dollars as "1,234.50". Rounds down, and never to nothing. */
export function dollars(amount: bigint): string {
  const digits = amount % (USD / 100n) !== 0n && amount < USD / 100n ? 7 : 2;
  const cut = Math.trunc((Number(amount) / Number(USD)) * 10 ** digits) / 10 ** digits;
  return cut.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: digits });
}

export const percent = (rate: number) => `${(rate / 100).toFixed(2)}%`;

export function duration(seconds: number): string {
  const count = (amount: number, unit: string) => {
    const whole = Math.max(1, Math.round(amount));
    return `${whole} ${unit}${whole === 1 ? "" : "s"}`;
  };
  if (seconds < 90) return count(seconds, "second");
  if (seconds < 90 * 60) return count(seconds / 60, "minute");
  if (seconds < 36 * 3600) return count(seconds / 3600, "hour");
  return count(seconds / 86_400, "day");
}

const HOUR = 3_600_000;
const LEND = { label: "Lend 100 USDC", subject: "Lend 100 USDC for 30 days at 3%" };
const AGAIN = { ...LEND, label: "Lend it again" };
const BALANCE = { label: "See my balance", subject: "Balance" };

export const opened = (balance: bigint, hash: string, code: string | null): Body => ({
  subject: "Your account is open",
  text: [
    `You have ${dollars(balance)} test dollars to try things with.`,
    "To do something, send another email. The subject line is the instruction. " +
      "For example: Send 5 USDC to ada@gmail.com",
  ],
  actions: [LEND],
  hash,
  code,
});

export const balance = (
  balance: bigint,
  positions: Position[],
  code: string | null,
): Body => ({
  subject: `You have ${dollars(balance)} USDC`,
  text: positions.length
    ? [
        "Lent out:",
        ...positions.map(({ amount, days, rate, loan }) =>
          loan
            ? `${dollars(amount)} USDC at ${percent(rate)}: ${dollars(loan.back)} back in ` +
              duration(loan.due - Date.now() / 1000)
            : `${dollars(amount)} USDC on offer: ${days} days, ${percent(rate)} or more`,
        ),
      ]
    : ["Nothing is lent out at the moment."],
  actions: [LEND],
  code,
});

export const askToConfirm = (amount: bigint, to: string, code: string, known: boolean): Body => ({
  subject: `Confirm ${dollars(amount)} USDC to ${to}`,
  text: [
    known
      ? "This goes over the 50 USDC a day that can leave without asking, so please confirm it."
      : `This is your first payment to ${to}, so please confirm it.`,
    "You have one hour. If you didn't ask for this, do nothing and no money moves.",
  ],
  actions: [{ label: "Confirm", subject: `Confirm ${code}`, until: Date.now() + HOUR }],
});

export const sent = (amount: bigint, to: string, left: bigint, hash: string): Body => ({
  subject: `Sent ${dollars(amount)} USDC to ${to}`,
  text: [`You have ${dollars(left)} USDC left.`],
  actions: [],
  hash,
});

export const received = (amount: bigint, from: string, hash: string): Body => ({
  subject: `${from} sent you ${dollars(amount)} USDC`,
  text: [
    "It's in an account that belongs to your email address.",
    "To use it, send us an email with the subject Balance.",
  ],
  actions: [BALANCE],
  hash,
});

export const offered = (
  amount: bigint,
  days: number,
  minRate: number,
  closesIn: number,
  hash: string,
): Body => ({
  subject: `Your ${dollars(amount)} USDC is in the next round`,
  text: [
    `You offered ${dollars(amount)} USDC to lend for ${days} days at ${percent(minRate)} or more per year.`,
    `This is a lending offer, not a borrowing request. The round closes in ${duration(closesIn)}. ` +
      "Matched offers receive the same rate; unmatched USDC is returned.",
  ],
  actions: [{ label: "Cancel my offer", subject: "Cancel", until: Date.now() + closesIn * 1000 }],
  hash,
});

export const cancelled = (balance: bigint, hash: string): Body => ({
  subject: "Your offer is cancelled",
  text: [`The money is back in your account. You have ${dollars(balance)} USDC.`],
  actions: [],
  hash,
});

export const lent = (
  amount: bigint,
  unused: bigint,
  rate: number,
  days: number,
  back: bigint,
  dueIn: number,
  hash: string,
): Body => ({
  subject: `Lent ${dollars(amount)} USDC at ${percent(rate)}`,
  text: [
    `Your lending offer matched. You lent ${dollars(amount)} USDC at ${percent(rate)} per year.`,
    `You get ${dollars(back)} USDC back in ${duration(dueIn)}.` +
      (dueIn < days * 86_400 ? " Days are short on this test network." : ""),
    ...(unused > 0n ? [`${dollars(unused)} USDC wasn't needed and is back in your account.`] : []),
  ],
  actions: [],
  hash,
});

export const notLent = (amount: bigint, minRate: number, hash: string): Body => ({
  subject: `Nobody borrowed at ${percent(minRate)}`,
  text: [`Your ${dollars(amount)} USDC is back in your account. A lower rate has a better chance.`],
  actions: [LEND],
  hash,
});

export const repaid = (back: bigint, interest: bigint, hash: string): Body => ({
  subject: `${dollars(back)} USDC is back in your account`,
  text: [`You earned ${dollars(interest)} USDC in interest.`],
  actions: [AGAIN, BALANCE],
  hash,
});

/** What an entry means for one of the two accounts in it. `letter` is where its email went. */
export function line(
  entry: Entry,
  account: string,
  nameOf: (account: string) => string,
  letter: string,
): Line {
  const { what, time, from, to, days, rate, interest } = entry;
  const amount = dollars(entry.amount);
  const plain = amount.replace(/,|\.00$/g, "");
  const tell = (subject: string, text: string[] = [], actions: Action[] = []): Line => ({
    subject,
    text,
    actions,
    time,
    // Nothing has happened yet while a payment waits.
    ...(what !== "held" && { hash: entry.hash }),
  });
  const written = (subject: string) => ({ about: { from: nameOf(account), subject, letter } });
  const terms = `${days} days at ${percent(rate ?? 0)}`;

  switch (what) {
    case "opened":
      return tell(`You got ${amount} test dollars`, ["That opened your account."], [LEND]);
    case "held":
      return {
        ...tell(`Confirm ${amount} USDC to ${nameOf(to)}`, [
          "No money has moved yet. Tap Confirm in the email that we sent you, within an hour.",
        ]),
        ...written(`Send ${plain} USDC to ${nameOf(to)}`),
      };
    case "offered":
      return {
        ...tell(`Offered ${amount} USDC to lend`, [`For ${terms} or more.`]),
        ...(days && written(`Lend ${plain} USDC for ${days} days at ${(rate ?? 0) / 100}%`)),
      };
    case "cancelled":
      return {
        ...tell(`Took back ${amount} USDC`, ["You cancelled your offer."], [LEND]),
        ...written("Cancel"),
      };
    case "unused":
      return tell(`${amount} USDC came back`, [`Nobody borrowed it for ${terms}.`], [LEND]);
    case "repaid": {
      const earned = interest && `You earned ${dollars(interest)} USDC in ${terms}.`;
      return tell(`${amount} USDC is back in your account`, earned ? [earned] : [], [AGAIN]);
    }
  }
  if (from !== account) return tell(`${nameOf(from ?? "")} sent you ${amount} USDC`);
  const email = `Send ${plain} USDC to ${nameOf(to)}`;
  return {
    ...tell(`Sent ${amount} USDC to ${nameOf(to)}`, [], [{ label: "Send again", subject: email }]),
    ...written(email),
  };
}

export const tooMuch = (balance: bigint): Body => ({
  subject: `You only have ${dollars(balance)} USDC`,
  text: [
    `You have ${dollars(balance)} USDC available. The amount in your email is too large.`,
    "No money was moved. Check Balance, then choose an amount within your available balance.",
  ],
  actions: [BALANCE],
});

export const nothingHeld = (): Body => ({
  subject: "That code doesn't work",
  text: [
    "It's more than an hour old, or it was used already. No money was moved.",
    "To try again, send the payment again.",
  ],
  actions: [],
});

/**
 * The instruction that someone probably meant by a subject we can't read. It is
 * only an offer: nothing happens until they send it themselves.
 */
export function meant(subject: string): string | null {
  const code = /\bconfirm\W+([a-z0-9]{16})\b/i.exec(subject)?.[1];
  if (code) return `Confirm ${code}`;

  const to = /[\w.+-]+@[\w.-]+\w|\b[GC][A-Z2-7]{55}\b/.exec(subject)?.[0];
  const rest = (to ? subject.replace(to, " ") : subject).replace(/(\d),(?=\d{3}\b)/g, "$1");
  // Days and rates aside, there has to be exactly one number.
  const amounts = rest.match(/(?<![\d.,])\d+(?:\.\d{1,2})?(?![.,]?\d)(?!\s*(?:days?\b|%))/gi) ?? [];
  if (amounts.length === 1 && /\blend\b/i.test(rest)) {
    const rate = /(\d+(?:\.\d{1,2})?)\s*%/.exec(rest)?.[1] ?? "3";
    return `Lend ${amounts[0]} USDC for ${/\b90\s*days?\b/i.test(rest) ? 90 : 30} days at ${rate}%`;
  }
  if (amounts.length === 1 && to) return `Send ${amounts[0]} USDC to ${to}`;
  if (amounts.length || to) return null;
  return /\bbalance\b/i.test(rest) ? "Balance" : /\bcancel\b/i.test(rest) ? "Cancel" : null;
}

/** Why something was refused, by the error number a contract gave. */
export function refusal(codes: number[], line = ""): Body | null {
  const toUsOnly = ["Please send it only to us", "Take everyone else off the email, Cc included."];
  const reasons: Record<number, string[]> = {
    101: [
      "We can't check the name on your email",
      "Take quotes and brackets out of the name in your mail settings, then send it again.",
    ],
    104: toUsOnly,
    109: toUsOnly,
    105: ["I can't pay that address", "Use an email address, or a Stellar address of 56 letters."],
    107: ["We can't check your email provider yet", "For now this works with Gmail."],
    110: ["That email is more than a day old", "Send it again, and it will count from today."],
    120: ["I couldn't read that", "The subject has to be one of these, with nothing before or after."],
    121: [
      "They couldn't use the money yet",
      "Money can go to a Gmail address or to any Stellar address.",
    ],
    201: ["Loans run for 30 or 90 days", "Pick one of those and send it again."],
    202: ["The smallest offer is 10 USDC", "Send it again with a larger amount."],
    203: ["That rate won't work", "It has to be above 0% and at most 100%."],
    204: ["This round is full", "The next one opens as soon as it closes. Please try again then."],
    205: ["There is nothing to cancel", "Your offers have already been matched, or there are none."],
    13: ["That Stellar account can't take USDC yet", "Its owner has to add USDC to it first."],
  };
  const code = codes.find((code) => code in reasons);
  if (code === undefined) return null;
  if (code === 120 && /\bborrow\b/i.test(line)) {
    return {
      subject: "Borrowing is not available through Post email yet",
      text: [
        "Post currently accepts Balance, Send, Lend, Cancel and Confirm.",
        "You can check your available USDC with Balance, or make a Lend offer. No money was moved.",
      ],
      actions: [BALANCE, LEND],
    };
  }
  const guess = code === 120 ? meant(line) : null;
  if (guess && guess !== line) {
    return {
      subject: "Did you mean this?",
      text: [
        guess,
        "I couldn't read your subject line, so nothing was moved. If this is what you meant, " +
          "tap the button to send it.",
      ],
      actions: [{ label: "Yes, use this", subject: guess }],
    };
  }

  const [subject, text] = reasons[code];
  const examples = ["Balance", "Send 5 USDC to ada@gmail.com", LEND.subject, "Cancel"];
  return {
    subject,
    text: code === 120 ? [text, ...examples] : [text],
    actions: code === 120 ? [BALANCE, LEND] : [],
  };
}
