//! Reads the header block that a mail provider signed, as `contracts/core` does
//! for letters sent in the open. It is stricter here: anything unusual can't be
//! proven at all. It doesn't look for what no provider would sign, such as a
//! header without a colon.

use crate::text::{find, number, number_at, Text};

pub global MAX_ADDRESS: u32 = 62;
pub global MAX_DOMAIN: u32 = 31;
pub global MAX_SUBJECT: u32 = 100;
pub global MAX_MESSAGE_ID: u32 = 124;
global MAX_NAME: u32 = 100;
global MAX_SELECTOR: u32 = 40;
global MAX_LINES: u32 = 16;

global CR: u8 = 13;
global LF: u8 = 10;

pub struct Mail {
    pub from: Text<MAX_ADDRESS>,
    pub to: Text<MAX_ADDRESS>,
    pub subject: Text<MAX_SUBJECT>,
    pub message_id: Text<MAX_MESSAGE_ID>,
    /// The provider that signed, for example `gmail.com`.
    pub domain: Text<MAX_DOMAIN>,
    /// When the provider signed, in Unix seconds.
    pub signed_at: Field,
}

pub fn read<let N: u32>(block: [u8; N], length: u32) -> Mail {
    let lines = Lines::of(block, length);
    let from = lines.only("from:");
    let to = lines.only("to:");
    let subject = lines.only("subject:");
    let message_id = lines.only("message-id:");
    let signature = lines.only("dkim-signature:");
    assert(lines.count_of("cc:") == 0, "copied");
    // The provider's own signature line comes last, with nothing after `b=`.
    assert(signature.end == length, "malformed");
    assert(number_at::<2, _>(block, length - 2) == number("b="), "malformed");

    let (domain, signed_at) = read_signature(block, signature);
    Mail {
        from: address(block, from),
        to: address(block, to),
        subject: Text::cut(block, subject.start, subject.end - subject.start),
        message_id: Text::cut(block, message_id.start, message_id.end - message_id.start),
        domain,
        signed_at,
    }
}

/// Where a header's value is, without its line break.
struct Span {
    start: u32,
    end: u32,
}

struct Lines {
    starts: [u32; MAX_LINES],
    ends: [u32; MAX_LINES],
    /// How each line begins, as a number for every length up to 15 letters.
    beginnings: [[Field; 16]; MAX_LINES],
}

impl Lines {
    /// Finds every line. Lines end with CR LF, and neither appears elsewhere.
    fn of<let N: u32>(block: [u8; N], length: u32) -> Self {
        // Safety: a list that leaves a line out or adds one fails the counts below.
        let (starts, count) = unsafe { find_lines(block, length) };
        assert(starts[0] == 0);
        assert(count <= MAX_LINES, "too many lines");

        let mut ends = [0; MAX_LINES];
        let mut beginnings = [[0; 16]; MAX_LINES];
        let mut last = 0;
        let mut exists = count != 0;
        for i in 0..MAX_LINES {
            exists = exists & (i != count);
            if exists {
                if i > 0 {
                    assert(starts[i] >= last + 2);
                    assert(block[starts[i] - 2] == CR);
                    assert(block[starts[i] - 1] == LF);
                    ends[i - 1] = starts[i] - 2;
                }
                last = starts[i];
                ends[i] = length;
                for j in 0..15 {
                    beginnings[i][j + 1] = beginnings[i][j] * 256 + block[starts[i] + j] as Field;
                }
            }
        }
        assert(last < length);

        let mut returns = 1;
        let mut feeds = 1;
        for byte in block {
            returns += (byte == CR) as Field;
            feeds += (byte == LF) as Field;
        }
        assert(returns == count as Field, "malformed");
        assert(feeds == count as Field, "malformed");
        Lines { starts, ends, beginnings }
    }

    fn count_of<let L: u32>(self, name: str<L>) -> Field {
        self.beginnings.map(|b| (b[L] == number(name)) as Field).reduce(|a, b| a + b)
    }

    /// The value of a header that has to be there exactly once.
    fn only<let L: u32>(self, name: str<L>) -> Span {
        assert(self.count_of(name) == 1, "missing or repeated");
        let mut start = 0;
        let mut end = 0;
        for i in 0..MAX_LINES {
            if self.beginnings[i][L] == number(name) {
                start = self.starts[i] + L;
                end = self.ends[i];
            }
        }
        assert(start < end, "malformed");
        Span { start, end }
    }
}

unconstrained fn find_lines<let N: u32>(block: [u8; N], length: u32) -> ([u32; MAX_LINES], u32) {
    let mut starts = [0; MAX_LINES];
    let mut count = 1;
    for i in 2..length {
        if (block[i - 2] == CR) & (block[i - 1] == LF) {
            if count < MAX_LINES {
                starts[count] = i;
            }
            count += 1;
        }
    }
    (starts, count)
}

/// Providers write `v=1; a=rsa-sha256; c=relaxed/relaxed; d=gmail.com;
/// s=20251104; t=1798030005; ...` in this order, so there is no need to search.
fn read_signature<let N: u32>(block: [u8; N], line: Span) -> (Text<MAX_DOMAIN>, Field) {
    let mut at = line.start;
    assert(number_at::<19, _>(block, at) == number("v=1; a=rsa-sha256; "), "malformed");
    at += 19;
    assert(number_at::<21, _>(block, at) == number("c=relaxed/relaxed; d="), "malformed");
    at += 21;

    // Safety: each of these three ends at the first semicolon, which is checked.
    let end = unsafe { find(block, at, SEMICOLON) };
    let domain: Text<MAX_DOMAIN> = value(block, at, end);
    at = end;
    assert(number_at::<4, _>(block, at) == number("; s="), "malformed");
    at += 4;
    // Safety: as above.
    let end = unsafe { find(block, at, SEMICOLON) };
    let _: Text<MAX_SELECTOR> = value(block, at, end);
    at = end;
    assert(number_at::<4, _>(block, at) == number("; t="), "malformed");
    at += 4;
    // Safety: as above.
    let end = unsafe { find(block, at, SEMICOLON) };
    let time: Text<10> = value(block, at, end);
    assert(end < line.end, "malformed");

    // Ten digits last until the year 2286.
    assert(time.length == 10, "malformed");
    (domain, time.bytes.fold(0, |sum, b| sum * 10 + digit(b) as Field))
}

global SEMICOLON: u8 = 59;

/// The value of a tag, from `start` up to the semicolon at `end`.
fn value<let N: u32, let L: u32>(block: [u8; N], start: u32, end: u32) -> Text<L> {
    let value = Text::cut(block, start, end - start);
    for byte in value.bytes {
        assert(byte != SEMICOLON);
    }
    assert(block[end] == SEMICOLON);
    value
}

fn digit(byte: u8) -> u8 {
    assert((48 <= byte) & (byte <= 57), "malformed");
    byte - 48
}

/// The address in `ada@mail.test` or `Any Name <ada@mail.test>`. Whoever uses
/// it still has to check its letters.
fn address<let N: u32>(block: [u8; N], line: Span) -> Text<MAX_ADDRESS> {
    let bracketed = block[line.end - 1] == ">".as_bytes()[0];
    if bracketed {
        // Safety: checked to be a bracket. The name before it may not hold
        // another, and neither may an address.
        let open = unsafe { find(block, line.start, "<".as_bytes()[0]) };
        assert(block[open] == "<".as_bytes()[0], "bad address");
        assert(open < line.end, "bad address");
        check_name(Text::cut(block, line.start, open - line.start));
        Text::cut(block, open + 1, line.end - 1 - (open + 1))
    } else {
        Text::cut(block, line.start, line.end - line.start)
    }
}

/// Refuses names that could hide a second address: those with a bracket or a
/// backslash, or with `,` `;` `:` or `@` outside of quotes.
fn check_name(name: Text<MAX_NAME>) {
    let weight = name.bytes.map(|b| NAME_WEIGHT[b as u32]).reduce(|a, b| a + b);
    if weight != 0 {
        // Two quotes, around everything but the space before the bracket.
        assert(weight as u32 / QUOTE as u32 == 2, "unusual name");
        assert(name.bytes[0] == "\"".as_bytes()[0], "unusual name");
        let last = name.bytes[name.length - 1];
        let before = name.bytes[name.length - 2];
        let closed = (last == "\"".as_bytes()[0])
            | ((last == " ".as_bytes()[0]) & (before == "\"".as_bytes()[0]));
        assert(closed, "unusual name");
    }
}

/// More than all special letters of a name can add up to.
global QUOTE: Field = 256;
global NEVER: Field = 65536;
global NAME_WEIGHT: [Field; 256] = name_weight();

fn name_weight() -> [Field; 256] {
    let mut table = [0; 256];
    for b in ",;:@".as_bytes() {
        table[b as u32] = 1;
    }
    for b in "<>\\".as_bytes() {
        table[b as u32] = NEVER;
    }
    table["\"".as_bytes()[0] as u32] = QUOTE;
    table
}
