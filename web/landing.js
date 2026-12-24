// The landing page: the painting, examples that fly into it, and the round that
// is open on Stellar right now.

import { api } from "./api.js";
import { $, EXPLORER, link, tag } from "./dom.js";
import { playExamples } from "./examples.js";
import { showRound, showTime } from "./round.js";
import { openStage } from "./stage.js";

const REFRESH = 10_000;
const CONTRACTS = {
  mail: "Email accounts",
  seal: "Proof checker",
  auction: "Lending auction",
  usd: "Test dollars",
  fund: "Test Treasury fund",
  faucet: "Faucet",
};

let overview = null;

lightWords($("statement").querySelector("p"));
playExamples();
openStage().then(loadPictures);
refresh();
setInterval(refresh, REFRESH);
setInterval(countDown, 1_000);

/** Once the painting is there, the pictures further down have their turn. */
function loadPictures() {
  for (const picture of document.images) picture.loading = "eager";
}

async function refresh() {
  if (document.hidden && overview) return;
  const now = await api("GET", "/api/overview");
  if (now.error) return;
  overview = now;
  countDown();
  showRound(now);
  $("day").textContent = now.daySeconds;
  $("month").textContent = Math.round((30 * now.daySeconds) / 60);
  $("write").classList.toggle("open", now.email);
  $("write").querySelector("a").href = `mailto:${now.payTo}?subject=Balance`;
  $("write").querySelector("a").textContent = now.payTo;
  $("contracts").replaceChildren(
    ...Object.entries(CONTRACTS).map(([name, label]) =>
      tag("li", link(label, `${EXPLORER}/contract/${now.contracts[name]}`)),
    ),
  );
}

function countDown() {
  if (!overview) return;
  const seconds = Math.max(0, Math.round(overview.closesAt - Date.now() / 1000));
  showTime(seconds, overview.roundSeconds);
}

/** Each word lights up as it is scrolled past. The style sheet does the lighting. */
function lightWords(paragraph) {
  const words = paragraph.textContent.trim().split(/\s+/);
  paragraph.replaceChildren(
    ...words.flatMap((word, index) => {
      const element = tag("span", word);
      element.style.setProperty("--place", index / words.length);
      return [element, " "];
    }),
  );
}
