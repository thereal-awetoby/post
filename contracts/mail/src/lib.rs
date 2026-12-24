//! Decides whether a signed email approves a contract call.
//!
//! Every email account asks this contract, through `check`, before it lets a
//! call through. It holds the mail providers' public keys, remembers which
//! emails were used, and asks for a second email before the first payment to
//! anyone new.
#![no_std]

mod error;
mod keys;
mod types;

pub use error::Error;
pub use types::{Action, Config, Email, Order, Payment};

use post_core::{
    command::{self, Command},
    mail::{self, AccountName},
    rsa,
};
use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contractevent, contractimpl, symbol_short, vec, Address, Bytes, BytesN,
    ContractExecutable, Env, IntoVal, Symbol, Val, Vec,
};
use types::Key;

const MAX_HEADERS: usize = 4096;
const DAY: u64 = 24 * 60 * 60;
/// How far a provider's clock may run ahead of the ledger's.
const CLOCK_SKEW: u64 = 5 * 60;
/// How long a payment waits for its confirm email.
const CONFIRM_WINDOW: u64 = 60 * 60;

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
        for (domain, key) in keys {
            keys::add(&env, domain, key, env.ledger().timestamp());
        }
    }

    pub fn config(env: Env) -> Config {
        config(&env)
    }

    /// The account that belongs to an email address. `name` is the SHA-256 of
    /// the address, in lower case and, for Gmail, without dots or a `+tag`.
    /// The answer is the same before and after the account is opened, so money
    /// can be sent to it at any time.
    pub fn address_of(env: Env, name: BytesN<32>) -> Address {
        env.deployer().with_current_contract(name).deployed_address()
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

    /// Checks an email and says what it asks for, without acting on it.
    pub fn read(env: Env, email: Email) -> Result<Order, Error> {
        read(&env, &email).map(|(order, _)| order)
    }

    /// Fails unless `email` comes from the owner of `account`, hasn't been used
    /// and asks for exactly `calls`. Only the account itself can call this.
    pub fn check(
        env: Env,
        account: Address,
        email: Email,
        calls: Vec<Context>,
    ) -> Result<(), Error> {
        account.require_auth();
        let (order, id) = read(&env, &email)?;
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
    /// app into sending the first email could pick the code as well.
    pub fn hold(env: Env, email: Email, code_hash: BytesN<32>) -> Result<Payment, Error> {
        config(&env).relay.require_auth();
        let (order, id) = read(&env, &email)?;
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

/// Returns what the email asks for, and an ID that is unique to the message.
fn read(env: &Env, email: &Email) -> Result<(Order, BytesN<32>), Error> {
    let mut buffer = [0; MAX_HEADERS];
    let length = email.headers.len() as usize;
    let headers = buffer.get_mut(..length).ok_or(Error::Malformed)?;
    email.headers.copy_into_slice(headers);
    let mail = mail::read(headers)?;

    let now = env.ledger().timestamp();
    if mail.signed_at + DAY < now || mail.signed_at > now + CLOCK_SKEW {
        return Err(Error::Expired);
    }
    let config = config(env);
    let to_us = mail.to.len() == config.pay_to.len() as usize
        && mail.to.iter().zip(config.pay_to.iter()).all(|(a, b)| a.to_ascii_lowercase() == b);
    if !to_us {
        return Err(Error::NotToUs);
    }

    let key_hash = env.crypto().sha256(&email.key.clone().into()).to_bytes();
    if !keys::is_trusted(env, &hash_lowercase(env, mail.domain), &key_hash) {
        return Err(Error::UnknownKey);
    }
    let digest = env.crypto().sha256(&email.headers).to_array();
    if !rsa::verify(&email.key.to_array(), &email.signature.to_array(), &digest) {
        return Err(Error::BadSignature);
    }

    let sender = AccountName::new(mail.from)?;
    let name = hash_of(env, &sender);
    let account = env.deployer().with_current_contract(name.clone()).deployed_address();
    let action = match command::parse(mail.subject).ok_or(Error::NotACommand)? {
        Command::Balance => Action::Balance,
        Command::Cancel => Action::Cancel,
        Command::Send { amount, to } => Action::Send(recipient(env, to)?, amount),
        Command::Lend { amount, days, min_rate } => Action::Lend(days, amount, min_rate),
        Command::Confirm { code } => Action::Confirm(hash_lowercase(env, code)),
    };

    let mut id = Bytes::from_slice(env, sender.as_bytes());
    id.push_back(b' ');
    id.extend_from_slice(mail.message_id);
    let id = env.crypto().sha256(&id).to_bytes();
    if env.storage().temporary().has(&Key::Used(id.clone())) {
        return Err(Error::AlreadyUsed);
    }
    Ok((Order { name, account, action }, id))
}

fn hash_of(env: &Env, name: &AccountName) -> BytesN<32> {
    env.crypto().sha256(&Bytes::from_slice(env, name.as_bytes())).to_bytes()
}

/// Money can go to an email address at a provider we support, since its owner
/// could not use it otherwise, or to any Stellar address.
fn recipient(env: &Env, to: &[u8]) -> Result<Address, Error> {
    let Some(at) = to.iter().position(|&b| b == b'@') else {
        let looks_right = to.len() == 56
            && matches!(to[0], b'G' | b'C')
            && to.iter().all(|b| b.is_ascii_uppercase() || (b'2'..=b'7').contains(b));
        if !looks_right {
            return Err(Error::BadAddress);
        }
        return Ok(Address::from_string_bytes(&Bytes::from_slice(env, to)));
    };
    let name = AccountName::new(to)?;
    if !keys::has_any(env, &hash_lowercase(env, &to[at + 1..])) {
        return Err(Error::UnknownProvider);
    }
    Ok(env.deployer().with_current_contract(hash_of(env, &name)).deployed_address())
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
