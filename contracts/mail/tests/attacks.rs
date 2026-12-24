//! What other people can't do with it. One test for each way in.

mod world;

use post_mail::{Email, Error};
use soroban_sdk::auth::{Context, ContractContext};
use soroban_sdk::testutils::{MockAuth, MockAuthInvoke};
use soroban_sdk::{symbol_short, vec, Address, BytesN, IntoVal};
use world::{call, hash, mail_test, other_test, AsLetter, World, HOUR, USD};

const ADA: &str = "ada@mail.test";
const EVE: &str = "eve@mail.test";
const TUNDE: &str = "tunde@mail.test";

/// Ada has 200 dollars and has paid Tunde one of them.
fn world() -> (World, Address, Address, Address) {
    let w = World::new();
    let ada = w.account(ADA);
    w.introduce(ADA, TUNDE);
    let (eve, tunde) = (w.account(EVE), w.address(TUNDE));
    (w, ada, eve, tunde)
}

/// Fails the test if `email` moves a dollar from Ada to Tunde.
fn assert_useless(w: &World, email: &Email, reason: Error) {
    assert_eq!(w.refusal(email), Some(reason));
    let (ada, tunde) = (w.address(ADA), w.address(TUNDE));
    assert!(!w.send(&ada, &tunde, USD, email));
}

#[test]
fn a_changed_email_is_worthless() {
    let (w, ..) = world();
    let genuine = w.headers(ADA, "Send 1 USDC to tunde@mail.test");
    let signed = mail_test().sign(&w.env, &genuine);
    for (from, to) in [("Send 1 ", "Send 2 "), ("to:pay@", "to:Pay@"), ("Someone", "Somebody")] {
        let changed = mail_test().sign(&w.env, &genuine.replacen(from, to, 1));
        assert_ne!(changed.headers, signed.headers);
        let forged = Email { signature: signed.signature.clone(), ..changed };
        assert_useless(&w, &forged, Error::BadSignature);
    }
}

#[test]
fn an_email_must_be_signed_by_the_senders_own_provider() {
    let (w, ..) = world();
    let provider = other_test();
    let headers = w.headers(ADA, "Send 1 USDC to tunde@mail.test");

    // Another provider claims to be Ada's.
    assert_useless(&w, &provider.sign(&w.env, &headers), Error::UnknownKey);
    // It signs in its own name instead.
    let honest = headers.replace("d=mail.test", "d=other.test");
    assert_useless(&w, &provider.sign(&w.env, &honest), Error::WrongProvider);
    // It shows Ada's provider's key, but can't sign with it.
    let borrowed = Email { key: mail_test().key(&w.env), ..provider.sign(&w.env, &headers) };
    assert_useless(&w, &borrowed, Error::BadSignature);
}

#[test]
fn an_email_works_once() {
    let (w, ada, _, tunde) = world();
    let email = w.email(ADA, "Send 1 USDC to tunde@mail.test");
    assert!(w.send(&ada, &tunde, USD, &email));
    assert!(!w.send(&ada, &tunde, USD, &email));
    assert_eq!(w.hold(&email, "code1234"), Err(Error::AlreadyUsed));

    // Not even if the provider signs the same message a second time.
    let resigned = w.headers(ADA, "Send 1 USDC to tunde@mail.test");
    let first = mail_test().sign(&w.env, &resigned);
    let second = mail_test().sign(&w.env, &resigned.replace("s=1;", "s=2;"));
    assert!(w.send(&ada, &tunde, USD, &first));
    assert!(!w.send(&ada, &tunde, USD, &second));
}

#[test]
fn an_old_email_is_refused() {
    let (w, ..) = world();
    let email = w.email(ADA, "Send 1 USDC to tunde@mail.test");
    w.wait(24 * HOUR);
    assert_eq!(w.refusal(&email), None);
    w.wait(1);
    assert_useless(&w, &email, Error::Expired);

    let headers = w.headers(ADA, "Send 1 USDC to tunde@mail.test");
    let now = w.env.ledger().timestamp();
    let ahead = headers.replace(&format!("t={now}"), &format!("t={}", now + 301));
    assert_useless(&w, &mail_test().sign(&w.env, &ahead), Error::Expired);
}

#[test]
fn an_email_only_allows_what_it_says() {
    let (w, ada, eve, tunde) = world();
    let email = w.email(ADA, "Send 1 USDC to tunde@mail.test");
    assert!(!w.send(&ada, &tunde, 2 * USD, &email), "another amount");
    assert!(!w.send(&ada, &eve, USD, &email), "another recipient");

    // Another function, or another token.
    let args = (ada.clone(), tunde.clone(), USD, 1000u32).into_val(&w.env);
    w.approve(&ada, &email, &call(&w.usd.address, "approve", args));
    assert!(w.usd.try_approve(&ada, &tunde, &USD, &1000).is_err());
    w.give(&w.fund, &ada, USD);
    let args = (ada.clone(), tunde.clone(), USD).into_val(&w.env);
    w.approve(&ada, &email, &call(&w.fund.address, "transfer", args));
    assert!(w.fund.try_transfer(&ada, &tunde, &USD).is_err());

    assert!(w.send(&ada, &tunde, USD, &email), "the real one still works");
}

#[test]
fn an_email_only_speaks_for_its_sender() {
    let (w, ada, eve, tunde) = world();
    // Both have paid Tunde before, so only the sender's name is in the way.
    w.introduce(EVE, TUNDE);
    let from_eve = w.email(EVE, "Send 1 USDC to tunde@mail.test");
    assert!(!w.send(&ada, &tunde, USD, &from_eve));
    assert!(w.send(&eve, &tunde, USD, &from_eve));

    // The same goes for commands that don't name anyone.
    let args = (ada.clone(),).into_val(&w.env);
    w.approve(&ada, &w.email(EVE, "Cancel"), &call(&w.auction.address, "cancel", args));
    let refused = w.auction.try_cancel(&ada).unwrap_err();
    assert!(refused.is_err(), "got as far as the auction");
}

#[test]
fn a_lend_email_cannot_be_turned_into_a_payment() {
    let (w, ada, _, tunde) = world();
    let email = w.email(ADA, "Lend 20 USDC for 30 days at 4%");
    assert!(!w.send(&ada, &tunde, 20 * USD, &email));
    // Paying the auction without lending would lose the money.
    assert!(!w.send(&ada, &w.auction.address, 20 * USD, &email));

    // Nor can anyone lower the rate she asked for.
    let args = (ada.clone(), 30u32, 20 * USD, 1u32).into_val(&w.env);
    let into = (ada.clone(), w.auction.address.clone(), 20 * USD).into_val(&w.env);
    let transfer = [call(&w.usd.address, "transfer", into)];
    let lend = MockAuthInvoke { sub_invokes: &transfer, ..call(&w.auction.address, "lend", args) };
    w.approve(&ada, &email, &lend);
    assert!(w.auction.try_lend(&ada, &30, &(20 * USD), &1).is_err());
}

#[test]
fn only_the_relay_can_hold_payments_until_it_is_gone() {
    let (w, ada, _, _) = world();
    let code = hash(&w.env, "evescode");
    let hold = || w.mail.try_hold(&w.email(ADA, "Send 1 USDC to eve@mail.test").letter(), &code);
    w.wait(30 * 24 * HOUR);
    assert!(hold().is_err());

    // It is quiet, but still there.
    let invoke = call(&w.mail.address, "check_in", vec![&w.env]);
    w.env.mock_auths(&[MockAuth { address: &w.relay, invoke: &invoke }]);
    w.mail.check_in();
    w.env.set_auths(&[]);
    w.wait(30 * 24 * HOUR);
    assert!(hold().is_err());

    // Now it isn't. Ada can do without it.
    w.wait(1);
    assert!(hold().is_ok());
    assert!(w.send(&ada, &w.address(EVE), USD, &w.email(ADA, "Confirm evescode")));
    assert!(w.mail.try_check_in().is_err(), "someone else checked in");
}

#[test]
fn replies_forwards_and_auto_replies_are_not_commands() {
    let (w, ..) = world();
    for subject in [
        "Re: Send 1 USDC to tunde@mail.test",
        "Fwd: Send 1 USDC to tunde@mail.test",
        "Automatic reply: Send 1 USDC to tunde@mail.test",
        "Send 1 USDC to tunde@mail.test, thanks",
    ] {
        assert_useless(&w, &w.email(ADA, subject), Error::NotACommand);
    }
}

/// Tapping "Unsubscribe" can make a mail app send an email from your address,
/// with a recipient and subject that the spammer chose.
#[test]
fn the_unsubscribe_trick_gets_nothing() {
    let (w, ada, eve, _) = world();
    let tricked = w.email(ADA, "Send 20 USDC to eve@mail.test");
    assert!(!w.send(&ada, &eve, 20 * USD, &tricked), "paid a stranger at once");

    // The relay asks Ada to confirm. Eve doesn't see the code, and guessing
    // would take another tricked email for every try.
    w.hold(&tricked, "k3v9x2mq").unwrap();
    assert!(!w.send(&ada, &eve, 20 * USD, &w.email(ADA, "Confirm aaaaaaaa")));
    // Nobody but the relay can choose the code.
    let again = w.email(ADA, "Send 20 USDC to eve@mail.test");
    w.env.set_auths(&[]);
    assert!(w.mail.try_hold(&again.letter(), &hash(&w.env, "aaaaaaaa")).is_err());
    assert_eq!(w.usd.balance(&eve), 200 * USD);
}

#[test]
fn a_confirm_code_is_for_one_person_one_payment_and_one_hour() {
    let (w, ada, eve, _) = world();
    let request = |code: &str| {
        w.hold(&w.email(ADA, "Send 20 USDC to eve@mail.test"), code).unwrap();
    };
    request("firstone");
    assert!(!w.send(&eve, &eve, 20 * USD, &w.email(EVE, "Confirm firstone")));
    assert!(!w.send(&ada, &eve, 21 * USD, &w.email(ADA, "Confirm firstone")));
    assert!(w.send(&ada, &eve, 20 * USD, &w.email(ADA, "Confirm firstone")));
    assert!(!w.send(&ada, &eve, 20 * USD, &w.email(ADA, "Confirm firstone")));

    request("tooslow1");
    w.wait(HOUR + 1);
    assert!(!w.send(&ada, &eve, 20 * USD, &w.email(ADA, "Confirm tooslow1")));
}

#[test]
fn copies_and_other_recipients_are_refused() {
    let (w, ..) = world();
    let headers = w.headers(ADA, "Send 1 USDC to tunde@mail.test");
    let sign = |from: &str, to: &str| mail_test().sign(&w.env, &headers.replacen(from, to, 1));
    let to = "to:pay@post.test\r\n";
    let copied = sign(to, "to:pay@post.test\r\ncc:eve@mail.test\r\n");
    assert_useless(&w, &copied, Error::Copied);
    let two = sign(to, "to:pay@post.test, eve@mail.test\r\n");
    assert_useless(&w, &two, Error::BadAddress);
    assert_useless(&w, &sign(to, "to:eve@mail.test\r\n"), Error::NotToUs);
    assert_useless(&w, &sign(to, ""), Error::NotSigned);
}

#[test]
fn money_never_goes_where_nobody_can_use_it() {
    let (w, ..) = world();
    for (to, reason) in [
        ("tunde@unknown.test", Error::UnknownProvider),
        ("tunde+shop@mail.test", Error::BadAddress),
        ("tunde", Error::BadAddress),
        ("CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWM", Error::BadAddress),
        ("cas3j7gylgxmf6tdjbbyyse3hq6bbsmlnuq34t6tzmymw2evh34xowma", Error::BadAddress),
    ] {
        let email = w.email(ADA, &format!("Send 1 USDC to {to}"));
        assert_eq!(w.refusal(&email), Some(reason), "{to}");
    }
    // One wrong letter in a Stellar address.
    let typo = "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMB";
    assert!(w.mail.try_read(&w.email(ADA, &format!("Send 1 USDC to {typo}")).letter()).is_err());
}

#[test]
fn provider_keys_wait_before_they_count_and_stop_at_once() {
    let (w, ..) = world();
    let provider = other_test();
    let (domain, key) = (hash(&w.env, provider.domain), provider.key_hash(&w.env));
    let email = |w: &World| provider.sign(&w.env, &w.headers("bola@other.test", "Balance"));

    assert!(w.mail.try_set_dkim_public_key_hash(&domain, &key).is_err(), "not the admin");
    w.env.mock_all_auths();
    w.mail.set_dkim_public_key_hash(&domain, &key);
    assert_eq!(w.refusal(&email(&w)), Some(Error::UnknownKey));
    w.wait(24 * HOUR);
    assert_eq!(w.refusal(&email(&w)), None);

    w.mail.revoke_dkim_public_key_hash(&domain, &key);
    assert!(!w.mail.is_key_hash_valid(&domain, &key));
    assert_eq!(w.refusal(&email(&w)), Some(Error::UnknownKey));
}

#[test]
fn nobody_can_use_up_someone_elses_email() {
    let (w, ada, _, tunde) = world();
    let email = w.email(ADA, "Send 1 USDC to tunde@mail.test");
    // Exactly what the account would ask, but asked by a stranger.
    let transfer = Context::Contract(ContractContext {
        contract: w.usd.address.clone(),
        fn_name: symbol_short!("transfer"),
        args: (ada.clone(), tunde.clone(), USD).into_val(&w.env),
    });
    w.env.set_auths(&[]);
    assert!(w.mail.try_check(&ada, &email.letter(), &vec![&w.env, transfer]).is_err());
    assert!(w.send(&ada, &tunde, USD, &email));
}

#[test]
fn oversized_mail_is_refused() {
    let (w, ..) = world();
    let headers = format!("x-filler:{}\r\n{}", "a".repeat(4096), w.headers(ADA, "Balance"));
    assert_eq!(w.refusal(&mail_test().sign(&w.env, &headers)), Some(Error::Malformed));
    let empty = Email {
        headers: soroban_sdk::Bytes::new(&w.env),
        signature: BytesN::from_array(&w.env, &[0; 256]),
        key: BytesN::from_array(&w.env, &[0; 256]),
    };
    assert_eq!(w.refusal(&empty), Some(Error::Malformed));
}
