//! A Stellar smart account that is controlled by an email address.
//!
//! Any contract can ask this account to approve a call with `require_auth`.
//! Where a passkey account would check a passkey, this one hands the signature,
//! which is an email signed by the owner's mail provider, to the mail contract.
#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractclient, contractimpl,
    crypto::Hash,
    symbol_short, Address, Env, Error, Symbol, Val, Vec,
};

const MAIL: Symbol = symbol_short!("mail");

#[contractclient(name = "MailClient")]
pub trait Mail {
    /// Fails unless `letter` asks for exactly these calls.
    fn check(env: Env, account: Address, letter: Val, calls: Vec<Context>);
}

#[contract]
pub struct Account;

#[contractimpl]
impl Account {
    pub fn __constructor(env: Env, mail: Address) {
        env.storage().instance().set(&MAIL, &mail);
    }
}

#[contractimpl]
impl CustomAccountInterface for Account {
    type Signature = Val;
    type Error = Error;

    /// The payload hash goes unused: an email can't sign it. What the email
    /// does sign is the command in its subject, and the mail contract compares
    /// that with `calls` and accepts each email once.
    fn __check_auth(
        env: Env,
        _payload: Hash<32>,
        letter: Val,
        calls: Vec<Context>,
    ) -> Result<(), Error> {
        let mail: Address = env.storage().instance().get(&MAIL).unwrap();
        MailClient::new(&env, &mail).check(&env.current_contract_address(), &letter, &calls);
        Ok(())
    }
}
