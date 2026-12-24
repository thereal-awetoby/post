//! Sealed letters: the ledger gets a proof of what an email says, and nothing
//! else about it.

mod world;

use post_mail::{Action, Config, Error, Letter, Mail, MailClient, Recipient, Request, Sealed};
use soroban_sdk::testutils::{Address as _, MockAuthInvoke};
use soroban_sdk::{vec, Address, Bytes, BytesN, IntoVal};
use world::{call, hash, other_test, sealed, AsLetter, World, HOUR, USD};

const CODE: &str = "k3v9x2mqk3v9x2mq";

/// Opens the account of whoever wrote this letter.
fn account_of(w: &World, letter: &Sealed) -> Address {
    w.fund(&letter.name)
}

#[test]
fn a_payment_takes_the_same_two_emails() {
    let w = World::new();
    let (send, confirm) = (sealed(&w.env, "send"), sealed(&w.env, "confirm"));
    let ada = account_of(&w, &send);
    let Action::Send(tunde, amount) = w.mail.read(&send.letter()).action else {
        panic!("not a payment");
    };
    assert_eq!(amount, 60 * USD + USD / 2);
    assert!(!w.send(&ada, &tunde, amount, &send), "goes through without asking");

    w.hold(&send, CODE).unwrap();
    assert!(w.send(&ada, &tunde, amount, &confirm));
    assert_eq!(w.usd.balance(&tunde), amount);
    assert_eq!(w.usd.balance(&ada), 200 * USD - amount);

    // Now that Ada knows him, one is enough. Both letters name the same account.
    assert!(w.send(&ada, &tunde, 5 * USD, &sealed(&w.env, "again")));
}

#[test]
fn money_can_leave_to_any_stellar_address() {
    let w = World::new();
    let (send, confirm) = (sealed(&w.env, "stellar"), sealed(&w.env, "confirm"));
    let ada = account_of(&w, &send);
    let wallet =
        Address::from_str(&w.env, "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA");
    w.hold(&send, CODE).unwrap();
    assert!(w.send(&ada, &wallet, 10 * USD, &confirm));
    assert_eq!(w.usd.balance(&wallet), 10 * USD);
}

#[test]
fn lending_and_cancelling_work_too() {
    let w = World::new();
    let lend = sealed(&w.env, "lend");
    let (ada, amount) = (account_of(&w, &lend), 150 * USD);
    let args = (ada.clone(), 30u32, amount, 400u32).into_val(&w.env);
    let into = (ada.clone(), w.auction.address.clone(), amount).into_val(&w.env);
    let transfer = [call(&w.usd.address, "transfer", into)];
    let invoke =
        MockAuthInvoke { sub_invokes: &transfer, ..call(&w.auction.address, "lend", args) };
    w.approve(&ada, &lend, &invoke);
    w.auction.lend(&ada, &30, &amount, &400);
    assert_eq!(w.usd.balance(&ada), 50 * USD);

    let args = (ada.clone(),).into_val(&w.env);
    let cancel = call(&w.auction.address, "cancel", args);
    w.approve(&ada, &sealed(&w.env, "eve"), &cancel);
    assert!(w.auction.try_cancel(&ada).is_err(), "Eve cancelled it");
    w.approve(&ada, &sealed(&w.env, "cancel"), &cancel);
    w.auction.cancel(&ada);
    assert_eq!(w.usd.balance(&ada), 200 * USD);
}

#[test]
fn a_letter_that_says_anything_else_is_refused() {
    let w = World::new();
    let genuine = sealed(&w.env, "send");
    assert_eq!(w.refusal(&genuine), None);
    let eve = sealed(&w.env, "eve");
    let wallet = Recipient::Stellar(Address::generate(&w.env));
    let Request::Send(tunde, cents) = genuine.request.clone() else { panic!("not a payment") };

    let change = |alter: &dyn Fn(&mut Sealed)| {
        let mut letter = genuine.clone();
        alter(&mut letter);
        w.refusal(&letter)
    };
    let bad = Some(Error::BadProof);
    let to_eve = Recipient::Email(eve.name.clone(), genuine.domain.clone());
    assert_eq!(change(&|l| l.request = Request::Send(tunde.clone(), cents + 1)), bad);
    assert_eq!(change(&|l| l.request = Request::Send(to_eve.clone(), cents)), bad);
    assert_eq!(change(&|l| l.request = Request::Send(wallet.clone(), cents)), bad);
    assert_eq!(change(&|l| l.request = Request::Lend(30, cents, 400)), bad);
    assert_eq!(change(&|l| l.request = Request::Cancel), bad);
    assert_eq!(change(&|l| l.name = eve.name.clone()), bad);
    assert_eq!(change(&|l| l.id = eve.id.clone()), bad);
    assert_eq!(change(&|l| l.signed_at += 1), bad);
    assert_eq!(change(&|l| l.proof = eve.proof.clone()), bad);
    assert_eq!(change(&|l| l.proof.set(5000, l.proof.get(5000).unwrap() ^ 1)), bad);
    assert_eq!(change(&|l| l.proof = Bytes::new(&w.env)), bad);

    // The provider and its key have to belong together before the proof counts.
    let gmail = Bytes::from_slice(&w.env, b"gmail.com");
    assert_eq!(change(&|l| l.domain = gmail.clone()), Some(Error::UnknownKey));
    assert_eq!(change(&|l| l.key = other_test().key(&w.env)), Some(Error::UnknownKey));
    assert_eq!(change(&|l| l.key = world::mail_test().key(&w.env)), bad);
    // Spelled differently, the provider is the same one, but not in the proof.
    let shouted = Bytes::from_slice(&w.env, b"MAIL.test");
    assert_eq!(change(&|l| l.domain = shouted.clone()), bad);
}

#[test]
fn an_email_works_once() {
    let w = World::new();
    let (send, confirm) = (sealed(&w.env, "send"), sealed(&w.env, "confirm"));
    account_of(&w, &send);
    w.hold(&send, CODE).unwrap();
    assert_eq!(w.refusal(&send), Some(Error::AlreadyUsed));
    assert_eq!(w.refusal(&confirm), None);

    // Numbers in a proof wrap around at this one. The same ID, written as a
    // larger number, must not pass for a new one.
    let wrap = "30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001";
    let id = BytesN::from_array(&w.env, &world::add(&send.id.to_array(), wrap));
    assert_eq!(w.refusal(&Sealed { id, ..send }), Some(Error::BadProof));
}

#[test]
fn an_old_email_is_refused() {
    let w = World::new();
    let letter = sealed(&w.env, "send");
    w.wait(24 * HOUR);
    assert_eq!(w.refusal(&letter), None);
    w.wait(1);
    assert_eq!(w.refusal(&letter), Some(Error::Expired));
}

#[test]
fn a_provider_can_lose_our_trust() {
    let w = World::new();
    let letter = sealed(&w.env, "send");
    let key_hash = w.env.crypto().sha256(letter.key.as_ref()).to_bytes();
    w.env.mock_all_auths();
    w.mail.revoke_dkim_public_key_hash(&hash(&w.env, "mail.test"), &key_hash);
    assert_eq!(w.refusal(&letter), Some(Error::UnknownKey));
}

#[test]
fn money_only_goes_where_someone_can_reach_it() {
    let w = World::new();
    assert_eq!(w.refusal(&sealed(&w.env, "elsewhere")), Some(Error::UnknownProvider));
}

#[test]
fn a_letter_only_counts_where_it_was_sent() {
    let w = World::new();
    let letter = sealed(&w.env, "send");
    let key_hash = w.env.crypto().sha256(letter.key.as_ref()).to_bytes();
    let keys = vec![&w.env, (hash(&w.env, "mail.test"), key_hash)];
    let refusal = |config: Config| {
        let mail = MailClient::new(&w.env, &w.env.register(Mail, (config, keys.clone())));
        mail.try_read(&Letter::Sealed(letter.clone())).err().map(|error| error.unwrap())
    };
    let config = w.mail.config();
    assert_eq!(refusal(config.clone()), None);
    let pay_to = Bytes::from_slice(&w.env, b"pay@elsewhere.test");
    assert_eq!(refusal(Config { pay_to, ..config.clone() }), Some(Error::BadProof));
    // With another secret, the money would go to an account nobody knows about.
    let secret_commitment = letter.id.clone();
    assert_eq!(refusal(Config { secret_commitment, ..config }), Some(Error::BadProof));
}
