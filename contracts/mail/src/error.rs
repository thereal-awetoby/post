use post_core::mail::MailError;
use soroban_sdk::contracterror;

/// Each contract here has its own range of numbers, so a failed transaction
/// shows which one refused.
#[contracterror]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Error {
    // The email can't be accepted at all.
    Malformed = 101,
    NotSigned = 102,
    Repeated = 103,
    Copied = 104,
    BadAddress = 105,
    WrongProvider = 106,
    UnknownKey = 107,
    BadSignature = 108,
    NotToUs = 109,
    Expired = 110,
    AlreadyUsed = 111,
    /// It says something else than the email it was made from.
    BadProof = 112,

    // It is genuine, but doesn't approve this.
    NotACommand = 120,
    UnknownProvider = 121,
    NotTheOwner = 122,
    NeedsConfirm = 123,
    NothingHeld = 124,
    NothingToApprove = 125,
    WrongCall = 126,
}

impl From<MailError> for Error {
    fn from(error: MailError) -> Self {
        match error {
            MailError::Malformed => Error::Malformed,
            MailError::NotSigned => Error::NotSigned,
            MailError::Repeated => Error::Repeated,
            MailError::Copied => Error::Copied,
            MailError::BadAddress => Error::BadAddress,
            MailError::WrongProvider => Error::WrongProvider,
        }
    }
}
