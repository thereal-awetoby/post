// The form for an offer to lend. All it does is write an email.

import { $ } from "./dom.js";
import { chooseTerm } from "./round.js";

const WORDS = { signed: "Signed", sealed: "Sealed", checked: "Checked by your account" };

/** `send` sends an email, reports its steps, and returns the letter that answers it. */
export function setUpOffer(send) {
  const form = $("offer");
  const subject = () => {
    const { amount, days, rate } = Object.fromEntries(new FormData(form));
    return `Lend ${amount} USDC for ${days} days at ${rate}%`;
  };
  const show = () => {
    $("offer-subject").textContent = subject();
    chooseTerm(Number(form.elements.days.value));
  };
  const say = (words) => ($("offer-answer").textContent = words);

  show();
  form.addEventListener("input", show);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    say("On its way");
    const { error, answer } = await send(subject(), event.submitter, (step) => {
      if (WORDS[step]) say(WORDS[step]);
    });
    say(error ?? [answer.subject, ...answer.text.slice(0, 1)].join(". "));
  });
}
