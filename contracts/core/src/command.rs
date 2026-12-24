//! Turns an email subject into a command. The whole subject has to match, so a
//! reply ("Re: Send 5 USDC to ...") or any extra word is not a command.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Command<'a> {
    Balance,
    /// Takes back offers whose round is still open.
    Cancel,
    /// Amounts are in the token's smallest unit (7 decimals).
    Send {
        amount: i128,
        to: &'a [u8],
    },
    /// `rate` is in hundredths of a percent a year: 4.25% is 425.
    Lend {
        amount: i128,
        days: u32,
        min_rate: u32,
    },
    /// Second step for amounts above the instant limit.
    Confirm {
        code: &'a [u8],
    },
}

const MAX_WORDS: usize = 8;
const UNITS_PER_CENT: i128 = 100_000;

pub fn parse(subject: &[u8]) -> Option<Command<'_>> {
    let mut words = [&b""[..]; MAX_WORDS];
    let mut count = 0;
    for word in subject.split(|&b| b == b' ') {
        *words.get_mut(count)? = word;
        count += 1;
    }
    let is = |word: &[u8], wanted: &str| word.eq_ignore_ascii_case(wanted.as_bytes());

    match &words[..count] {
        [verb] if is(verb, "balance") => Some(Command::Balance),
        [verb] if is(verb, "cancel") => Some(Command::Cancel),
        [verb, code] if is(verb, "confirm") && !code.is_empty() => Some(Command::Confirm { code }),
        [verb, sum, unit, link, to]
            if is(verb, "send") && is(unit, "usdc") && is(link, "to") && !to.is_empty() =>
        {
            Some(Command::Send { amount: amount(sum)?, to })
        }
        [verb, sum, unit, w1, days, w2, w3, rate]
            if is(verb, "lend")
                && is(unit, "usdc")
                && is(w1, "for")
                && is(w2, "days")
                && is(w3, "at") =>
        {
            Some(Command::Lend {
                amount: amount(sum)?,
                days: whole(days, 3)?,
                min_rate: hundredths(rate.strip_suffix(b"%")?)?,
            })
        }
        _ => None,
    }
}

fn amount(text: &[u8]) -> Option<i128> {
    let cents = hundredths(text)?;
    (cents > 0).then(|| i128::from(cents) * UNITS_PER_CENT)
}

/// `5`, `5.5` or `5.50`, as hundredths. No signs, commas or exponents.
fn hundredths(text: &[u8]) -> Option<u32> {
    let (units, cents) = match text.iter().position(|&b| b == b'.') {
        None => (text, 0),
        Some(dot) => {
            let fraction = &text[dot + 1..];
            let scale = if fraction.len() == 1 { 10 } else { 1 };
            (&text[..dot], whole(fraction, 2)? * scale)
        }
    };
    Some(whole(units, 7)? * 100 + cents)
}

fn whole(digits: &[u8], max_len: usize) -> Option<u32> {
    if digits.is_empty() || digits.len() > max_len {
        return None;
    }
    digits.iter().try_fold(0u32, |n, b| b.is_ascii_digit().then(|| n * 10 + u32::from(b - b'0')))
}
