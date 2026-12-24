//! Proves that somebody has an email, signed by its sender's mail provider,
//! that asks for a certain thing. Everything else about the email stays hidden:
//! who wrote it, who gets the money, and every other word of it.

mod account;
mod command;
mod mail;
mod text;
mod tests;

use account::{commitment, message};
use bignum::{params::BigNumParams, RuntimeBigNum};
use command::{CONFIRM, LEND, SEND};
use mail::MAX_ADDRESS;
use noir_rsa::{rsa::verify_sha256_pkcs1v15, types::{Params2048, RBN2048}};

/// Room for the header block. Gmail's are 600 to 800 bytes long.
global MAX_BLOCK: u32 = 1024;
/// RSA-2048 numbers, 120 bits in each limb, lowest first.
type Limbs = [u128; 18];
global LIMB: Field = 0x1000000000000000000000000000000;

/// What everyone gets to see.
struct Letter {
    /// Name of the sender's account.
    account: Field,
    /// Only this email has it, so the contract can accept each one once.
    id: Field,
    signed_at: Field,
    /// The provider that signed, for example `gmail.com`.
    domain: Field,
    /// The kind of command, and then for
    /// - a payment: cents, and the recipient's account name and provider, or
    ///   their Stellar address in two halves;
    /// - an offer to lend: cents, days, and the lowest rate;
    /// - a confirmation: the code.
    order: [Field; 6],
}

fn main(
    block: [u8; MAX_BLOCK],
    length: u32,
    signature: Limbs,
    modulus: Limbs,
    // Only helps to find the answer. The library checks that without it.
    reduction: Limbs,
    // The sender's own code. See `account`.
    code: Field,
    // The relay's secret. Only needed to pay an email address.
    secret: Field,
    // The provider's public key, two limbs in each number.
    key: pub [Field; 9],
    // The address that emails have to be sent to.
    pay_to: pub [Field; 2],
    // Keeps the relay from paying into an account that nobody knows about.
    secret_commitment: pub Field,
) -> pub Letter {
    for i in 0..9 {
        assert(key[i] == modulus[2 * i] as Field + modulus[2 * i + 1] as Field * LIMB);
    }
    let params: Params2048 = BigNumParams::new(false, modulus, reduction);
    let signature: RBN2048 = RuntimeBigNum::from_array(params, signature);
    let digest = sha256::sha256_var(block, length);
    assert(verify_sha256_pkcs1v15(digest, signature, 65537), "bad signature");

    let mail = mail::read(block, length);
    assert(mail.to.to_lowercase().words() == pay_to, "not to us");
    let sender = account::Address::of(mail.from);
    let domain = mail.domain.to_lowercase().words::<1>()[0];
    assert(sender.domain == domain, "wrong provider");
    let account = sender.account(code);

    let command = command::parse(mail.subject);
    let mut order = [command.kind, 0, 0, 0, 0, 0];
    if command.kind == SEND {
        order[1] = command.amount;
        // Safety: claiming the wrong kind gets nowhere. Without an `@`, the first
        // half below fails, and with one, the contract can't read the address.
        let is_email = unsafe { text::find(command.to.bytes, 0, account::AT) } != MAX_ADDRESS;
        if !is_email {
            assert(command.to.length == 56, "bad address");
            order[4] = text::number_at::<28, _>(command.to.bytes, 0);
            order[5] = text::number_at::<28, _>(command.to.bytes, 28);
        } else {
            let to = account::Address::of(command.to);
            assert(commitment(secret) == secret_commitment, "wrong secret");
            order[2] = to.account(to.code(secret));
            order[3] = to.domain;
        }
    } else if command.kind == LEND {
        order[1] = command.amount;
        order[2] = command.days;
        order[3] = command.min_rate;
    } else if command.kind == CONFIRM {
        order[1] = command.code;
    }

    Letter {
        account,
        id: message(account, mail.message_id.words()),
        signed_at: mail.signed_at,
        domain,
        order,
    }
}
