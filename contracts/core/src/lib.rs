//! The parts of the contracts that don't touch the ledger: checking a mail
//! provider's signature, reading the signed headers, turning a subject line
//! into a command, and closing an auction. No dependencies and no allocation,
//! so the same code runs inside the contracts and in plain unit tests.
#![cfg_attr(not(test), no_std)]
#![forbid(unsafe_code)]

pub mod auction;
pub mod command;
pub mod mail;
pub mod rsa;
