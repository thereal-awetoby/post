//! Reads the header block that a mail provider signed (DKIM, "relaxed" form).
//!
//! The block is exactly what went into the signature: one `name:value` per
//! line, lines separated by CRLF, and the provider's own `dkim-signature` line
//! last, with its `b=` value left empty. Reading is strict on purpose: anything
//! unusual is refused, never guessed at.

pub const MAX_ADDRESS: usize = 100;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MailError {
    /// Not a header block signed the way we support.
    Malformed,
    /// From, To, Subject or Message-ID isn't covered by the signature.
    NotSigned,
    /// One of those four appears more than once.
    Repeated,
    /// Someone else was copied in.
    Copied,
    /// Not a single plain address.
    BadAddress,
    /// The sender's address isn't at the provider that signed.
    WrongProvider,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Mail<'a> {
    pub from: &'a [u8],
    pub to: &'a [u8],
    pub subject: &'a [u8],
    pub message_id: &'a [u8],
    /// The provider that signed, for example `gmail.com`.
    pub domain: &'a [u8],
    /// When the provider signed, in Unix seconds.
    pub signed_at: u64,
}

pub fn read(block: &[u8]) -> Result<Mail<'_>, MailError> {
    let (mut from, mut to, mut subject, mut message_id) = (None, None, None, None);
    let mut rest = block;
    let signature = loop {
        let (line, tail) = split_line(rest)?;
        let colon = position(line, b':').ok_or(MailError::Malformed)?;
        let (name, value) = (&line[..colon], &line[colon + 1..]);
        // The signature line has to be the last one, and the only one.
        let Some(tail) = tail else {
            if name != b"dkim-signature" {
                return Err(MailError::Malformed);
            }
            break value;
        };
        match name {
            b"from" => once(&mut from, value)?,
            b"to" => once(&mut to, value)?,
            b"subject" => once(&mut subject, value)?,
            b"message-id" => once(&mut message_id, value)?,
            b"cc" => return Err(MailError::Copied),
            b"dkim-signature" => return Err(MailError::Malformed),
            _ => {}
        }
        rest = tail;
    };

    if tag(signature, b"v")? != b"1"
        || tag(signature, b"a")? != b"rsa-sha256"
        || !tag(signature, b"c")?.starts_with(b"relaxed/")
        || !tag(signature, b"b")?.is_empty()
    {
        return Err(MailError::Malformed);
    }
    let domain = tag(signature, b"d")?;
    let from = address(from.ok_or(MailError::NotSigned)?)?;
    if !domain_of(from).eq_ignore_ascii_case(domain) {
        return Err(MailError::WrongProvider);
    }
    Ok(Mail {
        from,
        to: address(to.ok_or(MailError::NotSigned)?)?,
        subject: subject.ok_or(MailError::NotSigned)?,
        message_id: message_id.ok_or(MailError::NotSigned)?,
        domain,
        signed_at: number(tag(signature, b"t")?).ok_or(MailError::Malformed)?,
    })
}

/// An address in the form that names an account: lower case and, for Gmail,
/// without dots or a `+tag`, because Gmail delivers all of those to one mailbox.
#[derive(Clone, Copy, Debug)]
pub struct AccountName {
    bytes: [u8; MAX_ADDRESS],
    len: usize,
}

impl AccountName {
    pub fn new(address: &[u8]) -> Result<Self, MailError> {
        if !is_address(address) {
            return Err(MailError::BadAddress);
        }
        let domain = domain_of(address);
        let gmail = domain.eq_ignore_ascii_case(b"gmail.com");
        let local = &address[..address.len() - domain.len() - 1];
        let local = match position(local, b'+') {
            Some(plus) if gmail => &local[..plus],
            // Other providers never send from a tagged address, so money sent
            // to one could not be reached.
            Some(_) => return Err(MailError::BadAddress),
            None => local,
        };
        let mut name = AccountName { bytes: [0; MAX_ADDRESS], len: 0 };
        for &b in local.iter().filter(|&&b| !(gmail && b == b'.')) {
            name.push(b);
        }
        if name.len == 0 {
            return Err(MailError::BadAddress);
        }
        name.push(b'@');
        for &b in domain {
            name.push(b);
        }
        Ok(name)
    }

    pub fn as_bytes(&self) -> &[u8] {
        &self.bytes[..self.len]
    }

    fn push(&mut self, b: u8) {
        self.bytes[self.len] = b.to_ascii_lowercase();
        self.len += 1;
    }
}

/// Splits off the first line. The second part is `None` on the last line.
fn split_line(block: &[u8]) -> Result<(&[u8], Option<&[u8]>), MailError> {
    match block.iter().position(|&b| b == b'\r' || b == b'\n') {
        None => Ok((block, None)),
        Some(end) if block[end..].starts_with(b"\r\n") => {
            Ok((&block[..end], Some(&block[end + 2..])))
        }
        Some(_) => Err(MailError::Malformed),
    }
}

fn once<'a>(slot: &mut Option<&'a [u8]>, value: &'a [u8]) -> Result<(), MailError> {
    match slot.replace(value) {
        None => Ok(()),
        Some(_) => Err(MailError::Repeated),
    }
}

/// The value of one tag in `v=1; a=rsa-sha256; ...`. It must appear exactly once.
fn tag<'a>(signature: &'a [u8], name: &[u8]) -> Result<&'a [u8], MailError> {
    let mut found = None;
    for part in signature.split(|&b| b == b';') {
        let part = part.trim_ascii();
        let Some(equals) = position(part, b'=') else {
            continue;
        };
        if part[..equals].trim_ascii() == name
            && found.replace(part[equals + 1..].trim_ascii()).is_some()
        {
            return Err(MailError::Malformed);
        }
    }
    found.ok_or(MailError::Malformed)
}

/// The address in `ada@mail.test` or `Any Name <ada@mail.test>`.
fn address(value: &[u8]) -> Result<&[u8], MailError> {
    let found = match value.strip_suffix(b">") {
        None => value,
        Some(inner) => {
            let open = inner.iter().rposition(|&b| b == b'<').ok_or(MailError::BadAddress)?;
            if !is_display_name(&inner[..open]) {
                return Err(MailError::BadAddress);
            }
            &inner[open + 1..]
        }
    };
    if is_address(found) {
        Ok(found)
    } else {
        Err(MailError::BadAddress)
    }
}

/// Refuses names that could hide a second address.
fn is_display_name(name: &[u8]) -> bool {
    let (mut quoted, mut escaped) = (false, false);
    for &b in name {
        match b {
            b'<' | b'>' => return false,
            _ if escaped => escaped = false,
            b'\\' => escaped = true,
            b'"' => quoted = !quoted,
            b',' | b';' | b':' | b'@' if !quoted => return false,
            _ => {}
        }
    }
    !quoted && !escaped
}

fn is_address(address: &[u8]) -> bool {
    let Some(at) = position(address, b'@') else {
        return false;
    };
    let (local, domain) = (&address[..at], &address[at + 1..]);
    address.len() <= MAX_ADDRESS
        && !local.is_empty()
        && local.iter().all(|b| b.is_ascii_alphanumeric() || b"._-+".contains(b))
        && domain.contains(&b'.')
        && domain.split(|&b| b == b'.').all(|label| {
            !label.is_empty() && label.iter().all(|b| b.is_ascii_alphanumeric() || *b == b'-')
        })
}

fn domain_of(address: &[u8]) -> &[u8] {
    position(address, b'@').map_or(&[], |at| &address[at + 1..])
}

fn position(bytes: &[u8], wanted: u8) -> Option<usize> {
    bytes.iter().position(|&b| b == wanted)
}

fn number(digits: &[u8]) -> Option<u64> {
    if digits.is_empty() || digits.len() > 12 {
        return None;
    }
    digits.iter().try_fold(0u64, |n, b| b.is_ascii_digit().then(|| n * 10 + u64::from(b - b'0')))
}
