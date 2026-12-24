//! Turns an email subject into a command. The whole subject has to match, so a
//! reply ("Re: Send 5 USDC to ...") or any extra word is not a command.

use crate::mail::{MAX_ADDRESS, MAX_SUBJECT};
use crate::text::{number, number_at, Text};

pub global CANCEL: Field = 1;
pub global SEND: Field = 2;
pub global LEND: Field = 3;
pub global CONFIRM: Field = 4;
/// Read like the others, but never proven: it approves nothing.
pub global BALANCE: Field = 5;

global CODE_LENGTH: u32 = 16;

pub struct Command {
    pub kind: Field,
    /// In cents.
    pub amount: Field,
    pub to: Text<MAX_ADDRESS>,
    pub days: Field,
    /// In hundredths of a percent a year.
    pub min_rate: Field,
    pub code: Field,
}

pub fn parse(subject: Text<MAX_SUBJECT>) -> Command {
    let text = subject.to_lowercase();
    let letters = text.bytes;
    let mut command = Command {
        kind: 0,
        amount: 0,
        to: Text { bytes: [0; MAX_ADDRESS], length: 0 },
        days: 0,
        min_rate: 0,
        code: 0,
    };

    let sends = number_at::<5, _>(letters, 0) == number("send ");
    let lends = number_at::<5, _>(letters, 0) == number("lend ");
    if sends | lends {
        let amount = Number::read(letters, 5);
        let at = amount.end;
        command.amount = amount.hundredths();
        assert(command.amount != 0, "not a command");
        if sends {
            command.kind = SEND;
            assert(number_at::<9, _>(letters, at) == number(" usdc to "), "not a command");
            assert(at + 9 < text.length, "not a command");
            command.to = Text::cut(subject.bytes, at + 9, text.length - at - 9);
        } else {
            command.kind = LEND;
            assert(number_at::<10, _>(letters, at) == number(" usdc for "), "not a command");
            let days = Number::read(letters, at + 10);
            command.days = days.whole();
            assert(number_at::<9, _>(letters, days.end) == number(" days at "), "not a command");
            let rate = Number::read(letters, days.end + 9);
            command.min_rate = rate.hundredths();
            assert(letters[rate.end] == "%".as_bytes()[0], "not a command");
            assert(rate.end + 1 == text.length, "not a command");
        }
    } else if number_at::<8, _>(letters, 0) == number("confirm ") {
        command.kind = CONFIRM;
        assert(text.length == 8 + CODE_LENGTH, "not a command");
        command.code = number_at::<CODE_LENGTH, _>(letters, 8);
    } else if number_at::<7, _>(letters, 0) == number("balance") {
        command.kind = BALANCE;
        assert(text.length == 7, "not a command");
    } else {
        command.kind = CANCEL;
        assert(number_at::<6, _>(letters, 0) == number("cancel"), "not a command");
        assert(text.length == 6, "not a command");
    }
    command
}

/// `5`, `5.5` or `5.50`. No signs, commas or exponents.
struct Number {
    digits: Field,
    whole_digits: u32,
    /// 0 if there is no dot.
    cent_digits: u32,
    end: u32,
}

impl Number {
    /// Reads as far as the number goes: at most seven digits, a dot and two more.
    fn read(letters: [u8; MAX_SUBJECT], start: u32) -> Self {
        let mut digits = 0;
        let mut whole_digits = 0;
        let mut cent_digits = 0;
        let mut length = 0;
        let mut dotted = false;
        let mut ended = false;
        for i in 0..11 {
            let byte = letters[start + i];
            let digit = (48 <= byte) & (byte <= 57);
            let dot = (byte == ".".as_bytes()[0]) & !dotted;
            ended = ended | !(digit | dot);
            if !ended {
                length += 1;
                dotted = dotted | dot;
                if digit {
                    digits = digits * 10 + byte as Field - 48;
                    if dotted {
                        cent_digits += 1;
                    } else {
                        whole_digits += 1;
                    }
                }
            }
        }
        assert(ended, "not a command");
        assert((1 <= whole_digits) & (whole_digits <= 7), "not a command");
        assert(!dotted | (cent_digits == 1) | (cent_digits == 2), "not a command");
        Number { digits, whole_digits, cent_digits, end: start + length }
    }

    fn hundredths(self) -> Field {
        if self.cent_digits == 0 {
            self.digits * 100
        } else if self.cent_digits == 1 {
            self.digits * 10
        } else {
            self.digits
        }
    }

    /// Up to three digits and no dot.
    fn whole(self) -> Field {
        assert(self.cent_digits == 0, "not a command");
        assert(self.whole_digits <= 3, "not a command");
        self.digits
    }
}
