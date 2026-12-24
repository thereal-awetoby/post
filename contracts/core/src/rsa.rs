//! RSA-2048 signature check (PKCS#1 v1.5, SHA-256, e = 65537), which is what
//! Gmail, Outlook, Yahoo and iCloud use to sign outgoing mail.

const LIMBS: usize = 64;
type Num = [u32; LIMBS];

/// ASN.1 prefix that says "a SHA-256 digest follows".
const SHA256_PREFIX: [u8; 19] = [
    0x30, 0x31, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01, 0x05,
    0x00, 0x04, 0x20,
];

fn load(bytes: &[u8; 256]) -> Num {
    let mut out = [0u32; LIMBS];
    for (limb, chunk) in out.iter_mut().zip(bytes.rchunks_exact(4)) {
        *limb = u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
    }
    out
}

/// `a - b`, and whether it went below zero.
fn sub(a: &Num, b: &Num) -> (Num, bool) {
    let mut out = [0u32; LIMBS];
    let mut borrow = false;
    for i in 0..LIMBS {
        let (d, b1) = a[i].overflowing_sub(b[i]);
        let (d, b2) = d.overflowing_sub(borrow as u32);
        out[i] = d;
        borrow = b1 | b2;
    }
    (out, borrow)
}

/// Montgomery product `a * b / 2^2048 mod n`.
fn mont_mul(a: &Num, b: &Num, n: &Num, n0: u32) -> Num {
    let mut t = [0u32; LIMBS + 2];
    for &ai in a.iter() {
        let mut carry = 0u64;
        for j in 0..LIMBS {
            let v = ai as u64 * b[j] as u64 + t[j] as u64 + carry;
            t[j] = v as u32;
            carry = v >> 32;
        }
        let v = t[LIMBS] as u64 + carry;
        t[LIMBS] = v as u32;
        t[LIMBS + 1] = (v >> 32) as u32;

        let m = t[0].wrapping_mul(n0);
        let mut carry = (m as u64 * n[0] as u64 + t[0] as u64) >> 32;
        for j in 1..LIMBS {
            let v = m as u64 * n[j] as u64 + t[j] as u64 + carry;
            t[j - 1] = v as u32;
            carry = v >> 32;
        }
        let v = t[LIMBS] as u64 + carry;
        t[LIMBS - 1] = v as u32;
        t[LIMBS] = t[LIMBS + 1] + (v >> 32) as u32;
    }
    let mut low = [0u32; LIMBS];
    low.copy_from_slice(&t[..LIMBS]);
    let (reduced, below) = sub(&low, n);
    if t[LIMBS] != 0 || !below {
        reduced
    } else {
        low
    }
}

/// True if `signature` is `digest` signed by the owner of `modulus`.
pub fn verify(modulus: &[u8; 256], signature: &[u8; 256], digest: &[u8; 32]) -> bool {
    let n = load(modulus);
    let s = load(signature);
    // A real 2048-bit modulus is odd and uses its top bit; the signature must be below it.
    if n[0] & 1 == 0 || n[LIMBS - 1] >> 31 == 0 || !sub(&s, &n).1 {
        return false;
    }

    // n0 = -1 / n mod 2^32, by Newton's method.
    let mut inv = 1u32;
    for _ in 0..5 {
        inv = inv.wrapping_mul(2u32.wrapping_sub(n[0].wrapping_mul(inv)));
    }
    let n0 = inv.wrapping_neg();

    // R mod n is 2^2048 - n. Doubling it 64 times and squaring 5 times gives R^2 mod n.
    let mut r2 = sub(&[0u32; LIMBS], &n).0;
    for _ in 0..64 {
        let mut top = 0u32;
        for limb in r2.iter_mut() {
            let next = *limb >> 31;
            *limb = (*limb << 1) | top;
            top = next;
        }
        let (reduced, below) = sub(&r2, &n);
        if top != 0 || !below {
            r2 = reduced;
        }
    }
    for _ in 0..5 {
        r2 = mont_mul(&r2, &r2, &n, n0);
    }

    // signature ^ 65537 mod n
    let base = mont_mul(&s, &r2, &n, n0);
    let mut acc = base;
    for _ in 0..16 {
        acc = mont_mul(&acc, &acc, &n, n0);
    }
    acc = mont_mul(&acc, &base, &n, n0);
    let mut one = [0u32; LIMBS];
    one[0] = 1;
    let plain = mont_mul(&acc, &one, &n, n0);

    // The result must be exactly: 00 01 ff..ff 00 <prefix> <digest>
    let mut em = [0u8; 256];
    for (chunk, limb) in em.rchunks_exact_mut(4).zip(plain.iter()) {
        chunk.copy_from_slice(&limb.to_be_bytes());
    }
    em[0] == 0
        && em[1] == 1
        && em[2..204].iter().all(|&b| b == 0xff)
        && em[204] == 0
        && em[205..224] == SHA256_PREFIX
        && em[224..] == digest[..]
}
