//! What the circuit reads and what it refuses, without the signature. Whole
//! emails run through it in `test/seal.test.ts`.

use crate::{account::Address, mail::{Mail, read}, text::{number, Text}};
use crate::command::{BALANCE, CANCEL, Command, CONFIRM, LEND, parse, SEND};

/// A header block, one line after the other.
struct Block {
    bytes: BoundedVec<u8, 1024>,
}

impl Block {
    fn line<let N: u32>(mut self, line: str<N>) -> Self {
        self.bytes.extend_from_array(line.as_bytes());
        self.bytes.extend_from_array("\r\n".as_bytes());
        self
    }

    /// Adds the signature line, as providers write it.
    fn sign(self) -> Mail {
        self.sign_with(
            "v=1; a=rsa-sha256; c=relaxed/relaxed; d=mail.test; s=1; t=1800000000; h=from:to; b=",
        )
    }

    fn sign_with<let N: u32>(mut self, signature: str<N>) -> Mail {
        self.bytes.extend_from_array("dkim-signature:".as_bytes());
        self.bytes.extend_from_array(signature.as_bytes());
        read(self.bytes.storage(), self.bytes.len())
    }
}

fn written_by<let N: u32>(from: str<N>) -> Block {
    Block { bytes: BoundedVec::new() }
        .line("to:pay@post.test")
        .line("subject:Cancel")
        .line("message-id:<1@mail.test>")
        .line(from)
}

fn text<let N: u32, let M: u32>(text: str<N>) -> Text<M> {
    Text::cut(text.as_bytes(), 0, N)
}

fn assert_is<let N: u32, let M: u32>(found: Text<N>, wanted: str<M>) {
    assert(found.bytes == text::<M, N>(wanted).bytes);
    assert(found.length == M);
}

#[test]
fn reads_an_email() {
    let mail = written_by("from:ada@mail.test").line("date:today").sign();
    assert_is(mail.from, "ada@mail.test");
    assert_is(mail.to, "pay@post.test");
    assert_is(mail.subject, "Cancel");
    assert_is(mail.message_id, "<1@mail.test>");
    assert_is(mail.domain, "mail.test");
    assert(mail.signed_at == 1800000000);
}

#[test]
fn finds_the_address_behind_a_name() {
    let mail = written_by("from:Ada Obi <ada@mail.test>").sign();
    assert_is(mail.from, "ada@mail.test");
    let mail = written_by("from:\"Obi, Ada (ada@home)\" <ada@mail.test>").sign();
    assert_is(mail.from, "ada@mail.test");
}

#[test(should_fail_with = "unusual name")]
fn a_name_has_no_brackets() {
    let _ = written_by("from:Eve> <ada@mail.test>").sign();
}

#[test(should_fail_with = "unusual name")]
fn a_name_cannot_hide_the_end_of_its_quotes() {
    let _ = written_by("from:\"Ada\\\", eve@mail.test\" <ada@mail.test>").sign();
}

#[test(should_fail_with = "unusual name")]
fn a_name_cannot_end_its_quotes_early() {
    let _ = written_by("from:\"Ada\" eve@mail.test, <ada@mail.test>").sign();
}

#[test(should_fail_with = "missing or repeated")]
fn there_is_one_sender() {
    let _ = written_by("from:ada@mail.test").line("from:eve@mail.test").sign();
}

#[test(should_fail_with = "missing or repeated")]
fn the_sender_has_to_be_signed() {
    let _ = written_by("x-from:ada@mail.test").sign();
}

#[test(should_fail_with = "copied")]
fn nobody_else_gets_a_copy() {
    let _ = written_by("from:ada@mail.test").line("cc:eve@mail.test").sign();
}

#[test(should_fail_with = "malformed")]
fn no_line_ends_with_a_line_feed_alone() {
    let _ = written_by("from:ada@mail.test\nx:y").sign();
}

#[test(should_fail_with = "malformed")]
fn no_line_ends_with_a_carriage_return_alone() {
    let _ = written_by("from:ada@mail.test\rx:y").sign();
}

#[test(should_fail)]
fn the_two_belong_together() {
    let _ = written_by("from:ada@mail.test\nx:\ry").sign();
}

#[test(should_fail_with = "malformed")]
fn no_header_is_empty() {
    let _ = written_by("from:").sign();
}

#[test(should_fail_with = "too many lines")]
fn every_line_is_looked_at() {
    let mut block = written_by("from:ada@mail.test");
    for _ in 0..12 {
        block = block.line("x:y");
    }
    let _ = block.sign();
}

/// Servers on the way sign emails too, in lines with other names.
#[test(should_fail_with = "malformed")]
fn only_the_last_line_is_the_signature() {
    let mut block = written_by("from:ada@mail.test").line(
        "dkim-signature:v=1; a=rsa-sha256; c=relaxed/relaxed; d=mail.test; s=1; t=1800000000; b=",
    );
    block.bytes.extend_from_array("arc-message-signature:i=1; d=mail.test; b=".as_bytes());
    let _ = read(block.bytes.storage(), block.bytes.len());
}

#[test(should_fail_with = "malformed")]
fn the_signature_is_left_out_of_what_it_signs() {
    let _ = written_by("from:ada@mail.test").sign_with(
        "v=1; a=rsa-sha256; c=relaxed/relaxed; d=mail.test; s=1; t=1800000000; b=AAAA",
    );
}

#[test(should_fail_with = "malformed")]
fn other_kinds_of_signature_are_not_read() {
    let _ = written_by("from:ada@mail.test").sign_with(
        "v=1; a=rsa-sha512; c=relaxed/relaxed; d=mail.test; s=1; t=1800000000; b=",
    );
}

#[test(should_fail_with = "malformed")]
fn other_ways_to_write_headers_are_not_read() {
    let _ = written_by("from:ada@mail.test").sign_with(
        "v=1; a=rsa-sha256; c=simple/relaxed; d=mail.test; s=1; t=1800000000; b=",
    );
}

#[test(should_fail_with = "malformed")]
fn tags_come_in_one_order() {
    let _ = written_by("from:ada@mail.test").sign_with(
        "v=1; a=rsa-sha256; c=relaxed/relaxed; d=mail.test; q=1; s=1; t=1800000000; b=",
    );
}

#[test(should_fail_with = "malformed")]
fn the_time_follows_the_selector() {
    let _ = written_by("from:ada@mail.test").sign_with(
        "v=1; a=rsa-sha256; c=relaxed/relaxed; d=mail.test; s=1; x=1800000000; t=1800000000; b=",
    );
}

#[test(should_fail_with = "malformed")]
fn the_time_has_ten_digits() {
    let _ = written_by("from:ada@mail.test").sign_with(
        "v=1; a=rsa-sha256; c=relaxed/relaxed; d=mail.test; s=1; t=180000000; b=",
    );
}

fn command<let N: u32>(subject: str<N>) -> Command {
    parse(text(subject))
}

#[test]
fn reads_every_command() {
    assert(command("balance").kind == BALANCE);
    assert(command("CANCEL").kind == CANCEL);

    let send = command("Send 1234567.8 USDC to Tunde@mail.test");
    assert((send.kind == SEND) & (send.amount == 123456780));
    assert_is(send.to, "Tunde@mail.test");

    let lend = command("lend 150 usdc for 30 days at 4.25%");
    assert((lend.kind == LEND) & (lend.amount == 15000));
    assert((lend.days == 30) & (lend.min_rate == 425));

    let confirm = command("Confirm 0123456789ABCDEF");
    assert((confirm.kind == CONFIRM) & (confirm.code == number("0123456789abcdef")));
}

#[test(should_fail_with = "not a command")]
fn a_reply_is_no_command() {
    let _ = command("Re: Send 5 USDC to tunde@mail.test");
}

#[test(should_fail_with = "not a command")]
fn a_command_is_the_whole_subject() {
    let _ = command("Cancel that");
}

#[test(should_fail_with = "not a command")]
fn a_command_is_spelled_out() {
    let _ = command("Cancle");
}

#[test(should_fail_with = "not a command")]
fn a_code_has_sixteen_letters() {
    let _ = command("Confirm 0123456789abcde");
}

#[test(should_fail_with = "not a command")]
fn only_dollars_are_lent() {
    let _ = command("Lend 5 EURC for 30 days at 3%");
}

#[test(should_fail_with = "not a command")]
fn the_time_is_in_days() {
    let _ = command("Lend 5 USDC for 30 week at 3%");
}

#[test(should_fail_with = "not a command")]
fn a_time_has_three_digits_at_most() {
    let _ = command("Lend 5 USDC for 1000 days at 3%");
}

#[test(should_fail_with = "not a command")]
fn a_time_is_a_whole_number() {
    let _ = command("Lend 5 USDC for 3.5 days at 3%");
}

#[test(should_fail_with = "not a command")]
fn a_question_is_one_word() {
    let _ = command("Balances");
}

#[test(should_fail_with = "not a command")]
fn a_rate_is_a_percentage() {
    let _ = command("Lend 5 USDC for 30 days at 3x");
}

#[test(should_fail_with = "not a command")]
fn nothing_follows_the_rate() {
    let _ = command("Lend 5 USDC for 30 days at 3%.");
}

#[test(should_fail_with = "not a command")]
fn amounts_have_seven_digits_at_most() {
    let _ = command("Send 12345678 USDC to tunde@mail.test");
}

#[test(should_fail_with = "not a command")]
fn amounts_have_no_commas() {
    let _ = command("Send 1,000 USDC to tunde@mail.test");
}

#[test(should_fail_with = "not a command")]
fn amounts_stop_at_cents() {
    let _ = command("Send 5.555 USDC to tunde@mail.test");
}

#[test(should_fail_with = "not a command")]
fn nothing_is_no_amount() {
    let _ = command("Send 0.00 USDC to tunde@mail.test");
}

fn account<let N: u32>(address: str<N>) -> Field {
    Address::of(text(address)).account(7)
}

#[test]
fn every_spelling_of_a_gmail_address_is_one_account() {
    assert(account("Ada.O.bi+shop@Gmail.com") == account("adaobi@gmail.com"));
    // Elsewhere, a dot makes another address.
    assert(account("ada.obi@mail.test") != account("adaobi@mail.test"));
}

#[test(should_fail_with = "bad address")]
fn tags_are_only_for_gmail() {
    let _ = account("ada+shop@mail.test");
}

#[test(should_fail_with = "bad address")]
fn addresses_are_made_of_plain_letters() {
    let _ = account("ada!@mail.test");
}

#[test(should_fail_with = "bad address")]
fn an_address_has_a_name() {
    let _ = account("@mail.test");
}

#[test(should_fail_with = "bad address")]
fn an_address_has_a_provider() {
    let _ = account("ada@");
}

#[test(should_fail_with = "bad address")]
fn dots_are_no_name_at_gmail() {
    let _ = account("...@gmail.com");
}
