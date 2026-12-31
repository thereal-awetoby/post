# Post

A dollar savings account that lives in your email inbox, on Stellar.

**Live at [post.asgaya.org](https://post.asgaya.org)**, or write to pay@post.asgaya.org from your Gmail
with the subject `Balance`. The app starts with a practice address. Pick **My Gmail** there to use
your own: it writes the email, you send it, and your account shows up, with everything that came in
and went out. There is no login.

![Mercury on a column holds up a sealed letter, and a crowd looks up at it](web/art/hero.webp)

You send an email, and the subject line is the instruction:

```
Send 25 USDC to tunde@gmail.com
Lend 150 USDC for 30 days at 3%
```

Gmail signs every email it sends out, and that signature is what approves the payment. Post turns
the email into a zero-knowledge proof of what it asks for. Your account is a Stellar smart account
that takes this proof as its signature, and approves exactly that call and nothing else. There is
nothing to install, no wallet or seed phrase, and no email address on the ledger.

Idle dollars earn interest in an auction. Lenders name the lowest rate they accept and borrowers the
highest they would pay. When a round closes, everyone in it gets the same rate, and that rate is
published on Stellar for other contracts to read. Loans are covered by tokenized Treasury funds.

It runs on Stellar's test network.

## How to run

**Live, with nothing to install:** [the app](https://post.asgaya.org/app) gives you an address for
practice and 200 test dollars. To use your own Gmail, pick **My Gmail** there, or write to
pay@post.asgaya.org with the subject `Balance`. The answer takes about 20 seconds. If none comes, the
100 emails a day of our mail plan are used up, and the practice inbox works the same way.

**On your machine,** you need Node 22.18 or later, and nothing else: no keys, no wallet and no
environment variables.

```
npm install
npm run demo
```

This puts a fresh copy of the contracts on testnet, makes up a mail provider with two users, and
plays the whole story: opening an account, paying someone, six attacks, a loan from offer to
interest, and a payment that needs no server of ours. It takes about four minutes and prints a link
to every transaction.

The proofs are made by [Barretenberg](https://github.com/AztecProtocol/aztec-packages), which the
first run downloads (10 MB, checked against a known hash). It runs on Linux with glibc 2.34 or later
and on macOS. Elsewhere, the demo says so and sends the emails unsealed: see
[Open letters](#open-letters).

For the page, with a practice inbox that works like real email:

```
npm run deploy -- pay@post.test
npm start
```

Open http://localhost:3000/app. A letter shows how far each email has come: signed, sealed, checked,
on the ledger. "On Stellar" shows an email next to what went on the ledger, and lets you cheat: add a
zero, change the sender, or use it twice. The answers come from the contract. For your own Gmail, the
sealed letter is read back from its transaction.

## Who it's for

**Savers.** In Opera's [2026 survey](https://press.opera.com/2026/12/10/state-of-mobile-web-africa-2026/)
of African internet users, 41% of those in Nigeria had saved in stablecoins, against 23% in a dollar
bank account or cash. That takes a wallet today. Everyone who uses Gmail already has what this needs.

**Borrowers.** People and firms who hold tokenized Treasury funds and need dollars for some weeks
without selling. The first institutional loan of this kind on Stellar was
[in October 2026](https://m1xglobal.com/announcements/ascend-and-m1x-global-complete-first-institutional-repo-on-stellar-using-usdm1-secured-sovereign-bond).

## How it works

1. The relay receives an email and rebuilds the exact bytes that the sender's provider signed
   (DKIM, [RFC 6376](https://www.rfc-editor.org/rfc/rfc6376)).
2. It seals the email: it makes a proof that there is an email that says this, signed with this
   provider's key and sent to us. The email itself stays on the relay.
3. It sends the transaction the email asks for. A payment is a plain `transfer` on the dollar token.
4. The token asks the sender's account to approve, as it would ask any account. This account is a
   contract, and the signature it receives is the sealed letter.
5. The account shows the letter and the pending calls to the mail contract. That checks that the
   provider's key is on its list, that the proof fits, that the email is less than a day old and
   unused, and that it asks for exactly these calls.
6. The first payment to someone new needs a second email. The relay mails a random code to the
   sender, and only an email from the same person with that code releases the money. After that, up
   to 50 USDC a day goes through at once.

| | What it does |
|---|---|
| [`circuit`](circuit/src) | What gets proven, in Noir: the provider's RSA signature, who wrote to whom, and what the subject says |
| [`contracts/account`](contracts/account/src/lib.rs) | One for each email address. Its address follows from its name, so it can be paid before it exists |
| [`contracts/mail`](contracts/mail/src/lib.rs) | Decides whether a letter approves a call. Holds the providers' keys, the used emails and the limits |
| [`contracts/seal`](contracts/seal/src/lib.rs) | Checks the proofs, with [Nethermind's verifier](https://github.com/NethermindEth/rs-soroban-ultrahonk) |
| [`contracts/auction`](contracts/auction/src/lib.rs) | Rounds, loans and published rates. Any Stellar address can lend or borrow |
| [`contracts/faucet`](contracts/faucet/src/lib.rs) | Opens accounts with test dollars. For test networks only |
| [`contracts/core`](contracts/core/src) | What the others share and what never touches the ledger, such as the auction's sums and the reader for open letters |
| [`server`](server) | The relay, the prover, the page, and the program that closes rounds |

The relay has one special right: it chooses the codes for confirm emails. If it doesn't check in for
30 days, everyone can do that.

## Without us

Our server only carries emails to Stellar. If it is ever gone, you can do that yourself with your
account's code, which is in every answer to `Balance`.

1. Write the email as always, to the same address, with a Bcc to another mailbox of yours.
2. Download the original from that mailbox, as `letter.eml`. The copy under "Sent" won't do, because
   it isn't signed.
3. Run `npm run leave -- <code> letter.eml`. It proves the email on your computer and brings it to
   Stellar, with a throwaway key that pays the fee.

This works for lending, for taking back an offer, and for up to 50 USDC a day to a Stellar address
you have paid before. Other payments need a confirm code, which only our server may give. Once it has
been silent for 30 days, the tool makes the code itself. What it can't do is pay an email address,
because that takes a proof of the relay's secret.

## What the ledger sees

This is all of a sealed letter, for `Send 3 USDC to tunde@practice.test`:

| | |
|---|---|
| Provider | `practice.test`, and its public key |
| Account | `131d7d97…e3e7845d` |
| Request | Send 3.00 USDC to account `1027b0d9…9c3b35ed`, whose owner is at `practice.test` |
| Written | 24 December 2026, 14:21:41 UTC |
| ID | `180d6b63…a80a25eb`, which only this email has |
| Proof | 9,152 bytes |

So amounts are public, and so is which account pays which. The two email addresses aren't, and
neither is anything else in the email.

An account's name is a hash of the address and a secret code, or else anyone could hash a list of
addresses and look their accounts up. The relay makes all codes from one secret. The contract knows a
hash of that secret and every payment to an email address has to prove that it used it, so the relay
can't send money to an account that nobody knows about.

### Open letters

The mail contract also takes the email itself, and then does all the checking in Rust. That needs no
prover, but everyone can read the email. Open letters use other accounts than sealed ones, because
their names contain no secret.

## What's new here

On Stellar we found no other account that is controlled by email, sealed or not, and no lending rate
that is set by auction. OpenZeppelin planned an email verifier for Stellar and
[took it off its roadmap](https://github.com/OpenZeppelin/stellar-contracts/issues/902) in November
2026. The key list here uses the same function names as their DKIM registry.

Neither idea is new in itself. zkEmail's Email Wallet does the first on Ethereum testnets, and Term
Finance does the second on Ethereum. On Stellar, these are the closest:

- No Fake Alert and SwiftEx check emails with zero-knowledge proofs, to release an escrow and to
  recover a wallet.
- Bullet sends money to email addresses. Sesame recovers wallets with a Google or Apple login.
- TideMark, Rollbook and Radius lend from pools or in one-to-one deals.

## On testnet

| | |
|---|---|
| Mail | [CDAVHYQOTY2RJS2TYFK7IMA356WD7XZVORNWVOVNPEM7KSUKGXXP7P6H](https://stellar.expert/explorer/testnet/contract/CDAVHYQOTY2RJS2TYFK7IMA356WD7XZVORNWVOVNPEM7KSUKGXXP7P6H) |
| Seal | [CDHBMWAZ6RD5BFPSMBKPJVRMATXYPWBY6ALIV7SDO5IG7NRCTZOYX4JG](https://stellar.expert/explorer/testnet/contract/CDHBMWAZ6RD5BFPSMBKPJVRMATXYPWBY6ALIV7SDO5IG7NRCTZOYX4JG) |
| Auction | [CAGHTHKWJSGF72SWF66SYOBYETRG4YFCGYFNHGZHCDN2XJ5PBBL2LU2Z](https://stellar.expert/explorer/testnet/contract/CAGHTHKWJSGF72SWF66SYOBYETRG4YFCGYFNHGZHCDN2XJ5PBBL2LU2Z) |
| Test dollars | [CDKC6BJITK5Z5ZO7YZ4THN7FMTQOSYWOJZF6PLLJ3LGPC53QA2HOU5QF](https://stellar.expert/explorer/testnet/contract/CDKC6BJITK5Z5ZO7YZ4THN7FMTQOSYWOJZF6PLLJ3LGPC53QA2HOU5QF) |
| Test Treasury fund | [CBALTM5B5KAVOGQNI2H2MQRLW5ZJ4YVFJROHBHWTTEZH6PIECKSIMWLI](https://stellar.expert/explorer/testnet/contract/CBALTM5B5KAVOGQNI2H2MQRLW5ZJ4YVFJROHBHWTTEZH6PIECKSIMWLI) |

The payment from the table above: [`cc6dc482…`](https://stellar.expert/explorer/testnet/tx/cc6dc4829a40abd9920ede6d44ae30dc6a940f7d3a3b3f23c240d6727625336e).
An offer to lend, approved by a sealed letter: [`f116d553…`](https://stellar.expert/explorer/testnet/tx/f116d553749982ea4ba32e051a3fda6f4649421325dd74936016814f251ea588).

A transaction with a sealed letter takes 113 million CPU instructions, 28% of what one may use, and
the payments we made cost between 0.007 and 0.019 XLM in fees. Closing a full round of 100 offers
takes 1% of the limit. Making a proof takes 1.7 seconds on two processor cores and 200 MB of memory.

## What stops an attacker

Every row has a test in [`attacks.rs`](contracts/mail/tests/attacks.rs), for open letters, or
[`sealed.rs`](contracts/mail/tests/sealed.rs), for sealed ones. They go through Stellar's own
permission check, and the proofs in them are real. What the circuit refuses to prove is in
[`tests.nr`](circuit/src/tests.nr) and [`seal.test.ts`](test/seal.test.ts).

| Attack | What stops it |
|---|---|
| Change anything on a sealed letter | The proof is for the old facts, so it no longer fits |
| Change the email before it is sealed | The provider's signature no longer fits, so there is nothing to prove |
| Sign as someone who is at another provider | The sender's address has to be at the provider that signed, and its key has to be on the list |
| Use an email twice, or an old one | Emails are remembered for two days and refused after one |
| Write a used letter's ID as another number | Only the smallest way to write a number counts |
| Use an email for another call, amount or account | The request is compared with the exact call |
| Use a letter on another copy of the contracts | The proof names the address that the email was sent to |
| Get a command into a reply or an auto-reply | The whole subject has to match, so "Re:" is enough to refuse it |
| Copy yourself in to get hold of someone's email | Emails with a Cc or a second recipient are refused |
| Lower the rate someone asked for | It is part of the call that the email approves |
| Add a key for a provider | Only the admin can, everyone can see it, and it waits a day |

**The unsubscribe trick.** When you tap "Unsubscribe", a mail app can send an email from your
address, to a recipient and with a subject that the sender of the newsletter chose
([which apps do this](https://www.litmus.com/blog/why-an-unsubscribe-is-better-than-being-marked-as-spam)).
A spammer could use that to have you send us "Send 50 USDC to ...", with a perfectly good signature.
That is why the first payment to anyone new needs a code that only reaches your inbox. Someone you
have paid before could still try it, for up to the daily limit.

## What you have to trust

- **Your mail provider.** It could write emails in your name.
- **Your inbox.** Whoever can send from it can use your account, and can confirm payments too.
- **The list of provider keys.** A wrong key would let someone forge emails. One admin key manages
  the list. The same key sets the price of the test fund, and has no other power.
- **The proofs.** A mistake in the circuit or the verifier could let someone forge a letter. Neither
  our circuit nor the RSA library it uses has been fully audited. The verifier is a beta release;
  OpenZeppelin audited the version before. The setup behind the proofs is
  [Aztec's Ignition ceremony](https://github.com/AztecProtocol/ignition-verification), so there is
  none of our own to trust.
- **The relay, with your privacy.** It reads the headers of your emails. In their text it only looks
  for the ticket that the app puts there to show you your account. It knows whose account is whose,
  and its secret would let others look accounts up. In the app, only you see the names of the people
  you pay. Others who open your account there see what Stellar shows to everyone.

You don't have to trust the relay with your money. It can lose or delay an email, but it can't change
one or move anything. There is no upgrade function in any contract.

## What is mocked or unfinished

- The dollars and the Treasury fund are test tokens issued by us, and the fund's price is set by us.
- The borrower is our own program. It joins a round as soon as someone offers to lend.
- A day of a loan lasts 20 seconds on testnet, so a 30-day loan takes ten minutes.
- The practice inbox in the app uses a mail provider that we run, `practice.test`. The live mail
  contract trusts its key next to Gmail's. It can only sign for its own addresses.
- Letters in the practice inbox are kept in memory. After a restart of the server, it shows what
  Stellar recorded about the account instead. The accounts and the money are on the ledger and stay.
- Amounts are public on the ledger, and so is which account pays which.
- Only Gmail works. Outlook doesn't sign the "To" line, so its emails can't be tied to us. We
  haven't checked Yahoo and iCloud yet.
- If the fund lost more than 5% during a loan and the borrower didn't pay, lenders would share the
  loss.

## Using it from another contract

The published rate, with the volume behind it:

```
stellar contract invoke --network testnet --source <you> --id CAGHTHKWJSGF72SWF66SYOBYETRG4YFCGYFNHGZHCDN2XJ5PBBL2LU2Z -- last_rate --days 30
```

An email account answers `require_auth` like any other account, but only for calls that an email can
ask for: a dollar `transfer`, and `lend` and `cancel` on the auction. To add a command, add it to
[`command.nr`](circuit/src/command.nr) and to `Request` and `check` in the
[mail contract](contracts/mail/src).

## Development

The contracts need Rust with the `wasm32v1-none` target and the Stellar CLI 30.

```
cargo test                # contracts, including the attacks
stellar contract build
npm test                  # the server, with whole emails through the circuit
npm run check             # types
```

The contracts on testnet are built from this code. After a build with Rust 1.97 on Linux,
`sha256sum target/wasm32v1-none/release/post_*.wasm` gives the hashes in
[`deployment.json`](deployment.json).

The circuit needs [Noir](https://noir-lang.org) 1.0.0 and Barretenberg 6.1.0. Its key is part of the
seal contract, so it can be checked too:

```
cd circuit
nargo test
nargo compile
bb write_vk -t evm -b target/letter.json -o target
cmp target/vk letter.vk
```

`letter.json` is `target/letter.json` without what only a debugger needs:
`jq -c '{noir_version, abi, bytecode}' target/letter.json > letter.json`. A change to the circuit
changes its key. Then the contracts have to be deployed again, and the sealed letters that the
contract tests use have to be made again with `server/seal.ts`.

## Hosting

```
npm run deploy -- <address>    # once: contracts on testnet, deployment.json, .env
npm start                      # the page and the relay, on PORT or 3000
```

The server has to be Linux with glibc 2.34 or later (Ubuntu 22.04, Debian 12) or macOS, with 512 MB of
memory (`--liftoff-only` in the start command is there to stay below that). `ACCOUNT_SECRET` in
`.env` tells whose account is whose, so keep a copy of that file. The folder `data` holds the email
addresses of the accounts, and what moved in them. Stellar's public servers forget such details after
a week.

The server can be off for a while. When it starts again, it closes the rounds that were left open and
pays everyone in them.

Real email needs an address: one on your own domain, or a Gmail account that only Post uses. The
contracts only take emails that were sent to the address they were deployed with, so settle it before
that. Without one, the practice inbox still works.

**On your own domain or subdomain**, through [Resend](https://resend.com). The free plan carries 100
emails a day, counting both ways.

1. Add the domain there, switch on receiving, and put the DNS records that it lists on the domain.
   A name with a CNAME record can't have others, so connect the site with an A record, or give the
   mail a subdomain of its own.
2. Add a webhook for `email.received` that points to `/api/resend` on your server.
3. Make an API key with full access, because one for sending can't read what arrives. Put it and the
   webhook's secret in `.env`, as `RESEND_API_KEY` and `RESEND_WEBHOOK_SECRET`, and start.

**Through a Gmail account**

1. Turn on 2-Step Verification for it and make an
   [app password](https://support.google.com/accounts/answer/185833).
2. In Gmail's settings, add a filter for mail to this address: never send it to spam.
3. Put the app password in `.env` as `MAIL_PASSWORD`, and start.

## Credits

The pictures on the page are 3D scenes of our own, with brush strokes added by a program. The people
in them started from the [MakeHuman](https://github.com/makehumancommunity/mpfb2) body, which is
public domain. The statues in the hall are scans of real ones: Athena and Penelope from
[Three D Scans](https://threedscans.com), and Thorvaldsen's Dancing Girl and Maria Barjatinskaja by
[Geoffrey Marchal](https://sketchfab.com/geoffreymarchal)
([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). The typeface is Host Grotesk, under the
[Open Font License](web/font/LICENSE).

## License

The code is under the [MIT license](LICENSE). The pictures and the font keep the licenses named above
and in [`web/font`](web/font/LICENSE).
