//! Closes a round: one rate for everyone.
//!
//! Lenders name the lowest rate they accept, borrowers the highest. The
//! cheapest lenders are matched with the keenest borrowers until the two sides
//! no longer meet.

const DAYS_PER_YEAR: i128 = 365;
const RATE_SCALE: i128 = 10_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bid {
    /// Order of arrival. At the same rate, whoever came first is filled first.
    pub id: u32,
    /// Hundredths of a percent a year.
    pub rate: u32,
    pub amount: i128,
    pub filled: i128,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Closing {
    pub rate: u32,
    pub volume: i128,
}

/// Sorts both sides, sets `filled` on every bid and returns the closing rate,
/// or `None` if nobody could be matched.
pub fn close(lends: &mut [Bid], borrows: &mut [Bid]) -> Option<Closing> {
    lends.sort_unstable_by_key(|bid| (bid.rate, bid.id));
    borrows.sort_unstable_by_key(|bid| (u32::MAX - bid.rate, bid.id));

    let (mut l, mut b, mut volume) = (0, 0, 0);
    let (mut last_lend, mut last_borrow) = (0, 0);
    while l < lends.len() && b < borrows.len() && lends[l].rate <= borrows[b].rate {
        let (lend, borrow) = (&mut lends[l], &mut borrows[b]);
        let take = (lend.amount - lend.filled).min(borrow.amount - borrow.filled);
        if take > 0 {
            lend.filled += take;
            borrow.filled += take;
            volume += take;
            (last_lend, last_borrow) = (lend.rate, borrow.rate);
        }
        if lend.filled >= lend.amount {
            l += 1;
        }
        if borrow.filled >= borrow.amount {
            b += 1;
        }
    }
    if volume == 0 {
        return None;
    }
    // Every rate in low..=high is acceptable to all who were matched, and beats
    // the offer of nobody who was left out. Take the middle.
    let low = borrows.get(b).map_or(last_lend, |next| next.rate.max(last_lend));
    let high = lends.get(l).map_or(last_borrow, |next| next.rate.min(last_borrow));
    Some(Closing { rate: low + (high - low) / 2, volume })
}

/// Interest a lender earns, rounded down.
pub fn interest_earned(amount: i128, rate: u32, days: u32) -> i128 {
    amount * i128::from(rate) * i128::from(days) / (RATE_SCALE * DAYS_PER_YEAR)
}

/// Interest a borrower owes, rounded up, so a round never comes up short.
pub fn interest_owed(amount: i128, rate: u32, days: u32) -> i128 {
    let scale = RATE_SCALE * DAYS_PER_YEAR;
    (amount * i128::from(rate) * i128::from(days) + scale - 1) / scale
}
