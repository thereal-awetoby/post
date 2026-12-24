//! A sealed letter: a proof that there is an email that asks for something. The
//! email itself, with everyone's address in it, stays off the ledger.

use crate::types::{Action, Config, Order, Recipient, Request, Sealed};
use crate::{account_of, check_provider, check_time, supports, Error};
use soroban_sdk::{contractclient, Bytes, BytesN, Env};

/// Amounts in a letter are in cents, those in the token have 7 decimals.
const UNITS_PER_CENT: i128 = 100_000;
/// Letters in one number of the circuit.
const WORD: usize = 31;
const MAX_TEXT: usize = 2 * WORD;

#[contractclient(name = "SealClient")]
#[allow(dead_code)]
trait Seal {
    /// Fails unless `proof` shows that there is an email with these facts.
    fn verify(env: Env, facts: Bytes, proof: Bytes);
}

/// Returns what the email asks for, and an ID that is unique to the message.
pub fn read(env: &Env, config: &Config, letter: &Sealed) -> Result<(Order, BytesN<32>), Error> {
    check_time(env, letter.signed_at)?;
    let mut domain = [0; MAX_TEXT];
    check_provider(env, copy(&letter.domain, &mut domain)?, &letter.key)?;
    let facts = facts(env, config, letter)?;
    if SealClient::new(env, &config.seal).try_verify(&facts, &letter.proof).is_err() {
        return Err(Error::BadProof);
    }

    let action = match &letter.request {
        Request::Cancel => Action::Cancel,
        Request::Send(to, cents) => {
            let to = match to {
                Recipient::Stellar(address) => address.clone(),
                Recipient::Email(name, provider) => {
                    supports(env, copy(provider, &mut domain)?)?;
                    account_of(env, name)
                }
            };
            Action::Send(to, i128::from(*cents) * UNITS_PER_CENT)
        }
        Request::Lend(days, cents, min_rate) => {
            Action::Lend(*days, i128::from(*cents) * UNITS_PER_CENT, *min_rate)
        }
        Request::Confirm(code) => Action::Confirm(env.crypto().sha256(code.as_ref()).to_bytes()),
    };
    let name = letter.name.clone();
    Ok((Order { account: account_of(env, &name), name, action }, letter.id.clone()))
}

/// Everything the circuit makes public, in its order: see `circuit/src/main.nr`.
/// If the letter says anything else than the email did, the proof won't fit.
fn facts(env: &Env, config: &Config, letter: &Sealed) -> Result<Bytes, Error> {
    let mut facts = Facts(Bytes::new(env));
    for part in letter.key.to_array().rchunks(30) {
        facts.number(part);
    }
    facts.text(&config.pay_to, 2)?;
    facts.number(&config.secret_commitment.to_array());
    facts.number(&letter.name.to_array());
    facts.number(&letter.id.to_array());
    facts.number(&letter.signed_at.to_be_bytes());
    facts.text(&letter.domain, 1)?;

    let before = facts.0.len();
    match &letter.request {
        Request::Cancel => facts.number(&[1]),
        Request::Send(to, cents) => {
            facts.number(&[2]);
            facts.number(&cents.to_be_bytes());
            match to {
                Recipient::Email(name, provider) => {
                    facts.number(&name.to_array());
                    facts.text(provider, 1)?;
                }
                Recipient::Stellar(address) => {
                    facts.number(&[]);
                    facts.number(&[]);
                    let mut letters = [0; 56];
                    address.to_string().copy_into_slice(&mut letters);
                    facts.number(&letters[..28]);
                    facts.number(&letters[28..]);
                }
            }
        }
        Request::Lend(days, cents, min_rate) => {
            facts.number(&[3]);
            facts.number(&cents.to_be_bytes());
            facts.number(&days.to_be_bytes());
            facts.number(&min_rate.to_be_bytes());
        }
        Request::Confirm(code) => {
            facts.number(&[4]);
            facts.number(&code.to_array());
        }
    }
    // Every request takes six numbers, whether it needs them or not.
    while facts.0.len() < before + 6 * 32 {
        facts.number(&[]);
    }
    Ok(facts.0)
}

struct Facts(Bytes);

impl Facts {
    fn number(&mut self, big_endian: &[u8]) {
        let mut word = [0; 32];
        word[32 - big_endian.len()..].copy_from_slice(big_endian);
        self.0.extend_from_array(&word);
    }

    /// Text is padded with zeros at the end.
    fn text(&mut self, text: &Bytes, words: usize) -> Result<(), Error> {
        let mut letters = [0; MAX_TEXT];
        if copy(text, &mut letters)?.len() > words * WORD {
            return Err(Error::Malformed);
        }
        letters.chunks(WORD).take(words).for_each(|word| self.number(word));
        Ok(())
    }
}

fn copy<'a>(text: &Bytes, buffer: &'a mut [u8; MAX_TEXT]) -> Result<&'a [u8], Error> {
    let letters = buffer.get_mut(..text.len() as usize).ok_or(Error::Malformed)?;
    text.copy_into_slice(letters);
    Ok(letters)
}
