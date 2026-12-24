//! The mail providers' public keys, as published in their DNS records.
//!
//! This list is what users have to trust: whoever holds a listed key can write
//! emails for every address at that provider.

use crate::types::Key;
use soroban_sdk::{contractevent, BytesN, Env, Map};

#[contractevent]
pub struct KeyAdded {
    #[topic]
    pub domain_hash: BytesN<32>,
    pub public_key_hash: BytesN<32>,
    pub active_from: u64,
}

#[contractevent]
pub struct KeyRevoked {
    #[topic]
    pub domain_hash: BytesN<32>,
    pub public_key_hash: BytesN<32>,
}

/// Key hash, to the time from which it counts.
type Keys = Map<BytesN<32>, u64>;

fn load(env: &Env, domain_hash: &BytesN<32>) -> Option<Keys> {
    env.storage().persistent().get(&Key::Provider(domain_hash.clone()))
}

pub fn add(env: &Env, domain_hash: BytesN<32>, public_key_hash: BytesN<32>, active_from: u64) {
    let mut keys = load(env, &domain_hash).unwrap_or(Map::new(env));
    if keys.contains_key(public_key_hash.clone()) {
        return;
    }
    keys.set(public_key_hash.clone(), active_from);
    env.storage().persistent().set(&Key::Provider(domain_hash.clone()), &keys);
    KeyAdded { domain_hash, public_key_hash, active_from }.publish(env);
}

pub fn remove(env: &Env, domain_hash: BytesN<32>, public_key_hash: BytesN<32>) {
    let mut keys = load(env, &domain_hash).unwrap_or(Map::new(env));
    if keys.remove(public_key_hash.clone()).is_some() {
        env.storage().persistent().set(&Key::Provider(domain_hash.clone()), &keys);
        KeyRevoked { domain_hash, public_key_hash }.publish(env);
    }
}

pub fn is_trusted(env: &Env, domain_hash: &BytesN<32>, public_key_hash: &BytesN<32>) -> bool {
    load(env, domain_hash)
        .and_then(|keys| keys.get(public_key_hash.clone()))
        .is_some_and(|active_from| active_from <= env.ledger().timestamp())
}

pub fn has_any(env: &Env, domain_hash: &BytesN<32>) -> bool {
    load(env, domain_hash).is_some_and(|keys| !keys.is_empty())
}
