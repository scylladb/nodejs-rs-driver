//! Types that both the JavaScript thread and the Tokio workers use.
//!
//! Each method says which thread calls it.

use std::cell::RefCell;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use napi::bindgen_prelude::check_status;
use napi::{Env, Result, Status, sys};

/// Wrapper over a `napi_deferred`: the handle that settles one Promise.
///
/// The JavaScript thread creates it. It then travels through a Tokio task
/// and comes back to the JavaScript thread, which settles it.
/// Only `resolve` and `reject` use the pointer. Both consume the wrapper,
/// so the deferred is settled at most once. Dropping it without settling
/// leaks the deferred: Node-API frees a deferred only when it is settled.
pub(super) struct DeferredPtr(sys::napi_deferred);

// SAFETY: The pointer is used only by `resolve` and `reject`. They are unsafe,
// and their callers must run them on the JavaScript thread that owns the deferred.
unsafe impl Send for DeferredPtr {}

impl DeferredPtr {
    // We can use the napi_deferred only once. As per the napi documentation,
    // the call that settles it also frees it: https://nodejs.org/api/n-api.html#promises
    // There is no specification of what happens if the call fails. It is safer to assume
    // that the pointer is no longer valid, and that we are in a non-recoverable state.

    /// Runs on: the JavaScript thread.
    ///
    /// # Safety
    /// `ptr` must come from a successful `napi_create_promise` and must not be settled yet.
    pub(super) unsafe fn new(ptr: sys::napi_deferred) -> Self {
        Self(ptr)
    }

    /// Runs on: the JavaScript thread.
    ///
    /// # Safety
    /// Call this only on the JavaScript thread of the environment that created
    /// the deferred. `value` must be a valid value of that environment.
    pub(super) unsafe fn resolve(self, env: Env, value: sys::napi_value) -> Result<()> {
        // SAFETY: The caller guarantees the thread and the value. The deferred
        // was not settled yet, because settling consumes the wrapper.
        unsafe { check_status!(sys::napi_resolve_deferred(env.raw(), self.0, value)) }
    }

    /// Runs on: the JavaScript thread.
    ///
    /// # Safety
    /// Call this only on the JavaScript thread of the environment that created
    /// the deferred. `value` must be a valid value of that environment.
    pub(super) unsafe fn reject(self, env: Env, value: sys::napi_value) -> Result<()> {
        // SAFETY: The same as in `resolve`.
        unsafe { check_status!(sys::napi_reject_deferred(env.raw(), self.0, value)) }
    }
}

/// Settles one Promise. It holds the result of the future and the deferred.
///
/// A Tokio worker creates it when a future completes. The JavaScript thread
/// calls it (and frees it) in the drain. It is boxed because one queue holds
/// the results of futures with different output types.
pub(super) type SettleCallback = Box<dyn FnOnce(Env) + Send>;

/// One entry of the completion queue. The drain handles the entries in
/// the order of the pushes.
pub(super) enum QueueEntry {
    /// A future completed. Settles its Promise.
    Settle(SettleCallback),
    /// A `tracing` event. `crate::logging::deliver_log` handles it.
    Log(crate::logging::LogEvent),
}

thread_local! {
    /// The completion queue of the environment that this thread belongs to.
    ///
    /// It is set on the JavaScript thread of an environment and on each
    /// thread of its Tokio runtime. On other threads it is `None`.
    pub(super) static CURRENT_QUEUE: RefCell<Option<Arc<CompletionQueue>>> = const { RefCell::new(None) };
}

/// No argument no return value, weak ThreadSafeFunction type.
#[expect(
    clippy::disallowed_types,
    reason = "the TSFN wraps a no-op function that no JS code gets"
)]
pub(super) type Tsfn =
    napi::threadsafe_function::ThreadsafeFunction<(), (), (), Status, false, true>;

/// Completion queue of one environment.
///
/// Tokio workers push completed futures here (`push`, in the `worker` module).
/// A single TSFN call drains the whole batch on the JavaScript thread
/// (`FutureRegistry::drain`, in the `js_thread` module).
pub(super) struct CompletionQueue {
    pub(super) completed: Mutex<Vec<QueueEntry>>,
    /// Set by the first push after a drain. Cleared by the drain.
    pub(super) signaled: AtomicBool,
    /// The TSFN lives here (behind a Mutex) so it's reachable from any
    /// thread — including the Tokio worker threads that complete futures.
    pub(super) tsfn: Mutex<Option<Tsfn>>,
}

impl CompletionQueue {
    /// Runs on: the JavaScript thread.
    pub(super) fn new() -> Self {
        Self {
            completed: Mutex::new(Vec::new()),
            signaled: AtomicBool::new(false),
            tsfn: Mutex::new(None),
        }
    }

    /// Runs on: the JavaScript thread, once, from `init_async_bridge`.
    pub(super) fn set_tsfn(&self, tsfn: Tsfn) {
        *self.tsfn.lock().unwrap() = Some(tsfn);
    }
}
