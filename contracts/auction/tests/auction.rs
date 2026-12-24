use post_auction::{Auction, AuctionClient, Config, Error, Stage};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Env, Vec,
};

const USD: i128 = 10_000_000;
const ROUND: u64 = 600;
const DAY: u64 = 86_400;

struct World {
    env: Env,
    auction: AuctionClient<'static>,
    usd: TokenClient<'static>,
    fund: TokenClient<'static>,
}

impl World {
    fn new() -> Self {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(1_800_000_000);
        let admin = Address::generate(&env);
        let usd = env.register_stellar_asset_contract_v2(admin.clone()).address();
        let fund = env.register_stellar_asset_contract_v2(admin.clone()).address();
        let config = Config {
            admin,
            usd: usd.clone(),
            fund: fund.clone(),
            round_seconds: ROUND,
            day_seconds: DAY,
        };
        let auction = env.register(Auction, (config, USD));
        World {
            auction: AuctionClient::new(&env, &auction),
            usd: TokenClient::new(&env, &usd),
            fund: TokenClient::new(&env, &fund),
            env,
        }
    }

    /// Someone who holds 10,000 of each token.
    fn person(&self) -> Address {
        let who = Address::generate(&self.env);
        for token in [&self.usd, &self.fund] {
            StellarAssetClient::new(&self.env, &token.address).mint(&who, &(10_000 * USD));
        }
        who
    }

    fn dollars(&self, who: &Address) -> i128 {
        self.usd.balance(who) - 10_000 * USD
    }

    fn tokens(&self, who: &Address) -> i128 {
        self.fund.balance(who) - 10_000 * USD
    }

    fn wait(&self, seconds: u64) {
        let now = self.env.ledger().timestamp();
        self.env.ledger().set_timestamp(now + seconds);
    }

    fn all(&self, count: u32) -> Vec<u32> {
        Vec::from_iter(&self.env, 0..count)
    }

    fn pay_everyone(&self, days: u32, round: u64) {
        let book = self.auction.round(&days, &round).unwrap();
        let (lends, borrows) = (self.all(book.lends.len()), self.all(book.borrows.len()));
        self.auction.pay_out(&days, &round, &lends, &borrows);
    }
}

#[test]
fn a_loan_from_start_to_finish() {
    let w = World::new();
    let (ada, tunde, treasury) = (w.person(), w.person(), w.person());

    let round = w.auction.lend(&ada, &30, &(200 * USD), &400);
    w.auction.lend(&tunde, &30, &(100 * USD), &600);
    w.auction.borrow(&treasury, &30, &(150 * USD), &500);
    assert_eq!(w.dollars(&ada), -200 * USD);
    // 150 dollars, plus interest at 5% for 30 days, plus 5%, rounded up.
    let locked = 1_581_472_604;
    assert_eq!(w.tokens(&treasury), -locked);

    w.wait(ROUND);
    let closing = w.auction.close(&30, &round);
    // Ada had more to lend than was asked for, so her rate is the closing rate.
    assert_eq!((closing.rate, closing.volume), (400, 150 * USD));
    let published = w.auction.last_rate(&30).unwrap();
    assert_eq!((published.rate, published.volume, published.round), (400, 150 * USD, round));

    w.pay_everyone(30, round);
    assert_eq!(w.dollars(&treasury), 150 * USD);
    assert_eq!(w.dollars(&ada), -150 * USD);
    assert_eq!(w.dollars(&tunde), 0);

    // Asking again doesn't pay anyone twice.
    w.pay_everyone(30, round);
    assert_eq!(w.dollars(&treasury), 150 * USD);
    assert_eq!(w.dollars(&ada), -150 * USD);

    w.wait(30 * DAY);
    let interest = 4_931_507; // 49 cents
    assert_eq!(w.auction.repay(&30, &round, &0), 150 * USD + interest);
    assert_eq!(w.tokens(&treasury), 0);
    assert_eq!(w.auction.try_repay(&30, &round, &0), Err(Ok(Error::NotRunning)));

    w.pay_everyone(30, round);
    assert_eq!(w.dollars(&ada), interest - 1);
    assert_eq!(w.dollars(&treasury), -interest);
    assert_eq!(w.usd.balance(&w.auction.address), 1);
}

#[test]
fn a_late_loan_is_covered_by_its_collateral() {
    let w = World::new();
    let (ada, tunde, good, bad, buyer) =
        (w.person(), w.person(), w.person(), w.person(), w.person());
    let round = w.auction.lend(&ada, &30, &(300 * USD), &400);
    w.auction.lend(&tunde, &30, &(100 * USD), &400);
    w.auction.borrow(&good, &30, &(300 * USD), &500);
    w.auction.borrow(&bad, &30, &(100 * USD), &500);
    w.wait(ROUND);
    w.auction.close(&30, &round);
    w.pay_everyone(30, round);
    let closing = w.auction.round(&30, &round).unwrap();

    // Three quarters of the money comes back, and so does that share for each.
    w.auction.repay(&30, &round, &0);
    w.pay_everyone(30, round);
    let is_about = |a: i128, b: i128| assert!((a - b).abs() <= 1, "{a} is not {b}");
    is_about(w.dollars(&ada), closing.owed * 9 / 16 - 300 * USD);
    is_about(w.dollars(&tunde), closing.owed * 3 / 16 - 100 * USD);

    // The other loan can't be touched before it is a day late.
    w.env.ledger().set_timestamp(closing.due + DAY);
    let early = w.auction.try_buy_collateral(&buyer, &30, &round, &1);
    assert_eq!(early, Err(Ok(Error::NotLate)));
    w.wait(1);
    let paid = w.auction.buy_collateral(&buyer, &30, &round, &1);
    assert!(w.tokens(&buyer) > paid, "the tokens are worth more than the debt");
    assert_eq!(w.auction.round(&30, &round).unwrap().borrows.get(1).unwrap().stage, Stage::Ended);

    w.pay_everyone(30, round);
    assert!(w.dollars(&ada) > 0 && w.dollars(&tunde) > 0);
    assert_eq!(w.fund.balance(&w.auction.address), 0);
}

#[test]
fn offers_can_be_taken_back_until_the_round_ends() {
    let w = World::new();
    let (ada, treasury) = (w.person(), w.person());
    w.auction.lend(&ada, &30, &(50 * USD), &400);
    w.auction.lend(&ada, &90, &(60 * USD), &400);
    let round = w.auction.borrow(&treasury, &30, &(50 * USD), &500);

    w.auction.cancel(&ada);
    assert_eq!(w.dollars(&ada), 0);
    assert_eq!(w.auction.try_cancel(&ada), Err(Ok(Error::NothingToCancel)));

    // The other side is still there, and gets its tokens back unmatched.
    w.wait(ROUND);
    assert_eq!(w.auction.try_cancel(&treasury), Err(Ok(Error::NothingToCancel)));
    assert_eq!(w.auction.close(&30, &round).volume, 0);
    w.pay_everyone(30, round);
    assert_eq!((w.dollars(&treasury), w.tokens(&treasury)), (0, 0));
}

#[test]
fn a_round_closes_once_and_not_early() {
    let w = World::new();
    let round = w.auction.lend(&w.person(), &30, &(50 * USD), &400);
    let everyone = (vec![&w.env, 0], vec![&w.env]);
    let early = w.auction.try_pay_out(&30, &round, &everyone.0, &everyone.1);
    assert_eq!(early, Err(Ok(Error::StillOpen)));
    assert_eq!(w.auction.try_close(&30, &round), Err(Ok(Error::StillOpen)));
    w.wait(ROUND);
    w.auction.close(&30, &round);
    assert_eq!(w.auction.try_close(&30, &round), Err(Ok(Error::AlreadyClosed)));
    assert_eq!(w.auction.try_close(&90, &round), Err(Ok(Error::NoSuchRound)));
}

#[test]
fn small_rounds_do_not_move_the_published_rate() {
    let w = World::new();
    let (ada, treasury) = (w.person(), w.person());
    let round = w.auction.lend(&ada, &30, &(99 * USD), &1);
    w.auction.borrow(&treasury, &30, &(99 * USD), &1);
    w.wait(ROUND);
    assert_eq!(w.auction.close(&30, &round).rate, 1);
    assert_eq!(w.auction.last_rate(&30), None);
}

#[test]
fn bad_offers_are_refused() {
    let w = World::new();
    let ada = w.person();
    for (days, amount, rate, error) in [
        (31, 50 * USD, 400, Error::UnknownTerm),
        (30, 10 * USD - 1, 400, Error::TooSmall),
        (30, -50 * USD, 400, Error::TooSmall),
        (30, 50 * USD, 0, Error::BadRate),
        (30, 50 * USD, 10_001, Error::BadRate),
    ] {
        assert_eq!(w.auction.try_lend(&ada, &days, &amount, &rate), Err(Ok(error)));
        assert_eq!(w.auction.try_borrow(&ada, &days, &amount, &rate), Err(Ok(error)));
    }
    for _ in 0..50 {
        w.auction.lend(&ada, &30, &(10 * USD), &400);
    }
    let one_more = w.auction.try_lend(&ada, &30, &(10 * USD), &400);
    assert_eq!(one_more, Err(Ok(Error::RoundFull)));
}

/// If a full round were too big to close, its money would be stuck. Closing it
/// happens here within the network's limits.
#[test]
fn a_full_round_can_be_closed_and_paid() {
    let w = World::new();
    let mut round = 0;
    for i in 0..50 {
        round = w.auction.lend(&w.person(), &30, &(100 * USD + i), &(300 + i as u32));
        w.auction.borrow(&w.person(), &30, &(100 * USD + i), &(330 + i as u32));
    }
    w.wait(ROUND);
    // From here on nobody has to approve anything.
    w.env.set_auths(&[]);
    assert!(w.auction.close(&30, &round).volume > 4_000 * USD);
    // For each transfer, the test environment copies every balance there is,
    // which the network doesn't. That is all this makes room for.
    w.env.cost_estimate().budget().reset_unlimited();
    for first in (0..50).step_by(10) {
        let ten = Vec::from_iter(&w.env, first..first + 10);
        w.auction.pay_out(&30, &round, &ten, &w.all(0));
        w.auction.pay_out(&30, &round, &w.all(0), &ten);
    }
    let book = w.auction.round(&30, &round).unwrap();
    assert!(book.borrows.iter().all(|borrow| borrow.stage != Stage::Offered));
}

/// Random rounds with loans ending in any order, some of them late. Everyone
/// has to end up with what they are owed, and the contract with only crumbs.
#[test]
fn money_always_adds_up() {
    let mut state = 0x2545_f491_4f6c_dd1du64;
    let mut random = move |limit: u64| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        state % limit
    };
    for _ in 0..40 {
        let w = World::new();
        let days = if random(2) == 0 { 30 } else { 90 };
        let round = w.auction.current_round();
        let offer = |random: &mut dyn FnMut(u64) -> u64| {
            (10 * USD + random(500 * USD as u64) as i128, 1 + random(900) as u32)
        };
        let lenders: std::vec::Vec<_> = (0..1 + random(8))
            .map(|_| {
                let (who, (amount, rate)) = (w.person(), offer(&mut random));
                w.auction.lend(&who, &days, &amount, &rate);
                who
            })
            .collect();
        let borrowers: std::vec::Vec<_> = (0..1 + random(8))
            .map(|_| {
                let (who, (amount, rate)) = (w.person(), offer(&mut random));
                w.auction.borrow(&who, &days, &amount, &rate);
                who
            })
            .collect();
        w.wait(ROUND);
        w.auction.close(&days, &round);
        w.pay_everyone(days, round);

        let buyer = w.person();
        let book = w.auction.round(&days, &round).unwrap();
        let mut open: std::vec::Vec<u32> =
            (0..book.borrows.len()).filter(|&i| book.borrows.get(i).unwrap().filled > 0).collect();
        while !open.is_empty() {
            let position = open.swap_remove(random(open.len() as u64) as usize);
            if random(4) == 0 {
                w.env.ledger().set_timestamp(book.due + 2 * DAY);
                w.auction.buy_collateral(&buyer, &days, &round, &position);
            } else {
                w.auction.repay(&days, &round, &position);
            }
            if random(2) == 0 {
                w.pay_everyone(days, round);
            }
        }
        w.pay_everyone(days, round);

        let book = w.auction.round(&days, &round).unwrap();
        assert_eq!(book.repaid, book.owed);
        for (lend, who) in book.lends.iter().zip(&lenders) {
            let interest = lend.filled * book.rate as i128 * days as i128 / 3_650_000;
            assert_eq!(w.dollars(who), interest);
        }
        assert_eq!(w.fund.balance(&w.auction.address), 0);
        let crumbs = w.usd.balance(&w.auction.address);
        assert!((0..=16).contains(&crumbs), "{crumbs} left over");
        assert!(borrowers.iter().all(|who| w.tokens(who) <= 0));
    }
}
