//! Dollar loans against tokenized Treasury funds, for 30 or 90 days.
//!
//! Offers are collected in rounds. When a round closes, every loan in it gets
//! the same rate, and that rate is published for other contracts to read. Any
//! Stellar address can lend or borrow here, email account or not.
#![no_std]

mod types;

pub use types::{Borrow, Config, Error, Lend, Rate, Round, Stage};

use post_core::auction::{self, interest_earned, interest_owed, Bid};
use soroban_sdk::{contract, contractevent, contractimpl, token::TokenClient, Address, Env, Vec};
use types::Key;

/// One dollar, or one fund token.
const UNIT: i128 = 10_000_000;
const TERMS: [u32; 2] = [30, 90];
const MIN_OFFER: i128 = 10 * UNIT;
const MAX_OFFERS: u32 = 50;
const MAX_RATE: u32 = 10_000;
/// Collateral is worth this much more than the most a borrower could owe.
const MARGIN_PERCENT: i128 = 5;
/// Smaller rounds don't move the published rate.
const MIN_VOLUME: i128 = 100 * UNIT;
/// Days after the due date before collateral can be bought.
const GRACE_DAYS: u64 = 1;

#[contractevent]
pub struct RoundClosed {
    #[topic]
    pub days: u32,
    #[topic]
    pub round: u64,
    pub rate: u32,
    pub volume: i128,
}

#[contract]
pub struct Auction;

#[contractimpl]
impl Auction {
    pub fn __constructor(env: Env, config: Config, price: i128) {
        env.storage().instance().set(&Key::Config, &config);
        env.storage().instance().set(&Key::Price, &price);
    }

    /// Offers dollars for at least `min_rate`. Returns the round it joined.
    pub fn lend(
        env: Env,
        who: Address,
        days: u32,
        amount: i128,
        min_rate: u32,
    ) -> Result<u64, Error> {
        who.require_auth();
        let (key, mut book, number) = open_round(&env, days, amount, min_rate)?;
        if book.lends.len() == MAX_OFFERS {
            return Err(Error::RoundFull);
        }
        usd(&env).transfer(&who, env.current_contract_address(), &amount);
        book.lends.push_back(Lend { who, amount, min_rate, filled: 0, paid: 0 });
        save(&env, &key, &book);
        Ok(number)
    }

    /// Asks for dollars at `max_rate` or less, and locks fund tokens for them.
    /// Returns the round it joined.
    pub fn borrow(
        env: Env,
        who: Address,
        days: u32,
        amount: i128,
        max_rate: u32,
    ) -> Result<u64, Error> {
        who.require_auth();
        let (key, mut book, number) = open_round(&env, days, amount, max_rate)?;
        if book.borrows.len() == MAX_OFFERS {
            return Err(Error::RoundFull);
        }
        let collateral = collateral_for(&env, days, amount, max_rate);
        fund(&env).transfer(&who, env.current_contract_address(), &collateral);
        let stage = Stage::Offered;
        book.borrows.push_back(Borrow { who, amount, max_rate, filled: 0, collateral, stage });
        save(&env, &key, &book);
        Ok(number)
    }

    /// Takes back all of `who`'s offers in the rounds that are still open.
    pub fn cancel(env: Env, who: Address) -> Result<(), Error> {
        who.require_auth();
        let number = current_round(&env);
        let (mut dollars, mut tokens) = (0, 0);
        for days in TERMS {
            let key = Key::Round(days, number);
            let Some(mut book) = load(&env, &key) else { continue };
            let mut lends = Vec::new(&env);
            for lend in book.lends.iter() {
                if lend.who == who {
                    dollars += lend.amount;
                } else {
                    lends.push_back(lend);
                }
            }
            let mut borrows = Vec::new(&env);
            for borrow in book.borrows.iter() {
                if borrow.who == who {
                    tokens += borrow.collateral;
                } else {
                    borrows.push_back(borrow);
                }
            }
            book.lends = lends;
            book.borrows = borrows;
            save(&env, &key, &book);
        }
        if dollars == 0 && tokens == 0 {
            return Err(Error::NothingToCancel);
        }
        pay(&env, &usd(&env), &who, dollars);
        pay(&env, &fund(&env), &who, tokens);
        Ok(())
    }

    /// Sets the rate of a round whose time is up. Anyone can call this. It only
    /// does the sums; `pay_out` moves the money.
    pub fn close(env: Env, days: u32, round: u64) -> Result<Rate, Error> {
        if round >= current_round(&env) {
            return Err(Error::StillOpen);
        }
        let key = Key::Round(days, round);
        let mut book = load(&env, &key).ok_or(Error::NoSuchRound)?;
        if book.due > 0 {
            return Err(Error::AlreadyClosed);
        }

        const EMPTY: Bid = Bid { id: 0, rate: 0, amount: 0, filled: 0 };
        let mut lends = [EMPTY; MAX_OFFERS as usize];
        for (id, lend) in (0..).zip(book.lends.iter()) {
            lends[id as usize] = Bid { id, rate: lend.min_rate, amount: lend.amount, filled: 0 };
        }
        let mut borrows = [EMPTY; MAX_OFFERS as usize];
        for (id, borrow) in (0..).zip(book.borrows.iter()) {
            borrows[id as usize] =
                Bid { id, rate: borrow.max_rate, amount: borrow.amount, filled: 0 };
        }
        let lends = &mut lends[..book.lends.len() as usize];
        let borrows = &mut borrows[..book.borrows.len() as usize];
        let (rate, volume) =
            auction::close(lends, borrows).map_or((0, 0), |result| (result.rate, result.volume));

        for bid in lends.iter().filter(|bid| bid.filled > 0) {
            let lend = book.lends.get_unchecked(bid.id);
            book.lends.set(bid.id, Lend { filled: bid.filled, ..lend });
        }
        for bid in borrows.iter().filter(|bid| bid.filled > 0) {
            let borrow = book.borrows.get_unchecked(bid.id);
            book.borrows.set(bid.id, Borrow { filled: bid.filled, ..borrow });
            book.owed += bid.filled + interest_owed(bid.filled, rate, days);
        }
        let closed_at = env.ledger().timestamp();
        book.due = closed_at + u64::from(days) * config(&env).day_seconds;
        book.rate = rate;
        book.volume = volume;
        save(&env, &key, &book);

        let result = Rate { rate, volume, round, closed_at };
        if volume >= MIN_VOLUME {
            env.storage().persistent().set(&Key::LastRate(days), &result);
        }
        RoundClosed { days, round, rate, volume }.publish(&env);
        Ok(result)
    }

    /// Pays these offers everything the round owes them at this point: loans to
    /// borrowers, what wasn't matched back to both sides, and repayments to
    /// lenders. Anyone can call this, as often as they like. Offers are picked
    /// by position so that one that can't be paid never holds up the others.
    pub fn pay_out(
        env: Env,
        days: u32,
        round: u64,
        lends: Vec<u32>,
        borrows: Vec<u32>,
    ) -> Result<(), Error> {
        let (key, mut book) = closed_round(&env, days, round)?;
        let (usd, fund) = (usd(&env), fund(&env));

        for position in lends {
            let lend = book.lends.get(position).ok_or(Error::NoSuchOffer)?;
            let earned = lend.filled + interest_earned(lend.filled, book.rate, days);
            let back = if lend.filled > 0 { earned * book.repaid / book.owed } else { 0 };
            let paid = lend.amount - lend.filled + back;
            pay(&env, &usd, &lend.who, paid - lend.paid);
            book.lends.set(position, Lend { paid, ..lend });
        }
        for position in borrows {
            let borrow = book.borrows.get(position).ok_or(Error::NoSuchOffer)?;
            if borrow.stage != Stage::Offered {
                continue;
            }
            let collateral = divide_up(borrow.collateral * borrow.filled, borrow.amount);
            let stage = if borrow.filled > 0 { Stage::Running } else { Stage::Ended };
            pay(&env, &usd, &borrow.who, borrow.filled);
            pay(&env, &fund, &borrow.who, borrow.collateral - collateral);
            book.borrows.set(position, Borrow { collateral, stage, ..borrow });
        }
        save(&env, &key, &book);
        Ok(())
    }

    /// Pays back a loan with interest and unlocks the borrower's fund tokens.
    /// Returns what was paid.
    pub fn repay(env: Env, days: u32, round: u64, position: u32) -> Result<i128, Error> {
        let (key, book) = closed_round(&env, days, round)?;
        let who = book.borrows.get(position).ok_or(Error::NoSuchOffer)?.who;
        who.require_auth();
        end_loan(&env, &key, book, days, position, &who)
    }

    /// Once a loan is late, anyone can pay what it owes and keep the locked
    /// tokens. They were worth more than the debt, so there is a reason to.
    pub fn buy_collateral(
        env: Env,
        buyer: Address,
        days: u32,
        round: u64,
        position: u32,
    ) -> Result<i128, Error> {
        buyer.require_auth();
        let (key, book) = closed_round(&env, days, round)?;
        let deadline = book.due + GRACE_DAYS * config(&env).day_seconds;
        if env.ledger().timestamp() <= deadline {
            return Err(Error::NotLate);
        }
        end_loan(&env, &key, book, days, position, &buyer)
    }

    pub fn config(env: Env) -> Config {
        config(&env)
    }

    pub fn current_round(env: Env) -> u64 {
        current_round(&env)
    }

    pub fn round(env: Env, days: u32, round: u64) -> Option<Round> {
        load(&env, &Key::Round(days, round))
    }

    /// The latest rate for a term. Check `volume` and `closed_at` before
    /// relying on it.
    pub fn last_rate(env: Env, days: u32) -> Option<Rate> {
        env.storage().persistent().get(&Key::LastRate(days))
    }

    /// Fund tokens that a loan would lock.
    pub fn collateral_for(env: Env, days: u32, amount: i128, max_rate: u32) -> i128 {
        collateral_for(&env, days, amount, max_rate)
    }

    /// Dollars for one fund token, with 7 decimals.
    pub fn price(env: Env) -> i128 {
        env.storage().instance().get(&Key::Price).unwrap()
    }

    pub fn set_price(env: Env, price: i128) -> Result<(), Error> {
        config(&env).admin.require_auth();
        if price <= 0 {
            return Err(Error::BadPrice);
        }
        env.storage().instance().set(&Key::Price, &price);
        Ok(())
    }
}

fn config(env: &Env) -> Config {
    env.storage().instance().get(&Key::Config).unwrap()
}

fn usd(env: &Env) -> TokenClient<'_> {
    TokenClient::new(env, &config(env).usd)
}

fn fund(env: &Env) -> TokenClient<'_> {
    TokenClient::new(env, &config(env).fund)
}

fn pay(env: &Env, token: &TokenClient, to: &Address, amount: i128) {
    if amount > 0 {
        token.transfer(&env.current_contract_address(), to, &amount);
    }
}

fn load(env: &Env, key: &Key) -> Option<Round> {
    env.storage().persistent().get(key)
}

fn save(env: &Env, key: &Key, book: &Round) {
    env.storage().persistent().set(key, book);
}

/// Rounds are numbered by the clock, so nobody has to open one.
fn current_round(env: &Env) -> u64 {
    env.ledger().timestamp() / config(env).round_seconds
}

fn open_round(env: &Env, days: u32, amount: i128, rate: u32) -> Result<(Key, Round, u64), Error> {
    if !TERMS.contains(&days) {
        return Err(Error::UnknownTerm);
    }
    if amount < MIN_OFFER {
        return Err(Error::TooSmall);
    }
    if rate == 0 || rate > MAX_RATE {
        return Err(Error::BadRate);
    }
    let number = current_round(env);
    let key = Key::Round(days, number);
    let book = load(env, &key).unwrap_or(Round {
        lends: Vec::new(env),
        borrows: Vec::new(env),
        due: 0,
        rate: 0,
        volume: 0,
        owed: 0,
        repaid: 0,
    });
    Ok((key, book, number))
}

fn closed_round(env: &Env, days: u32, round: u64) -> Result<(Key, Round), Error> {
    let key = Key::Round(days, round);
    let book = load(env, &key).ok_or(Error::NoSuchRound)?;
    if book.due == 0 {
        return Err(Error::StillOpen);
    }
    Ok((key, book))
}

/// `payer` pays what the loan owes and receives its collateral.
fn end_loan(
    env: &Env,
    key: &Key,
    mut book: Round,
    days: u32,
    position: u32,
    payer: &Address,
) -> Result<i128, Error> {
    let borrow = book.borrows.get(position).ok_or(Error::NoSuchOffer)?;
    if borrow.stage != Stage::Running {
        return Err(Error::NotRunning);
    }
    let owed = borrow.filled + interest_owed(borrow.filled, book.rate, days);
    usd(env).transfer(payer, env.current_contract_address(), &owed);
    pay(env, &fund(env), payer, borrow.collateral);
    book.repaid += owed;
    book.borrows.set(position, Borrow { collateral: 0, stage: Stage::Ended, ..borrow });
    save(env, key, &book);
    Ok(owed)
}

fn collateral_for(env: &Env, days: u32, amount: i128, max_rate: u32) -> i128 {
    let price: i128 = env.storage().instance().get(&Key::Price).unwrap();
    let most_owed = amount + interest_owed(amount, max_rate, days);
    divide_up(most_owed * (100 + MARGIN_PERCENT) * UNIT, 100 * price)
}

fn divide_up(a: i128, b: i128) -> i128 {
    (a + b - 1) / b
}
