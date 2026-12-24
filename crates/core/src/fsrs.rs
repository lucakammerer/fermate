//! FSRS-6 with its default weights, to the last digit as in `ts-fsrs`. The digits matter: the
//! seed that spreads the intervals contains the stability, so another last digit moves a card by
//! days. `powf` is the `pow` of the system, as in Node, and `libm::exp` is the one in V8.

pub const DAY: i64 = 86_400_000;
const MINUTE: i64 = 60_000;

const W: [f64; 21] = [
    0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835,
    0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
];
const DECAY: f64 = -W[20];
/// `0.9^(1 / DECAY) - 1`
const FACTOR: f64 = 0.98034649;
const MIN_STABILITY: f64 = 0.001;
const MAX_STABILITY: f64 = 36500.0;
const MAX_INTERVAL: f64 = 36500.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd)]
pub enum Rating {
    Again = 1,
    Hard,
    Good,
    Easy,
}

impl Rating {
    pub const ALL: [Self; 4] = [Self::Again, Self::Hard, Self::Good, Self::Easy];
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    New,
    Learning,
    Review,
    Relearning,
}

/// A card after its last review. Times are milliseconds since 1970.
#[derive(Clone, Debug)]
pub struct FsrsCard {
    pub due: i64,
    pub stability: f64,
    pub difficulty: f64,
    pub scheduled_days: i64,
    pub learning_steps: u8,
    pub reps: u32,
    pub lapses: u32,
    pub state: State,
    pub last_review: i64,
}

impl FsrsCard {
    /// `previous` is none for a new card and must not be reviewed after `at`.
    pub fn next(previous: Option<&Self>, rating: Rating, at: i64, retention: f64) -> Self {
        use Rating::{Again, Easy, Good, Hard};
        let state = previous.map_or(State::New, |card| card.state);
        let reps = previous.map_or(0, |card| card.reps) + 1;
        let elapsed = previous.map_or(0, |card| {
            at.div_euclid(DAY) - card.last_review.div_euclid(DAY)
        }) as f64;
        let memory = previous.map_or(0.0, |card| card.difficulty * card.stability);
        let fuzz = fuzz(&format!("{at}_{reps}_{memory}"));
        let stability_after = |rating| match previous {
            Some(card) => next_stability(card, rating, elapsed),
            None => W[rating as usize - 1],
        };
        let interval_after = |rating| {
            let interval = round(stability_after(rating) * interval_modifier(retention));
            spread(interval.clamp(1.0, MAX_INTERVAL), elapsed, fuzz)
        };

        let step = previous.map_or(0, |card| card.learning_steps);
        // The state, the learning step and the minutes until the next review.
        let learning = match (state, rating) {
            (State::New | State::Learning, Again) => Some((State::Learning, 0, 1)),
            (State::New | State::Learning, Hard) => Some((State::Learning, step, 6)),
            (State::New, Good) => Some((State::Learning, 1, 10)),
            (State::Learning, Good) if step == 0 => Some((State::Learning, 1, 10)),
            (State::Review | State::Relearning, Again) => Some((State::Relearning, 0, 10)),
            (State::Relearning, Hard) => Some((State::Relearning, step, 15)),
            _ => None,
        };
        let (state, learning_steps, scheduled_days, due) = match learning {
            Some((state, step, minutes)) => (state, step, 0, at + minutes * MINUTE),
            None => {
                let days = if state == State::Review {
                    let hard = interval_after(Hard);
                    let good = interval_after(Good).max(hard + 1);
                    match rating {
                        Easy => interval_after(Easy).max(good + 1),
                        Good => good,
                        _ => hard,
                    }
                } else {
                    interval_after(rating)
                };
                (State::Review, 0, days, at + days * DAY)
            }
        };
        let forgotten = previous.is_some_and(|card| card.state == State::Review) && rating == Again;
        Self {
            due,
            stability: stability_after(rating),
            difficulty: next_difficulty(previous, rating),
            scheduled_days,
            learning_steps,
            reps,
            lapses: previous.map_or(0, |card| card.lapses) + u32::from(forgotten),
            state,
            last_review: at,
        }
    }

    /// How likely the card is remembered at a time, from 0 to 1.
    pub fn retrievability(&self, at: i64) -> f64 {
        let days = (at - self.last_review).div_euclid(DAY).max(0);
        recall(self.stability, days as f64)
    }
}

fn recall(stability: f64, elapsed: f64) -> f64 {
    round8((1.0 + FACTOR * elapsed / stability).powf(DECAY))
}

fn next_stability(card: &FsrsCard, rating: Rating, elapsed: f64) -> f64 {
    let (s, d) = (card.stability, card.difficulty);
    if elapsed == 0.0 {
        let change = s.powf(-W[19]) * libm::exp(W[17] * (rating as u8 as f64 - 3.0 + W[18]));
        let change = match rating {
            Rating::Again => change,
            _ => change.max(1.0),
        };
        return round8((s * change).clamp(MIN_STABILITY, MAX_STABILITY));
    }
    let recall = recall(s, elapsed);
    if rating == Rating::Again {
        let forgotten = W[11]
            * d.powf(-W[12])
            * ((s + 1.0).powf(W[13]) - 1.0)
            * libm::exp((1.0 - recall) * W[14]);
        let forgotten = round8(forgotten.clamp(MIN_STABILITY, MAX_STABILITY));
        let most = round8(s / libm::exp(W[17] * W[18]));
        return most.max(MIN_STABILITY).min(forgotten);
    }
    let hard_penalty = if rating == Rating::Hard { W[15] } else { 1.0 };
    let easy_bonus = if rating == Rating::Easy { W[16] } else { 1.0 };
    let growth = libm::exp(W[8])
        * (11.0 - d)
        * s.powf(-W[9])
        * (libm::exp((1.0 - recall) * W[10]) - 1.0)
        * hard_penalty
        * easy_bonus;
    round8((s * (1.0 + growth)).clamp(MIN_STABILITY, MAX_STABILITY))
}

fn next_difficulty(previous: Option<&FsrsCard>, rating: Rating) -> f64 {
    let first = |rating| round8(W[4] - libm::exp((rating as u8 as f64 - 1.0) * W[5]) + 1.0);
    let Some(FsrsCard { difficulty: d, .. }) = previous else {
        return first(rating).clamp(1.0, 10.0);
    };
    let change = -W[6] * (rating as u8 as f64 - 3.0);
    let next = d + round8(change * (10.0 - d) / 9.0);
    round8(W[7] * first(Rating::Easy) + (1.0 - W[7]) * next).clamp(1.0, 10.0)
}

fn interval_modifier(retention: f64) -> f64 {
    round8((retention.powf(1.0 / DECAY) - 1.0) / FACTOR)
}

/// Moves the interval by a few days, so that cards learned together do not stay together.
fn spread(interval: f64, elapsed: f64, fuzz: f64) -> i64 {
    if interval < 2.5 {
        return interval as i64;
    }
    let mut delta = 1.0;
    for (start, end, factor) in [(2.5, 7.0, 0.15), (7.0, 20.0, 0.1), (20.0, f64::MAX, 0.05)] {
        delta += factor * (interval.min(end) - start).max(0.0);
    }
    let longest = round(interval + delta).min(MAX_INTERVAL);
    let mut shortest = round(interval - delta);
    if interval > elapsed {
        shortest = shortest.max(elapsed + 1.0);
    }
    (fuzz * (longest - shortest + 1.0) + shortest).floor() as i64
}

/// The first number of the Alea generator, between 0 and 1.
fn fuzz(seed: &str) -> f64 {
    const TWO_POW_32: f64 = 4_294_967_296.0;
    const TWO_POW_MINUS_32: f64 = 1.0 / TWO_POW_32;
    let mut n = 4_022_871_197.0;
    let mut mash = |text: &str| {
        for byte in text.bytes() {
            n += f64::from(byte);
            let mut h = 0.025_196_032_824_169_38 * n;
            n = h.trunc();
            h = (h - n) * n;
            n = h.trunc();
            n += (h - n) * TWO_POW_32;
        }
        n.trunc() % TWO_POW_32 * TWO_POW_MINUS_32
    };
    let mut state = mash(" ");
    mash("  ");
    state -= mash(seed);
    if state < 0.0 {
        state += 1.0;
    }
    (2_091_639.0 * state + TWO_POW_MINUS_32).fract()
}

/// `Math.round`, which rounds halves up.
fn round(x: f64) -> f64 {
    let floor = x.floor();
    if x - floor >= 0.5 { floor + 1.0 } else { floor }
}

fn round8(x: f64) -> f64 {
    round(x * 1e8) / 1e8
}
