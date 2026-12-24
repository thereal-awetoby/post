//! Decides whether a signed email approves a contract call.
//!
//! Every email account asks this contract, through `check`, before it lets a
//! call through. It holds the mail providers' public keys, remembers which
//! emails were used, and asks for a second email before the first payment to
//! anyone new.
//!
//! An email arrives as a letter: sealed, as a proof of what it says, or open,
//! as the email itself. The two lead to different accounts, because an open
//! letter gives its writer's address away. All other rules are the same.
#![no_std]

mod error;
mod keys;
mod open;
mod sealed;
mod types;

pub use error::Error;
pub use types::{Action, Config, Email, Letter, Order, Payment, Recipient, Request, Sealed};

use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contractevent, contractimpl, symbol_short, vec, Address, Bytes, BytesN,
    ContractExecutable, Env, IntoVal, Symbol, Val, Vec,
};
use types::Key;

const DAY: u64 = 24 * 60 * 60;
/// How far a provider's clock may run ahead of the ledger's.
const CLOCK_SKEW: u64 = 5 * 60;
/// How long a payment waits for its confirm email.
const CONFIRM_WINDOW: u64 = 60 * 60;
/// After this long without a sign of the relay, everyone can do its job.
const RELAY_GONE: u64 = 30 * DAY;

const HOUR_IN_LEDGERS: u32 = 720;

#[contractevent]
pub struct Opened {
    #[topic]
    pub account: Address,
    pub name: BytesN<32>,
}

#[contractevent]
pub struct Held {
    #[topic]
    pub account: Address,
    pub to: Address,
    pub amount: i128,
}

#[contract]
pub struct Mail;

#[contractimpl]
impl Mail {
    /// `keys` lists the provider keys to trust from the start, as pairs of
    /// hashes: the provider's domain, and its public key.
    pub fn __constructor(env: Env, config: Config, keys: Vec<(BytesN<32>, BytesN<32>)>) {
        env.storage().instance().set(&Key::Config, &config);
        env.storage().instance().set(&Key::RelaySeen, &env.ledger().timestamp());
        for (domain, key) in keys {
            keys::add(&env, domain, key, env.ledger().timestamp());
        }
    }

    pub fn config(env: Env) -> Config {
        config(&env)
    }

    /// The account with this name, which is a hash of its owner's address. For
    /// sealed letters, a secret code goes into the hash: see `circuit/`. The
    /// answer is the same before and after the account is opened, so money can
    /// be sent to it at any time.
    pub fn address_of(env: Env, name: BytesN<32>) -> Address {
        account_of(&env, &name)
    }

    /// Creates the account for an email address, if it isn't there yet. Anyone
    /// can do this for anyone: only the owner's emails can use the account.
    pub fn open(env: Env, name: BytesN<32>) -> Address {
        let deployer = env.deployer().with_current_contract(name.clone());
        let account = deployer.deployed_address();
        if !account.exists() {
            let wasm = ContractExecutable::Wasm(config(&env).account_wasm);
            deployer.deploy_contract(wasm, (env.current_contract_address(),));
            Opened { account: account.clone(), name }.publish(&env);
        }
        account
    }

    /// Checks a letter and says what it asks for, without acting on it.
    pub fn read(env: Env, letter: Letter) -> Result<Order, Error> {
        read(&env, &letter).map(|(order, _)| order)
    }

    /// Fails unless `letter` comes from the owner of `account`, hasn't been used
    /// and asks for exactly `calls`. Only the account itself can call this.
    pub fn check(
        env: Env,
        account: Address,
        letter: Letter,
        calls: Vec<Context>,
    ) -> Result<(), Error> {
        account.require_auth();
        let (order, id) = read(&env, &letter)?;
        if order.account != account {
            return Err(Error::NotTheOwner);
        }
        use_up(&env, id);

        let config = config(&env);
        let allowed = match order.action {
            Action::Send(to, amount) => {
                if !can_send_now(&env, &config, &account, &to, amount) {
                    return Err(Error::NeedsConfirm);
                }
                vec![&env, transfer(&env, &config, &account, &to, amount)]
            }
            Action::Confirm(code_hash) => {
                let Payment { to, amount } = take_held(&env, &account, code_hash)?;
                let known = Key::Known(account.clone(), to.clone());
                env.storage().persistent().set(&known, &());
                vec![&env, transfer(&env, &config, &account, &to, amount)]
            }
            Action::Lend(days, amount, min_rate) => {
                let args = (account.clone(), days, amount, min_rate).into_val(&env);
                vec![
                    &env,
                    call(&config.auction, symbol_short!("lend"), args),
                    transfer(&env, &config, &account, &config.auction, amount),
                ]
            }
            Action::Cancel => {
                let args = (account.clone(),).into_val(&env);
                vec![&env, call(&config.auction, symbol_short!("cancel"), args)]
            }
            Action::Balance => return Err(Error::NothingToApprove),
        };
        if calls != allowed {
            return Err(Error::WrongCall);
        }
        Ok(())
    }

    /// Sets a payment aside until its owner confirms it. The relay emails the
    /// owner a random code and passes its hash here; the payment goes through
    /// when an email from the same owner says `Confirm <code>`.
    ///
    /// Only the relay can do this. Otherwise whoever tricked the owner's mail
    /// app into sending the first email could pick the code as well. But once
    /// the relay is gone, everyone can, so that no money gets stuck.
    pub fn hold(env: Env, letter: Letter, code_hash: BytesN<32>) -> Result<Payment, Error> {
        let seen: u64 = env.storage().instance().get(&Key::RelaySeen).unwrap();
        if env.ledger().timestamp() <= seen + RELAY_GONE {
            config(&env).relay.require_auth();
        }
        let (order, id) = read(&env, &letter)?;
        let Action::Send(to, amount) = order.action else {
            return Err(Error::NothingToApprove);
        };
        use_up(&env, id);
        let expires = env.ledger().timestamp() + CONFIRM_WINDOW;
        let payment = Payment { to: to.clone(), amount };
        let key = Key::Held(order.account.clone(), code_hash);
        let storage = env.storage().temporary();
        storage.set(&key, &(payment.clone(), expires));
        storage.extend_ttl(&key, 2 * HOUR_IN_LEDGERS, 2 * HOUR_IN_LEDGERS);
        Held { account: order.account, to, amount }.publish(&env);
        Ok(payment)
    }

    /// The relay calls this every day to show that it is still there.
    pub fn check_in(env: Env) {
        config(&env).relay.require_auth();
        env.storage().instance().set(&Key::RelaySeen, &env.ledger().timestamp());
    }

    /// The payment that a confirm code would release.
    pub fn held(env: Env, account: Address, code_hash: BytesN<32>) -> Option<Payment> {
        held(&env, &Key::Held(account, code_hash))
    }

    /// Whether `account` has confirmed a payment to this address before.
    pub fn has_paid(env: Env, account: Address, to: Address) -> bool {
        env.storage().persistent().has(&Key::Known(account, to))
    }

    /// Trusts another key for a provider, after a waiting time. These three
    /// functions have the same names as in OpenZeppelin's DKIM registry.
    pub fn set_dkim_public_key_hash(
        env: Env,
        domain_hash: BytesN<32>,
        public_key_hash: BytesN<32>,
    ) {
        let config = config(&env);
        config.admin.require_auth();
        let active_from = env.ledger().timestamp() + config.key_delay;
        keys::add(&env, domain_hash, public_key_hash, active_from);
    }

    /// Stops trusting a key at once.
    pub fn revoke_dkim_public_key_hash(
        env: Env,
        domain_hash: BytesN<32>,
        public_key_hash: BytesN<32>,
    ) {
        config(&env).admin.require_auth();
        keys::remove(&env, domain_hash, public_key_hash);
    }

    pub fn is_key_hash_valid(
        env: Env,
        domain_hash: BytesN<32>,
        public_key_hash: BytesN<32>,
    ) -> bool {
        keys::is_trusted(&env, &domain_hash, &public_key_hash)
    }
}

fn config(env: &Env) -> Config {
    env.storage().instance().get(&Key::Config).unwrap()
}

/// Returns what the letter asks for, and an ID that is unique to the email.
fn read(env: &Env, letter: &Letter) -> Result<(Order, BytesN<32>), Error> {
    let config = config(env);
    let (order, id) = match letter {
        Letter::Open(email) => open::read(env, &config, email)?,
        Letter::Sealed(sealed) => sealed::read(env, &config, sealed)?,
    };
    if env.storage().temporary().has(&Key::Used(id.clone())) {
        return Err(Error::AlreadyUsed);
    }
    Ok((order, id))
}

fn check_time(env: &Env, signed_at: u64) -> Result<(), Error> {
    let now = env.ledger().timestamp();
    if signed_at + DAY < now || signed_at > now + CLOCK_SKEW {
        return Err(Error::Expired);
    }
    Ok(())
}

/// Fails unless this is a key that the provider signs with.
fn check_provider(env: &Env, domain: &[u8], key: &BytesN<256>) -> Result<(), Error> {
    let key_hash = env.crypto().sha256(key.as_ref()).to_bytes();
    if !keys::is_trusted(env, &hash_lowercase(env, domain), &key_hash) {
        return Err(Error::UnknownKey);
    }
    Ok(())
}

/// Fails if nobody at this provider could use an account.
fn supports(env: &Env, domain: &[u8]) -> Result<(), Error> {
    if !keys::has_any(env, &hash_lowercase(env, domain)) {
        return Err(Error::UnknownProvider);
    }
    Ok(())
}

fn account_of(env: &Env, name: &BytesN<32>) -> Address {
    env.deployer().with_current_contract(name.clone()).deployed_address()
}

/// Emails older than a day are refused, so remembering one for two is enough,
/// even if ledgers start to close twice as fast.
fn use_up(env: &Env, id: BytesN<32>) {
    let key = Key::Used(id);
    let storage = env.storage().temporary();
    storage.set(&key, &());
    storage.extend_ttl(&key, 48 * HOUR_IN_LEDGERS, 48 * HOUR_IN_LEDGERS);
}

/// True if the owner has confirmed a payment to `to` before and stays within
/// the daily limit, which it then counts towards.
fn can_send_now(env: &Env, config: &Config, account: &Address, to: &Address, amount: i128) -> bool {
    if !Mail::has_paid(env.clone(), account.clone(), to.clone()) {
        return false;
    }
    let storage = env.storage().temporary();
    let key = Key::Spent(account.clone(), env.ledger().timestamp() / DAY);
    let spent = storage.get(&key).unwrap_or(0) + amount;
    if spent > config.daily_limit {
        return false;
    }
    storage.set(&key, &spent);
    storage.extend_ttl(&key, 48 * HOUR_IN_LEDGERS, 48 * HOUR_IN_LEDGERS);
    true
}

fn held(env: &Env, key: &Key) -> Option<Payment> {
    let (payment, expires): (Payment, u64) = env.storage().temporary().get(key)?;
    (env.ledger().timestamp() <= expires).then_some(payment)
}

fn take_held(env: &Env, account: &Address, code_hash: BytesN<32>) -> Result<Payment, Error> {
    let key = Key::Held(account.clone(), code_hash);
    let payment = held(env, &key).ok_or(Error::NothingHeld)?;
    env.storage().temporary().remove(&key);
    Ok(payment)
}

fn hash_lowercase(env: &Env, text: &[u8]) -> BytesN<32> {
    let mut bytes = Bytes::new(env);
    for b in text {
        bytes.push_back(b.to_ascii_lowercase());
    }
    env.crypto().sha256(&bytes).to_bytes()
}

fn call(contract: &Address, fn_name: Symbol, args: Vec<Val>) -> Context {
    Context::Contract(ContractContext { contract: contract.clone(), fn_name, args })
}

fn transfer(env: &Env, config: &Config, from: &Address, to: &Address, amount: i128) -> Context {
    let args = (from.clone(), to.clone(), amount).into_val(env);
    call(&config.usd, symbol_short!("transfer"), args)
}
