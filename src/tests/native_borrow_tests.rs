//! Test-only functions that take native borrows (`&External`).
//!
//! They show how the same `External` behaves when it arrives twice in one call, and when JS
//! re-enters while Rust holds a borrow. They need no cluster.
use napi::bindgen_prelude::{External, Function};

/// The payload of the test `External`.
pub struct BorrowProbe(u32);

/// Makes a fresh `External` with the given value.
#[napi(ts_return_type = "ExternalObject<BorrowProbe>")]
pub fn tests_make_borrow_probe(value: u32) -> External<BorrowProbe> {
    External::new(BorrowProbe(value))
}

/// Takes the same kind of `External` as two shared borrows. JS can pass one object twice.
/// Returns the sum of both values.
#[napi]
pub fn tests_borrow_probe_shared_twice(
    first: &External<BorrowProbe>,
    second: &External<BorrowProbe>,
) -> u32 {
    first.0 + second.0
}

/// Holds a shared borrow of `probe` and calls the JS callback. The callback gets no argument.
/// It can reach `probe` through its closure, and call a native function that borrows `probe`
/// again.
/// Returns the sum of the value of `probe` and the value that the callback returns.
#[napi]
pub fn tests_borrow_probe_reenter(
    probe: &External<BorrowProbe>,
    callback: Function<'_, (), u32>,
) -> napi::Result<u32> {
    let from_callback = callback.call(())?;
    Ok(probe.0 + from_callback)
}
