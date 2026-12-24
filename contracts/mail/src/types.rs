use soroban_sdk::{contracttype, Address, Bytes, BytesN};

/// An email, as proof that its sender approves something.
#[contracttype]
#[derive(Clone)]
pub struct Email {
    /// The header block the mail provider signed. See `post_core::mail`.
    pub headers: Bytes,
    pub signature: BytesN<256>,
    /// The provider's RSA public key. Only its hash is kept on the ledger.
    pub key: BytesN<256>,
}

#[contracttype]
#[derive(Clone)]
pub struct Config {
    /// Manages the list of provider keys. Has no other power.
    pub admin: Address,
    /// May set payments aside for confirmation. Has no other power.
    pub relay: Address,
    /// The address emails must be sent to, in lower case.
    pub pay_to: Bytes,
    pub usd: Address,
    pub auction: Address,
    pub account_wasm: BytesN<32>,
    /// How much an account can send in a day without a confirm email.
    pub daily_limit: i128,
    /// Seconds before a newly added provider key counts.
    pub key_delay: u64,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum Action {
    Balance,
    Cancel,
    /// To, amount.
    Send(Address, i128),
    /// Days, amount, lowest rate in hundredths of a percent.
    Lend(u32, i128, u32),
    /// Hash of the code.
    Confirm(BytesN<32>),
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Order {
    /// Hash of the sender's address, as `open` and `address_of` take it.
    pub name: BytesN<32>,
    pub account: Address,
    pub action: Action,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Payment {
    pub to: Address,
    pub amount: i128,
}

#[contracttype]
pub enum Key {
    Config,
    /// Domain hash, to the provider's trusted keys.
    Provider(BytesN<32>),
    /// Message ID hash. Present once the email has been used.
    Used(BytesN<32>),
    /// Account and code hash, to a payment waiting for its confirm email.
    Held(Address, BytesN<32>),
    /// Account and recipient. Present once the owner has confirmed a payment.
    Known(Address, Address),
    /// Account and day, to the amount sent without a confirm.
    Spent(Address, u64),
}
