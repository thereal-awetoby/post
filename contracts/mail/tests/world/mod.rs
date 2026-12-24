//! A mail provider, a relay, and the real contracts. Every call made for an
//! account goes through Stellar's own permission check with a signed email.
// Each test file uses a different part of this.
#![allow(dead_code)]

use post_account::Account;
use post_auction::{Auction, AuctionClient};
use post_core::mail::AccountName;
use post_mail::{Config, Email, Error, Letter, Mail, MailClient, Sealed};
use post_seal::Seal;
use rsa::{pkcs1v15::SigningKey, rand_core::OsRng, sha2::Sha256, traits::PublicKeyParts};
use rsa::{signature::SignatureEncoding, signature::Signer, RsaPrivateKey};
use soroban_sdk::testutils::{Address as _, Ledger, MockAuth, MockAuthInvoke};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use soroban_sdk::xdr::{FromXdr, ScVal, SorobanAuthorizationEntry, SorobanCredentials};
use soroban_sdk::{Address, Bytes, BytesN, Env, IntoVal, TryFromVal, Val, Vec};
use std::sync::OnceLock;

pub const USD: i128 = 10_000_000;
pub const HOUR: u64 = 3_600;
pub const PAY_TO: &str = "pay@post.test";
/// When every test starts. The sealed letters were written at this time.
pub const START: u64 = 1_800_000_000;
/// Goes with the secret that the sealed letters were made with.
const SECRET_COMMITMENT: &str = "1273bd9a24b507a215935007ec34ab33a50996df6400d1636468173188ccc1de";
/// What `pay_out`, `lend` and the rest use as the length of a round.
pub const ROUND: u64 = 600;

/// Someone who runs a mail server and signs what their users send.
pub struct Provider {
    pub domain: &'static str,
    signer: SigningKey<Sha256>,
    modulus: std::vec::Vec<u8>,
}

impl Provider {
    fn new(domain: &'static str) -> Self {
        let key = RsaPrivateKey::new(&mut OsRng, 2048).unwrap();
        Provider { domain, modulus: key.n().to_bytes_be(), signer: SigningKey::new(key) }
    }

    pub fn key(&self, env: &Env) -> BytesN<256> {
        BytesN::from_array(env, self.modulus.as_slice().try_into().unwrap())
    }

    pub fn key_hash(&self, env: &Env) -> BytesN<32> {
        env.crypto().sha256(&self.key(env).into()).into()
    }

    pub fn sign(&self, env: &Env, headers: &str) -> Email {
        let signature = self.signer.sign(headers.as_bytes()).to_vec();
        Email {
            headers: Bytes::from_slice(env, headers.as_bytes()),
            signature: BytesN::from_array(env, signature.as_slice().try_into().unwrap()),
            key: self.key(env),
        }
    }
}

/// Making keys takes a while, so all tests share these.
pub fn mail_test() -> &'static Provider {
    static PROVIDER: OnceLock<Provider> = OnceLock::new();
    PROVIDER.get_or_init(|| Provider::new("mail.test"))
}

pub fn other_test() -> &'static Provider {
    static PROVIDER: OnceLock<Provider> = OnceLock::new();
    PROVIDER.get_or_init(|| Provider::new("other.test"))
}

/// Anything that an account takes as a signature.
pub trait AsLetter {
    fn letter(&self) -> Letter;
}

impl AsLetter for Email {
    fn letter(&self) -> Letter {
        Letter::Open(self.clone())
    }
}

impl AsLetter for Sealed {
    fn letter(&self) -> Letter {
        Letter::Sealed(self.clone())
    }
}

/// One of the letters in `letters/`. `server/seal.ts` made them from emails that
/// were signed with a key made for these tests.
pub fn sealed(env: &Env, name: &str) -> Sealed {
    let xdr = std::fs::read(format!("tests/letters/{name}.xdr")).unwrap();
    match Letter::from_xdr(env, &Bytes::from_slice(env, &xdr)).unwrap() {
        Letter::Sealed(sealed) => sealed,
        Letter::Open(_) => panic!("{name} isn't sealed"),
    }
}

pub struct World {
    pub env: Env,
    pub mail: MailClient<'static>,
    pub auction: AuctionClient<'static>,
    pub usd: TokenClient<'static>,
    pub fund: TokenClient<'static>,
    pub relay: Address,
    pub admin: Address,
}

impl World {
    pub fn new() -> Self {
        let env = Env::default();
        env.ledger().set_timestamp(START);
        let (admin, relay) = (Address::generate(&env), Address::generate(&env));
        let usd = env.register_stellar_asset_contract_v2(admin.clone()).address();
        let fund = env.register_stellar_asset_contract_v2(admin.clone()).address();
        let auction_config = post_auction::Config {
            admin: admin.clone(),
            usd: usd.clone(),
            fund: fund.clone(),
            round_seconds: ROUND,
            day_seconds: 24 * HOUR,
        };
        let auction = env.register(Auction, (auction_config, USD));
        let circuit = include_bytes!("../../../../circuit/letter.vk");
        let seal = env.register(Seal, (Bytes::from_slice(&env, circuit),));
        let config = Config {
            admin: admin.clone(),
            relay: relay.clone(),
            pay_to: Bytes::from_slice(&env, PAY_TO.as_bytes()),
            usd: usd.clone(),
            auction: auction.clone(),
            seal,
            secret_commitment: BytesN::from_array(&env, &unhex(SECRET_COMMITMENT)),
            account_wasm: BytesN::from_array(&env, &[0; 32]),
            daily_limit: 50 * USD,
            key_delay: 24 * HOUR,
        };
        let domain = hash(&env, mail_test().domain);
        let sealed_with = env.crypto().sha256(&sealed(&env, "cancel").key.into()).into();
        let keys = soroban_sdk::vec![
            &env,
            (domain.clone(), mail_test().key_hash(&env)),
            (domain, sealed_with),
        ];
        let mail = env.register(Mail, (config, keys));
        World {
            mail: MailClient::new(&env, &mail),
            auction: AuctionClient::new(&env, &auction),
            usd: TokenClient::new(&env, &usd),
            fund: TokenClient::new(&env, &fund),
            env,
            relay,
            admin,
        }
    }

    /// The account for open letters from this address, with 200 dollars in it.
    pub fn account(&self, address: &str) -> Address {
        let name = AccountName::new(address.as_bytes()).unwrap();
        let name = std::str::from_utf8(name.as_bytes()).unwrap();
        self.fund(&hash(&self.env, name))
    }

    /// Opens the account with this name and puts 200 dollars in it.
    pub fn fund(&self, name: &BytesN<32>) -> Address {
        let account = self.mail.address_of(name);
        self.env.register_at(&account, Account, (self.mail.address.clone(),));
        self.give(&self.usd, &account, 200 * USD);
        account
    }

    pub fn give(&self, token: &TokenClient, to: &Address, amount: i128) {
        let args = (to.clone(), amount).into_val(&self.env);
        let invoke = call(&token.address, "mint", args);
        StellarAssetClient::new(&self.env, &token.address)
            .mock_auths(&[MockAuth { address: &self.admin, invoke: &invoke }])
            .mint(to, &amount);
    }

    pub fn wait(&self, seconds: u64) {
        let now = self.env.ledger().timestamp();
        self.env.ledger().set_timestamp(now + seconds);
    }

    /// The header block a provider would sign for a message sent right now.
    pub fn headers(&self, from: &str, subject: &str) -> String {
        static COUNT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let id = COUNT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let domain = from.split('@').nth(1).unwrap();
        let now = self.env.ledger().timestamp();
        format!(
            "to:{PAY_TO}\r\nsubject:{subject}\r\nmessage-id:<{id}@{domain}>\r\n\
             from:Someone <{from}>\r\ndkim-signature:v=1; a=rsa-sha256; c=relaxed/relaxed; \
             d={domain}; s=1; t={now}; h=to:subject:message-id:from; bh=AAAA; b="
        )
    }

    pub fn email(&self, from: &str, subject: &str) -> Email {
        mail_test().sign(&self.env, &self.headers(from, subject))
    }

    /// Uses `letter` as the account's signature for the next call.
    pub fn approve(&self, account: &Address, letter: &impl AsLetter, invoke: &MockAuthInvoke) {
        let mut entry: SorobanAuthorizationEntry = (&MockAuth { address: account, invoke }).into();
        if let SorobanCredentials::Address(credentials) = &mut entry.credentials {
            let signature: Val = letter.letter().into_val(&self.env);
            credentials.signature = ScVal::try_from_val(&self.env, &signature).unwrap();
        }
        self.env.set_auths(&[entry]);
    }

    /// Tries to send dollars from an account, with a letter as its signature.
    pub fn send(&self, from: &Address, to: &Address, amount: i128, by: &impl AsLetter) -> bool {
        let args = (from.clone(), to.clone(), amount).into_val(&self.env);
        self.approve(from, by, &call(&self.usd.address, "transfer", args));
        self.usd.try_transfer(from, to, &amount).is_ok()
    }

    /// Asks the mail contract directly, to see the reason for a refusal.
    pub fn refusal(&self, letter: &impl AsLetter) -> Option<Error> {
        self.mail.try_read(&letter.letter()).err().map(|error| error.unwrap())
    }

    /// The relay sets a payment aside and emails the code to the sender.
    pub fn hold(&self, letter: &impl AsLetter, code: &str) -> Result<(), Error> {
        let (letter, code_hash) = (letter.letter(), hash(&self.env, code));
        let args = (letter.clone(), code_hash.clone()).into_val(&self.env);
        let invoke = call(&self.mail.address, "hold", args);
        self.mail
            .mock_auths(&[MockAuth { address: &self.relay, invoke: &invoke }])
            .try_hold(&letter, &code_hash)
            .map(|_| ())
            .map_err(|error| error.unwrap())
    }

    /// Makes `to` someone that `from` has paid before.
    pub fn introduce(&self, from: &str, to: &str) {
        let (sender, recipient) = (self.address(from), self.address(to));
        self.hold(&self.email(from, &format!("Send 1 USDC to {to}")), "firstcode").unwrap();
        let confirm = self.email(from, "Confirm firstcode");
        assert!(self.send(&sender, &recipient, USD, &confirm));
    }

    pub fn address(&self, address: &str) -> Address {
        self.mail.address_of(&hash(&self.env, address))
    }
}

pub fn hash(env: &Env, text: &str) -> BytesN<32> {
    env.crypto().sha256(&Bytes::from_slice(env, text.as_bytes())).into()
}

/// Adds a number in hex to one in bytes.
pub fn add(number: &[u8; 32], hex: &str) -> [u8; 32] {
    let (other, mut carry) = (unhex(hex), 0);
    let mut sum = [0; 32];
    for i in (0..32).rev() {
        carry += u32::from(number[i]) + u32::from(other[i]);
        sum[i] = carry as u8;
        carry >>= 8;
    }
    assert_eq!(carry, 0);
    sum
}

fn unhex(text: &str) -> [u8; 32] {
    std::array::from_fn(|i| u8::from_str_radix(&text[2 * i..2 * i + 2], 16).unwrap())
}

pub fn call<'a>(contract: &'a Address, fn_name: &'a str, args: Vec<Val>) -> MockAuthInvoke<'a> {
    MockAuthInvoke { contract, fn_name, args, sub_invokes: &[] }
}
