use post_core::command::{parse, Command::*};

#[test]
fn commands() {
    let usdc = |cents: i128| cents * 100_000;
    for (subject, expected) in [
        ("Balance", Balance),
        ("cancel", Cancel),
        ("Send 5 USDC to a@b.test", Send { amount: usdc(500), to: b"a@b.test" }),
        ("send 0.05 usdc to a@b.test", Send { amount: usdc(5), to: b"a@b.test" }),
        ("SEND 12.5 USDC TO a@b.test", Send { amount: usdc(1250), to: b"a@b.test" }),
        ("Lend 50 USDC for 30 days at 4%", Lend { amount: usdc(5000), days: 30, min_rate: 400 }),
        ("Confirm k3v9x2mq", Confirm { code: b"k3v9x2mq" }),
    ] {
        assert_eq!(parse(subject.as_bytes()), Some(expected), "{subject}");
    }
}

#[test]
fn anything_else_is_not_a_command() {
    for subject in [
        "",
        "Hello",
        "Re: Send 5 USDC to a@b.test",
        "Fwd: Send 5 USDC to a@b.test",
        "Out of office Re: Send 5 USDC to a@b.test",
        "Send 5 USDC to a@b.test please",
        "Send 5 USDC to a@b.test ",
        "Send  5 USDC to a@b.test",
        "Send 5 USDC to",
        "Send 5 USD to a@b.test",
        "Send 0 USDC to a@b.test",
        "Send -5 USDC to a@b.test",
        "Send +5 USDC to a@b.test",
        "Send 5. USDC to a@b.test",
        "Send .5 USDC to a@b.test",
        "Send 5.001 USDC to a@b.test",
        "Send 1,000 USDC to a@b.test",
        "Send 1e3 USDC to a@b.test",
        "Send 99999999 USDC to a@b.test",
        "Lend 50 USDC for 30 days at 4",
        "Lend 50 USDC for 30 days at %",
        "Lend 50 USDC for 1000 days at 4%",
        "Steal 50 USDC for 30 days at 4%",
        "Borrow 50 USDC for 30 days at 4%",
        "Confirm",
        "=?UTF-8?Q?Send_5_USDC_to_a@b.test?=",
    ] {
        assert_eq!(parse(subject.as_bytes()), None, "{subject:?}");
    }
}
