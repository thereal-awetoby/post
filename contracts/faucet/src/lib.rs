//! Opens an email account with some test dollars in it. For test networks only.
#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractimpl, contracttype, token::StellarAssetClient,
    Address, BytesN, Env,
};

#[contractclient(name = "MailClient")]
pub trait Mail {
    fn open(env: Env, name: BytesN<32>) -> Address;
}

#[contracttype]
enum Key {
    Mail,
    Token,
    Amount,
    Given(BytesN<32>),
}

#[contracterror]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Error {
    AlreadyGiven = 301,
}

#[contract]
pub struct Faucet;

#[contractimpl]
impl Faucet {
    /// The faucet has to be made the token's admin before it can mint.
    pub fn __constructor(env: Env, mail: Address, token: Address, amount: i128) {
        env.storage().instance().set(&Key::Mail, &mail);
        env.storage().instance().set(&Key::Token, &token);
        env.storage().instance().set(&Key::Amount, &amount);
    }

    /// Works once per email address. `name` is as in the mail contract.
    pub fn open(env: Env, name: BytesN<32>) -> Result<Address, Error> {
        let key = Key::Given(name.clone());
        if env.storage().persistent().has(&key) {
            return Err(Error::AlreadyGiven);
        }
        env.storage().persistent().set(&key, &());
        let mail: Address = env.storage().instance().get(&Key::Mail).unwrap();
        let token: Address = env.storage().instance().get(&Key::Token).unwrap();
        let amount: i128 = env.storage().instance().get(&Key::Amount).unwrap();
        let account = MailClient::new(&env, &mail).open(&name);
        StellarAssetClient::new(&env, &token).mint(&account, &amount);
        Ok(account)
    }
}
