//! An open letter: the email itself, which everyone gets to see. Checking one
//! needs no help from anywhere, so it always works.

use crate::types::{Action, Config, Email, Order};
use crate::{account_of, check_provider, check_time, hash_lowercase, supports, Error};
use post_core::{
    command::{self, Command},
    mail::{self, AccountName},
    rsa,
};
use soroban_sdk::{Address, Bytes, BytesN, Env};

const MAX_HEADERS: usize = 4096;

/// Returns what the email asks for, and an ID that is unique to the message.
pub fn read(env: &Env, config: &Config, email: &Email) -> Result<(Order, BytesN<32>), Error> {
    let mut buffer = [0; MAX_HEADERS];
    let length = email.headers.len() as usize;
    let headers = buffer.get_mut(..length).ok_or(Error::Malformed)?;
    email.headers.copy_into_slice(headers);
    let mail = mail::read(headers)?;

    check_time(env, mail.signed_at)?;
    let to_us = mail.to.len() == config.pay_to.len() as usize
        && mail.to.iter().zip(config.pay_to.iter()).all(|(a, b)| a.to_ascii_lowercase() == b);
    if !to_us {
        return Err(Error::NotToUs);
    }
    check_provider(env, mail.domain, &email.key)?;
    let digest = env.crypto().sha256(&email.headers).to_array();
    if !rsa::verify(&email.key.to_array(), &email.signature.to_array(), &digest) {
        return Err(Error::BadSignature);
    }

    let sender = AccountName::new(mail.from)?;
    let name = hash_of(env, &sender);
    let account = account_of(env, &name);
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
    Ok((Order { name, account, action }, env.crypto().sha256(&id).to_bytes()))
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
    supports(env, &to[at + 1..])?;
    Ok(account_of(env, &hash_of(env, &name)))
}
