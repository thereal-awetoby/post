//! Checks the proof of a sealed letter. What a proof says is in `circuit/`.
//!
//! The mathematics is Nethermind's verifier for Noir. This contract only ties
//! it to our circuit, for good: there is no way to change the key.
#![no_std]

use soroban_sdk::{contract, contractimpl, symbol_short, Bytes, Env, Symbol};
use ultrahonk_soroban_verifier::{Flavour, UltraHonkVerifier, VerifyError, VkLoadError};

const VERIFIER: Symbol = symbol_short!("verifier");

#[contract]
pub struct Seal;

#[contractimpl]
impl Seal {
    /// `circuit_key` identifies the circuit: it is `circuit/letter.vk`.
    pub fn __constructor(env: Env, circuit_key: Bytes) -> Result<(), VkLoadError> {
        // The other flavour of proof doesn't hide anything.
        let verifier = UltraHonkVerifier::new(&env, Flavour::Zk, &circuit_key)?;
        env.storage().instance().set(&VERIFIER, &verifier);
        Ok(())
    }

    pub fn circuit_key(env: Env) -> Bytes {
        verifier(&env).vk_bytes()
    }

    /// Fails unless `proof` shows that there is an email with these facts.
    pub fn verify(env: Env, facts: Bytes, proof: Bytes) -> Result<(), VerifyError> {
        verifier(&env).verify(&proof, &facts)
    }
}

fn verifier(env: &Env) -> UltraHonkVerifier {
    env.storage().instance().get(&VERIFIER).unwrap()
}
