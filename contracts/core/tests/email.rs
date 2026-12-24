//! An email signed with a throwaway 2048-bit key, checked end to end, then the
//! same check with every part of it changed.

use post_core::{command, mail, rsa};

const MODULUS: &str = "\
    dd0ae8c2e597e9675334e821d36d810ce7dda70db1ee0f9e56a4080e596969b73eebd4a0b407de3e18e6f593df\
    15d774c71db0b5e5982a528dface5f1b5c00621be1be72f63edf011f33249d0ef2560a13d126f74d5d18e1b62c\
    1cdc4f6fedb85591011be375a55e8870ed21724af0b7be2832ed39f37979fbd9a7b9063080e28c029299bc51e0\
    b1dc4de4a3087975045c8a77e8898c8afc68bd41b20c78c032c5367cda465469ecbe041af2be186c618bfae03d\
    1f6c1aae7bddd8ca38fa50b920974ff2368e3c2dce16306119a681ff80e572ca8b59d5f13a3e6b499675a367ae\
    f80970fb1d7a51254eae55233cee151b0c5cb7e4ae0bb1bd998f5a580678f1";

const SIGNATURE: &str = "\
    6522aeaaf9825602b901f98981b4468ae0ebe342269eda31a8cc139be62d272bdfb18fbe0389abdb2bd007512c\
    95dbc010201be1b5f1e2e32787a313353c77aa828ce2267dc6ee44ec7cf19d155d2c30a59fbb853ca29bd115cb\
    6258d4b9561f00bb1bfab072b67d7ada38f6fe806296d57de36400b0ffb92cc3e91887f9c4ade9b439257564db\
    236936ad7d0219d911a91b020dfaf02d94b750a5f00708d22293404fd4219b0b40cda4a189e6646ed79ab7c755\
    d6eead4f887603abdd2c6d474fb52a8e0b35aafdd9e0b80b90bc8aedbadcc75995892739f1e4c3609dc345d032\
    8afdf72e4c4e0e37b50168ea35789f700968d48e93de9925f7914f348748fd";

const DIGEST: &str = "\
    b06d199c8d8e7db7d0df2bdaab97f544e5fb8f7eb19800f5c25427736401afee";

const BLOCK: &[u8] = b"to:pay@post.test\r\n\
    subject:Send 5 USDC to tunde@example.com\r\n\
    message-id:<CAF1x=a7@mail.test>\r\n\
    date:Wed, 23 Dec 2026 10:15:00 +0100\r\n\
    from:Ada Obi <ada.obi@mail.test>\r\n\
    mime-version:1.0\r\n\
    dkim-signature:v=1; a=rsa-sha256; c=relaxed/relaxed; d=mail.test; s=2026; t=1798017300; \
    x=1798622100; h=to:subject:message-id:date:from:mime-version:from:to:cc:subject:date:\
    message-id:reply-to; bh=47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=; b=";

fn hex<const N: usize>(text: &str) -> [u8; N] {
    assert_eq!(text.len(), N * 2);
    core::array::from_fn(|i| u8::from_str_radix(&text[i * 2..i * 2 + 2], 16).unwrap())
}

/// The signed block with one piece of text swapped.
fn swap(from: &str, to: &str) -> Vec<u8> {
    let block = std::str::from_utf8(BLOCK).unwrap();
    assert_eq!(block.matches(from).count(), 1, "{from:?} should appear once");
    block.replace(from, to).into_bytes()
}

#[test]
fn signed_email_becomes_a_command() {
    assert!(rsa::verify(&hex(MODULUS), &hex(SIGNATURE), &hex(DIGEST)));
    let mail = mail::read(BLOCK).unwrap();
    assert_eq!(mail.from, b"ada.obi@mail.test");
    assert_eq!(mail.to, b"pay@post.test");
    assert_eq!(mail.domain, b"mail.test");
    assert_eq!(mail.signed_at, 1_798_017_300);
    assert_eq!(
        command::parse(mail.subject),
        Some(command::Command::Send { amount: 50_000_000, to: b"tunde@example.com" })
    );
}

#[test]
fn any_changed_byte_breaks_the_signature() {
    let (modulus, signature, digest) =
        (hex::<256>(MODULUS), hex::<256>(SIGNATURE), hex::<32>(DIGEST));
    for i in 0..256 {
        let mut bad = signature;
        bad[i] ^= 1;
        assert!(!rsa::verify(&modulus, &bad, &digest), "signature byte {i}");
        let mut bad = modulus;
        bad[i] ^= 1;
        assert!(!rsa::verify(&bad, &signature, &digest), "modulus byte {i}");
    }
    for i in 0..32 {
        let mut bad = digest;
        bad[i] ^= 1;
        assert!(!rsa::verify(&modulus, &signature, &bad), "digest byte {i}");
    }
}

#[test]
fn degenerate_signatures_are_refused() {
    let (modulus, digest) = (hex::<256>(MODULUS), hex::<32>(DIGEST));
    let mut one = [0u8; 256];
    one[255] = 1;
    for signature in [[0u8; 256], one, [0xff; 256], modulus] {
        assert!(!rsa::verify(&modulus, &signature, &digest));
    }
    assert!(!rsa::verify(&[0; 256], &hex(SIGNATURE), &digest));
}

#[test]
fn names_around_the_address_are_fine() {
    for from in [
        "from:ada.obi@mail.test",
        "from:<ada.obi@mail.test>",
        "from:\"Obi, Ada\" <ada.obi@mail.test>",
        "from:\"Ada \\\"Ace\\\" Obi\" <ada.obi@mail.test>",
        "from:=?UTF-8?B?QWRh?= <ada.obi@mail.test>",
    ] {
        let block = swap("from:Ada Obi <ada.obi@mail.test>", from);
        assert_eq!(mail::read(&block).unwrap().from, b"ada.obi@mail.test", "{from}");
    }
}

#[test]
fn tricks_in_the_headers_are_refused() {
    use mail::MailError::*;
    let from = "from:Ada Obi <ada.obi@mail.test>";
    let to = "to:pay@post.test\r\n";
    for (old, new, why) in [
        // A second sender, or a name that looks like one.
        (from, "from:eve@mail.test, Ada <ada.obi@mail.test>", BadAddress),
        (from, "from:ada.obi@mail.test <eve@mail.test>", BadAddress),
        (from, "from:<ada.obi@mail.test> <eve@mail.test>", BadAddress),
        (from, "from:\"Ada <ada.obi@mail.test>", BadAddress),
        (from, "from:Ada <ada.obi@mail.test> x", BadAddress),
        (from, "from:ada.obi@mail.test\r\nfrom:eve@mail.test", Repeated),
        // Signed by a provider that isn't the sender's.
        (from, "from:ada.obi@other.test", WrongProvider),
        (from, "from:ada.obi@mail.test.evil.test", WrongProvider),
        ("d=mail.test", "d=test", WrongProvider),
        // A copy that someone else could use, or no fixed destination.
        (to, "to:pay@post.test, eve@mail.test\r\n", BadAddress),
        (to, "to:pay@post.test\r\ncc:eve@mail.test\r\n", Copied),
        (to, "", NotSigned),
        ("message-id:<CAF1x=a7@mail.test>\r\n", "", NotSigned),
        // Not the kind of signature we accept.
        ("a=rsa-sha256", "a=rsa-sha1", Malformed),
        ("c=relaxed/relaxed", "c=simple/relaxed", Malformed),
        ("t=1798017300; ", "", Malformed),
        ("d=mail.test;", "d=mail.test; d=other.test;", Malformed),
        ("; b=", "; b=AAAA", Malformed),
        ("dkim-signature:", "arc-message-signature:", Malformed),
        (to, "dkim-signature:v=1\r\nto:pay@post.test\r\n", Malformed),
        (to, "to:pay@post.test\n", Malformed),
    ] {
        assert_eq!(mail::read(&swap(old, new)), Err(why), "{new:?}");
    }
    assert_eq!(mail::read(b""), Err(Malformed));
}

#[test]
fn one_mailbox_is_one_account() {
    let name = |a: &str| mail::AccountName::new(a.as_bytes()).map(|n| n.as_bytes().to_vec());
    assert_eq!(name("Ada.O.bi+shop@Gmail.com").unwrap(), b"adaobi@gmail.com");
    assert_eq!(name("Ada.Obi@mail.test").unwrap(), b"ada.obi@mail.test");
    let too_long = format!("{}@mail.test", "a".repeat(100));
    for bad in ["ada+shop@mail.test", "...@gmail.com", "ada", "a@b", "a@@b.c", &too_long] {
        assert!(name(bad).is_err(), "{bad}");
    }
    // A letter that only looks like an "a".
    assert!(name("\u{430}da@gmail.com").is_err());
}
