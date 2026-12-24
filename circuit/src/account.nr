//! Which account belongs to an address, without giving the address away.
//!
//! Every address has a code that only its owner and the relay know. Without it,
//! anyone could hash a list of addresses and look their accounts up. The relay
//! derives all codes from one secret of its own.

use crate::mail::{MAX_ADDRESS, MAX_DOMAIN};
use crate::text::{find, Text};
use poseidon::poseidon2::Poseidon2;

/// What each hash is for, so that one can't stand in for another.
global SECRET: Field = 1;
global CODE: Field = 2;
global ACCOUNT: Field = 3;
global MESSAGE: Field = 4;

pub global AT: u8 = 64;

pub struct Address {
    /// In the form that names an account: lower case and, for Gmail, without
    /// dots or a `+tag`, because Gmail delivers all of those to one mailbox.
    normal: [Field; 2],
    pub domain: Field,
}

impl Address {
    pub fn of(text: Text<MAX_ADDRESS>) -> Self {
        let text = text.to_lowercase();
        // Safety: checked to be an `@`, and no letter before it may be one.
        let at = unsafe { find(text.bytes, 0, AT) };
        assert(text.bytes[at] == AT, "bad address");
        assert((0 < at) & (at + 1 < text.length), "bad address");
        let domain: Text<MAX_DOMAIN> = Text::cut(text.bytes, at + 1, text.length - at - 1);
        let gmail = domain.words::<1>() == GMAIL;

        // Safety: every letter of it is compared below.
        let normal = unsafe { normalize(text, at, gmail) };
        let mut length = 0;
        let mut local = true;
        let mut tagged = false;
        let mut inside = true;
        for i in 0..MAX_ADDRESS {
            let byte = text.bytes[i];
            inside = inside & (i != text.length);
            local = local & (i != at);
            let mut keep = inside;
            if local {
                let kind = LOCAL[byte as u32];
                assert(kind != REFUSED, "bad address");
                // Other providers never send from a tagged address, so money
                // sent to one could not be reached.
                assert(gmail | (kind != PLUS), "bad address");
                tagged = tagged | (kind == PLUS);
                keep = !(gmail & (tagged | (kind == DOT)));
            }
            if keep {
                assert(normal[length] == byte);
                length += 1;
            }
        }
        // The `@` itself, and nothing before it, would be no address.
        assert(normal[0] != AT, "bad address");
        let mut ended = false;
        for i in 0..MAX_ADDRESS {
            ended = ended | (i == length);
            if ended {
                assert(normal[i] == 0);
            }
        }
        Address { normal: Text { bytes: normal, length }.words(), domain: domain.words::<1>()[0] }
    }

    /// The name of this address's account.
    pub fn account(self, code: Field) -> Field {
        Poseidon2::hash([ACCOUNT, code, self.normal[0], self.normal[1]], 4)
    }

    /// The code that the relay gives this address.
    pub fn code(self, secret: Field) -> Field {
        Poseidon2::hash([CODE, secret, self.normal[0], self.normal[1]], 4)
    }
}

/// What the mail contract knows about the relay's secret.
pub fn commitment(secret: Field) -> Field {
    Poseidon2::hash([SECRET, secret], 2)
}

/// A number that only this message of this account has.
pub fn message(account: Field, id: [Field; 4]) -> Field {
    Poseidon2::hash([MESSAGE, account, id[0], id[1], id[2], id[3]], 6)
}

unconstrained fn normalize(text: Text<MAX_ADDRESS>, at: u32, gmail: bool) -> [u8; MAX_ADDRESS] {
    let mut normal = [0; MAX_ADDRESS];
    let mut length = 0;
    let mut tagged = false;
    for i in 0..text.length {
        let byte = text.bytes[i];
        let local = i < at;
        tagged = tagged | (local & (LOCAL[byte as u32] == PLUS));
        if !(gmail & local & (tagged | (LOCAL[byte as u32] == DOT))) {
            normal[length] = byte;
            length += 1;
        }
    }
    normal
}

global GMAIL: [Field; 1] = gmail();

fn gmail() -> [Field; 1] {
    let mut bytes = [0; MAX_DOMAIN];
    let name = "gmail.com".as_bytes();
    for i in 0..9 {
        bytes[i] = name[i];
    }
    Text { bytes, length: 9 }.words()
}

/// What a letter means in front of the `@`.
global REFUSED: u8 = 0;
global PLAIN: u8 = 1;
global DOT: u8 = 2;
global PLUS: u8 = 3;
global LOCAL: [u8; 256] = local();

fn local() -> [u8; 256] {
    let mut table = [REFUSED; 256];
    for b in "abcdefghijklmnopqrstuvwxyz0123456789_-".as_bytes() {
        table[b as u32] = PLAIN;
    }
    table[".".as_bytes()[0] as u32] = DOT;
    table["+".as_bytes()[0] as u32] = PLUS;
    table
}
