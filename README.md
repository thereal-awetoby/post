# Post

A dollar savings account that lives in your email inbox, on Stellar.

You send an email, and the subject line is the instruction:

```
Send 25 USDC to tunde@gmail.com
Lend 150 USDC for 30 days at 3%
```

Gmail signs every email it sends out. Your account is a Stellar smart account that takes that
signature as its own: it checks it on the ledger, reads the subject, and approves exactly that call
and nothing else. There is no app, wallet or seed phrase.

Idle dollars earn interest in an auction. Lenders name the lowest rate they accept and borrowers the
highest they would pay. When a round closes, everyone in it gets the same rate, and that rate is
published on Stellar for other contracts to read. Loans are covered by tokenized Treasury funds.

It runs on Stellar's test network.

## Try it

You need Node 22.18 or later, and nothing else.

```
npm install
npm run demo
```

This puts a fresh copy of the contracts on testnet, makes up a mail provider with two users, and
plays the whole story: opening an account, paying someone, five attacks, and a loan from offer to
interest. It takes about three minutes and prints a link to every transaction.

For the page, with a practice inbox that works like real email:

```
npm run deploy -- pay@post.test
npm start
```

Open http://localhost:3000. After your first payment, the page shows the signed email behind it.
Change a word, hand it to the contract, and see which check refuses it.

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
2. It sends the transaction the email asks for. A payment is a plain `transfer` on the dollar token.
3. The token asks the sender's account to approve, as it would ask any account. This account is a
   contract, and the signature it receives is the email.
4. The account shows the email and the pending calls to the mail contract. That checks the
   provider's RSA signature, that the email was sent to us, that it is less than a day old and
   unused, and that its subject asks for exactly these calls.
5. The first payment to someone new needs a second email. The relay mails a random code to the
   sender, and only an email from the same person with that code releases the money. After that, up
   to 50 USDC a day goes through at once.

| Contract | What it does |
|---|---|
| [`account`](contracts/account/src/lib.rs) | One for each email address. Its address follows from a hash of the email address, so it can be paid before it exists |
| [`mail`](contracts/mail/src/lib.rs) | Decides whether an email approves a call. Holds the providers' keys, the used emails and the limits |
| [`auction`](contracts/auction/src/lib.rs) | Rounds, loans and published rates. Any Stellar address can lend or borrow |
| [`faucet`](contracts/faucet/src/lib.rs) | Opens accounts with test dollars. For test networks only |
| [`core`](contracts/core/src) | What the others share and what never touches the ledger: RSA, the email reader, the commands, the auction's sums |

The [`server`](server) folder holds the relay, the page, and the program that closes rounds. The
relay has one special right: it chooses the codes for confirm emails. Everything else it does can be
done by anyone.

## What's new here

On Stellar we found no other account that is controlled by signed email, and no lending rate that is
set by auction. OpenZeppelin planned an email verifier for Stellar and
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
| Mail | [CDBJJDLE4K34G5PKNLGMX2OCAFMGNAS5W6ETGYNGB3NM4XP3ZJ64KMLM](https://stellar.expert/explorer/testnet/contract/CDBJJDLE4K34G5PKNLGMX2OCAFMGNAS5W6ETGYNGB3NM4XP3ZJ64KMLM) |
| Auction | [CD5L72G7DC7GCMD37WV4P46UHXEFF3YHOGPSPPUEFMMAVSCATB37IB5B](https://stellar.expert/explorer/testnet/contract/CD5L72G7DC7GCMD37WV4P46UHXEFF3YHOGPSPPUEFMMAVSCATB37IB5B) |
| Test dollars | [CB43VJXG4M6M5S2PMBLLFTL7IB7CO5EFIQA5GIPUFSYGPGGHD3YWDHC2](https://stellar.expert/explorer/testnet/contract/CB43VJXG4M6M5S2PMBLLFTL7IB7CO5EFIQA5GIPUFSYGPGGHD3YWDHC2) |
| Test Treasury fund | [CAPLUGE3NKIQDGDVUMD2CZZNU7F7W3H2QFQFEUMP3KVSY75KORO2SSDC](https://stellar.expert/explorer/testnet/contract/CAPLUGE3NKIQDGDVUMD2CZZNU7F7W3H2QFQFEUMP3KVSY75KORO2SSDC) |

A payment approved by an email: [`ac249ac0…`](https://stellar.expert/explorer/testnet/tx/ac249ac0b0b5fd70b57d1262dd3587ad529ff8ff952c72808178dfb76f869cc3).
An offer to lend, approved by an email: [`85ee21dd…`](https://stellar.expert/explorer/testnet/tx/85ee21dd779e4f3078f2845f4b87ec2033385c7e94bea6d9628c0b240698628e).

Checking an email takes 29 million CPU instructions, 7% of what a transaction may use. A payment
costs about 0.02 XLM in fees. Closing a full round of 100 offers takes 1% of the limit.

## What stops an attacker

Every row has a test in [`attacks.rs`](contracts/mail/tests/attacks.rs) that goes through Stellar's
own permission check.

| Attack | What stops it |
|---|---|
| Change the amount or the recipient on the way | The provider's signature no longer fits |
| Sign as someone who is at another provider | The sender's address has to be at the provider that signed, and its key has to be on the list |
| Use an email twice, or an old one | Emails are remembered for two days and refused after one |
| Use an email for another call, amount or account | The subject is compared with the exact call |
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

You don't have to trust the relay. It can lose or delay an email, but it can't change one or move
money. There is no upgrade function in any contract.

## What is mocked or unfinished

- The dollars and the Treasury fund are test tokens issued by us, and the fund's price is set by us.
- The borrower is our own program. It joins a round as soon as someone offers to lend.
- A day of a loan lasts 20 seconds on testnet, so a 30-day loan takes ten minutes.
- The practice inbox on the page uses a mail provider that we run, `practice.test`. The live mail
  contract trusts its key next to Gmail's. It can only sign for its own addresses.
- Letters in the practice inbox are kept in memory, so a restart of the server clears them. The
  accounts and the money are on the ledger and stay.
- Email addresses, subjects and amounts are public on the ledger. Hiding them takes a zero-knowledge
  proof of the email, which isn't built.
- Only Gmail works. Outlook doesn't sign the "To" line, so its emails can't be tied to us. We
  haven't checked Yahoo and iCloud yet.
- If the fund lost more than 5% during a loan and the borrower didn't pay, lenders would share the
  loss.

## Using it from another contract

The published rate, with the volume behind it:

```
stellar contract invoke --network testnet --source <you> --id CD5L72G7DC7GCMD37WV4P46UHXEFF3YHOGPSPPUEFMMAVSCATB37IB5B -- last_rate --days 30
```

An email account answers `require_auth` like any other account, but only for calls that an email can
ask for: a dollar `transfer`, and `lend` and `cancel` on the auction. To add a command, add it to
[`command.rs`](contracts/core/src/command.rs) and to `check` in the
[mail contract](contracts/mail/src/lib.rs).

## Development

The contracts need Rust with the `wasm32v1-none` target and the Stellar CLI 30.

```
cargo test                # contracts, including the attacks
stellar contract build
npm test                  # the server
npm run check             # types
```

The contracts on testnet are built from this code. After a build with Rust 1.97 on Linux,
`sha256sum target/wasm32v1-none/release/post_*.wasm` gives the hashes in
[`deployment.json`](deployment.json).

## Hosting

```
npm run deploy -- pay@your.domain    # once: contracts on testnet, deployment.json, .env
npm start                            # the page and the relay, on PORT or 3000
```

For real email, add the domain at [Resend](https://resend.com), switch on receiving, and point a
webhook for `email.received` at `/api/resend`. Then add `RESEND_API_KEY` and
`RESEND_WEBHOOK_SECRET` to `.env`. Without them the practice inbox still works.

## Credits

The vault, the letters and the seal on the page are our own 3D renders. The fonts are Marcellus and
Atkinson Hyperlegible Next, both under the [Open Font License](web/font/LICENSE).
