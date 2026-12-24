//! Text of any length, in a place where every size is fixed.

/// Letters that one field element holds.
pub global WORD: u32 = 31;

/// Up to `N` letters. The bytes after `length` are zero.
pub struct Text<let N: u32> {
    pub bytes: [u8; N],
    pub length: u32,
}

impl<let N: u32> Text<N> {
    /// Cuts `length` letters out of a longer text.
    pub fn cut<let M: u32>(source: [u8; M], start: u32, length: u32) -> Self {
        assert(length <= N, "too long");
        let mut bytes = [0; N];
        let mut inside = true;
        for i in 0..N {
            inside = inside & (i != length);
            if inside {
                bytes[i] = source[start + i];
            }
        }
        Text { bytes, length }
    }

    pub fn to_lowercase(self) -> Self {
        Text { bytes: self.bytes.map(|b| LOWERCASE[b as u32]), length: self.length }
    }

    /// The text as field elements, `WORD` letters in each, padded with zeros at
    /// the end. Different texts always give different numbers.
    pub fn words<let W: u32>(self) -> [Field; W] {
        std::static_assert(W * WORD >= N, "too few words");
        let mut words = [0; W];
        for i in 0..W {
            for j in 0..WORD {
                let at = i * WORD + j;
                let byte = if at < N { self.bytes[at] } else { 0 };
                words[i] = words[i] * 256 + byte as Field;
            }
        }
        words
    }
}

/// A short text as a number, to compare with what `number_at` finds.
pub fn number<let N: u32>(text: str<N>) -> Field {
    text.as_bytes().fold(0, |sum, b| sum * 256 + b as Field)
}

/// The `N` letters from `start` on, as a number.
pub fn number_at<let N: u32, let M: u32>(source: [u8; M], start: u32) -> Field {
    let mut sum = 0;
    for i in 0..N {
        sum = sum * 256 + source[start + i] as Field;
    }
    sum
}

/// Where a letter is found first, or the end. Only a hint: check it.
pub unconstrained fn find<let N: u32>(source: [u8; N], from: u32, letter: u8) -> u32 {
    let mut at = from;
    while (at < N) & (source[at % N] != letter) {
        at += 1;
    }
    at
}

global LOWERCASE: [u8; 256] = lowercase();

fn lowercase() -> [u8; 256] {
    let mut table = [0; 256];
    for i in 0..256 {
        table[i] = if ("A".as_bytes()[0] as u32 <= i) & (i <= "Z".as_bytes()[0] as u32) {
            i as u8 + 32
        } else {
            i as u8
        };
    }
    table
}
