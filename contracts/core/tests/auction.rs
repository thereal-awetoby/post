use post_core::auction::{close, interest_earned, interest_owed, Bid, Closing};

fn bids(list: &[(u32, i128)]) -> Vec<Bid> {
    let bid = |(id, &(rate, amount)): (usize, &(u32, i128))| Bid {
        id: id as u32,
        rate,
        amount,
        filled: 0,
    };
    list.iter().enumerate().map(bid).collect()
}

#[test]
fn everyone_gets_one_rate() {
    let mut lends = bids(&[(300, 50), (400, 100), (450, 200), (700, 500)]);
    let mut borrows = bids(&[(600, 250), (475, 100), (350, 400)]);
    assert_eq!(close(&mut lends, &mut borrows), Some(Closing { rate: 462, volume: 350 }));
    assert_eq!(lends.iter().map(|b| b.filled).collect::<Vec<_>>(), [50, 100, 200, 0]);
    assert_eq!(borrows.iter().map(|b| b.filled).collect::<Vec<_>>(), [250, 100, 0]);
}

#[test]
fn a_part_filled_bid_sets_the_rate() {
    // Lenders ask for 4%, borrowers want more than there is: they bid it up.
    let (mut lends, mut borrows) = (bids(&[(400, 100)]), bids(&[(500, 150)]));
    assert_eq!(close(&mut lends, &mut borrows).unwrap().rate, 500);
    // The other way round, lenders compete it down.
    let (mut lends, mut borrows) = (bids(&[(400, 150)]), bids(&[(500, 100)]));
    assert_eq!(close(&mut lends, &mut borrows).unwrap().rate, 400);
}

#[test]
fn first_come_first_filled_at_the_same_rate() {
    let mut lends = bids(&[(400, 60), (400, 60)]);
    close(&mut lends, &mut bids(&[(500, 90)])).unwrap();
    assert_eq!((lends[0].id, lends[0].filled), (0, 60));
    assert_eq!((lends[1].id, lends[1].filled), (1, 30));
}

#[test]
fn no_match_means_no_rate() {
    assert_eq!(close(&mut bids(&[(500, 100)]), &mut bids(&[(400, 100)])), None);
    assert_eq!(close(&mut [], &mut bids(&[(400, 100)])), None);
}

/// Random rounds, each compared with a brute-force answer.
#[test]
fn random_rounds_are_fair() {
    let mut state = 0x9e37_79b9_7f4a_7c15u64;
    let mut random = |limit: u64| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        state % limit
    };
    let mut matched = 0;
    for _ in 0..20_000 {
        let side = |random: &mut dyn FnMut(u64) -> u64| {
            let list: Vec<_> = (0..random(12))
                .map(|_| (random(40) as u32 * 25, 1 + random(500) as i128))
                .collect();
            bids(&list)
        };
        let (mut lends, mut borrows) = (side(&mut random), side(&mut random));
        let closing = close(&mut lends, &mut borrows);

        // The most that could trade at any single rate.
        let best = (0..=1000u32)
            .map(|r| {
                let supply: i128 = lends.iter().filter(|b| b.rate <= r).map(|b| b.amount).sum();
                let demand: i128 = borrows.iter().filter(|b| b.rate >= r).map(|b| b.amount).sum();
                supply.min(demand)
            })
            .max()
            .unwrap();
        let Some(Closing { rate, volume }) = closing else {
            assert_eq!(best, 0);
            continue;
        };
        matched += 1;
        assert_eq!(volume, best);
        assert_eq!(volume, lends.iter().map(|b| b.filled).sum::<i128>());
        assert_eq!(volume, borrows.iter().map(|b| b.filled).sum::<i128>());
        for bid in &lends {
            assert!((0..=bid.amount).contains(&bid.filled));
            assert!(bid.filled == 0 || bid.rate <= rate, "lender got less than asked");
            assert!(bid.filled == bid.amount || bid.rate >= rate, "willing lender left out");
        }
        for bid in &borrows {
            assert!((0..=bid.amount).contains(&bid.filled));
            assert!(bid.filled == 0 || bid.rate >= rate, "borrower paid more than offered");
            assert!(bid.filled == bid.amount || bid.rate <= rate, "willing borrower left out");
        }
        let owed: i128 = borrows.iter().map(|b| interest_owed(b.filled, rate, 30)).sum();
        let earned: i128 = lends.iter().map(|b| interest_earned(b.filled, rate, 30)).sum();
        assert!(owed >= earned, "round can't pay its lenders");
    }
    assert!(matched > 10_000, "only {matched} rounds had a match");
}

#[test]
fn interest() {
    // 50 USDC for 30 days at 4.62% is just under 19 cents.
    assert_eq!(interest_earned(500_000_000, 462, 30), 1_898_630);
    assert_eq!(interest_owed(500_000_000, 462, 30), 1_898_631);
}
