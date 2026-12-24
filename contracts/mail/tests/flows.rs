//! What people can do with an email account.

mod world;

use post_mail::{Action, Payment};
use soroban_sdk::{testutils::MockAuthInvoke, Address, IntoVal};
use world::{call, hash, AsLetter, World, HOUR, ROUND, USD};

const ADA: &str = "ada@mail.test";
const TUNDE: &str = "tunde@mail.test";

#[test]
fn a_first_payment_takes_two_emails() {
    let w = World::new();
    let (ada, tunde) = (w.account(ADA), w.address(TUNDE));

    let request = w.email(ADA, "Send 60.50 USDC to tunde@mail.test");
    let amount = 60 * USD + USD / 2;
    assert_eq!(w.mail.read(&request.letter()).action, Action::Send(tunde.clone(), amount));
    assert!(!w.send(&ada, &tunde, amount, &request), "goes through without asking");

    w.hold(&request, "k3v9x2mq").unwrap();
    let held = w.mail.held(&ada, &hash(&w.env, "k3v9x2mq"));
    assert_eq!(held, Some(Payment { to: tunde.clone(), amount }));

    // Mail apps may change the case of what they fill in.
    assert!(w.send(&ada, &tunde, amount, &w.email(ADA, "confirm K3V9X2MQ")));
    assert_eq!(w.usd.balance(&ada), 200 * USD - amount);
    assert!(w.mail.has_paid(&ada, &tunde));
    // Tunde has no account yet. The money waits at his address.
    assert_eq!(w.usd.balance(&tunde), amount);
}

#[test]
fn people_you_know_are_paid_at_once_up_to_a_daily_limit() {
    let w = World::new();
    let (ada, tunde) = (w.account(ADA), w.address(TUNDE));
    w.introduce(ADA, TUNDE);

    let send = |dollars: i128| {
        let email = w.email(ADA, &format!("Send {dollars} USDC to tunde@mail.test"));
        w.send(&ada, &tunde, dollars * USD, &email)
    };
    assert!(send(30));
    assert!(send(20));
    assert!(!send(1), "went over 50 in a day");
    w.wait(24 * HOUR);
    assert!(send(50));
    assert_eq!(w.usd.balance(&tunde), 101 * USD);
}

#[test]
fn money_can_leave_to_any_stellar_address() {
    let w = World::new();
    let ada = w.account(ADA);
    let wallet =
        Address::from_str(&w.env, "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA");
    let subject = format!("Send 10 USDC to {}", wallet.to_string());
    w.hold(&w.email(ADA, &subject), "code1234").unwrap();
    assert!(w.send(&ada, &wallet, 10 * USD, &w.email(ADA, "Confirm code1234")));
    assert_eq!(w.usd.balance(&wallet), 10 * USD);
}

#[test]
fn dollars_lent_by_email_come_back_with_interest() {
    let w = World::new();
    let ada = w.account(ADA);
    let amount = 150 * USD;

    // Lending, with the transfer into the auction as part of the same approval.
    let args = (ada.clone(), 30u32, amount, 400u32).into_val(&w.env);
    let into = (ada.clone(), w.auction.address.clone(), amount).into_val(&w.env);
    let transfer = [call(&w.usd.address, "transfer", into)];
    let lend = MockAuthInvoke { sub_invokes: &transfer, ..call(&w.auction.address, "lend", args) };
    w.approve(&ada, &w.email(ADA, "Lend 150 USDC for 30 days at 4%"), &lend);
    let round = w.auction.lend(&ada, &30, &amount, &400);
    assert_eq!(w.usd.balance(&ada), 50 * USD);

    // A borrower with an ordinary wallet.
    let treasury = w.relay.clone();
    w.give(&w.fund, &treasury, 1_000 * USD);
    w.give(&w.usd, &treasury, 10 * USD);
    w.env.mock_all_auths();
    w.auction.borrow(&treasury, &30, &(500 * USD), &475);
    w.wait(ROUND);
    assert_eq!(w.auction.close(&30, &round).rate, 475);
    let (first, none) = (soroban_sdk::vec![&w.env, 0], soroban_sdk::vec![&w.env]);
    w.auction.pay_out(&30, &round, &first, &first);
    w.wait(30 * 24 * HOUR);
    w.auction.repay(&30, &round, &0);
    w.auction.pay_out(&30, &round, &first, &none);

    // 150 dollars at 4.75% for 30 days earns 58 cents.
    assert_eq!(w.usd.balance(&ada), 200 * USD + 5_856_164);
}

#[test]
fn an_offer_can_be_cancelled_by_email() {
    let w = World::new();
    let ada = w.account(ADA);
    let args = (ada.clone(), 90u32, 20 * USD, 300u32).into_val(&w.env);
    let into = (ada.clone(), w.auction.address.clone(), 20 * USD).into_val(&w.env);
    let transfer = [call(&w.usd.address, "transfer", into)];
    let lend = MockAuthInvoke { sub_invokes: &transfer, ..call(&w.auction.address, "lend", args) };
    w.approve(&ada, &w.email(ADA, "Lend 20 USDC for 90 days at 3%"), &lend);
    w.auction.lend(&ada, &90, &(20 * USD), &300);

    let args = (ada.clone(),).into_val(&w.env);
    w.approve(&ada, &w.email(ADA, "Cancel"), &call(&w.auction.address, "cancel", args));
    w.auction.cancel(&ada);
    assert_eq!(w.usd.balance(&ada), 200 * USD);
}

#[test]
fn every_spelling_of_a_gmail_address_is_one_account() {
    let w = World::new();
    let name = post_core::mail::AccountName::new(b"Ada.Obi+shop@Gmail.com").unwrap();
    let name = std::str::from_utf8(name.as_bytes()).unwrap();
    assert_eq!(w.address(name), w.address("adaobi@gmail.com"));
}
