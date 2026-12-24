use soroban_sdk::{contracterror, contracttype, Address, Vec};

#[contracttype]
#[derive(Clone)]
pub struct Config {
    /// Sets the price of the fund token. Has no other power.
    pub admin: Address,
    pub usd: Address,
    /// The tokenized Treasury fund that borrowers lock.
    pub fund: Address,
    /// How long a round takes offers.
    pub round_seconds: u64,
    /// How long a day of a loan lasts: 86,400, or less for a demo.
    pub day_seconds: u64,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Lend {
    pub who: Address,
    pub amount: i128,
    /// Hundredths of a percent a year, like every rate here.
    pub min_rate: u32,
    /// How much of `amount` was lent out when the round closed.
    pub filled: i128,
    /// How much has been paid out to `who` so far.
    pub paid: i128,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Borrow {
    pub who: Address,
    pub amount: i128,
    pub max_rate: u32,
    pub filled: i128,
    /// Fund tokens locked in this contract.
    pub collateral: i128,
    pub stage: Stage,
}

#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(u32)]
pub enum Stage {
    /// The borrower hasn't received the loan yet.
    Offered = 0,
    Running = 1,
    /// Repaid, or never matched, or the collateral was sold.
    Ended = 2,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Round {
    pub lends: Vec<Lend>,
    pub borrows: Vec<Borrow>,
    /// When its loans are due. Zero until the round has been closed.
    pub due: u64,
    /// Zero if nobody was matched.
    pub rate: u32,
    pub volume: i128,
    /// What all borrowers together have to pay back.
    pub owed: i128,
    /// What they have paid back so far.
    pub repaid: i128,
}

/// The result of a round.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Rate {
    pub rate: u32,
    pub volume: i128,
    pub round: u64,
    pub closed_at: u64,
}

#[contracttype]
pub enum Key {
    Config,
    Price,
    /// Term in days, round number.
    Round(u32, u64),
    /// Term in days, to its latest published rate.
    LastRate(u32),
}

#[contracterror]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Error {
    UnknownTerm = 201,
    TooSmall = 202,
    BadRate = 203,
    RoundFull = 204,
    NothingToCancel = 205,
    NoSuchRound = 206,
    NoSuchOffer = 207,
    StillOpen = 208,
    AlreadyClosed = 209,
    NotRunning = 210,
    NotLate = 211,
    BadPrice = 212,
}
