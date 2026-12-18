//! One canary for each ban path of `clippy.toml`.
//!
//! Clippy gives only a warning when a ban path does not resolve, for example after a napi-rs
//! upgrade that moves a type. So each item here uses one path under its own `#[expect]`. When the
//! path stops resolving, the expectation is unfulfilled, and `-D warnings` makes that an error.
//! One `#[expect]` covers one path only: over 2 paths, it stays fulfilled when 1 of them breaks.
//!
//! Only clippy compiles this module (`cfg(clippy)` in `lib.rs`).

use napi::bindgen_prelude as bp;

/// The resolver of a deferred in the canaries.
type _Resolve = fn(napi::Env) -> napi::Result<()>;

#[expect(clippy::disallowed_types, reason = "canary of a ban path")]
type _Reference = bp::Reference<()>;

#[expect(clippy::disallowed_types, reason = "canary of a ban path")]
type _WeakReference = bp::WeakReference<()>;

#[expect(clippy::disallowed_types, reason = "canary of a ban path")]
type _SharedReference = bp::SharedReference<(), ()>;

#[expect(clippy::disallowed_types, reason = "canary of a ban path")]
type _ObjectRef = bp::ObjectRef;

#[expect(clippy::disallowed_types, reason = "canary of a ban path")]
type _FunctionRef = bp::FunctionRef<(), ()>;

#[expect(clippy::disallowed_types, reason = "canary of a ban path")]
type _UnknownRef = napi::UnknownRef;

#[expect(clippy::disallowed_types, reason = "canary of a ban path")]
type _SymbolRef = napi::SymbolRef;

#[expect(clippy::disallowed_types, reason = "canary of a ban path")]
type _JsDeferred = napi::JsDeferred<(), _Resolve>;

#[expect(clippy::disallowed_types, reason = "canary of a ban path")]
type _ThreadsafeFunction = napi::threadsafe_function::ThreadsafeFunction<()>;

#[expect(clippy::disallowed_types, reason = "canary of a ban path")]
type _NapiRef = napi::sys::napi_ref;

#[expect(clippy::disallowed_types, reason = "canary of a ban path")]
type _NapiRefTarget = *mut napi::sys::napi_ref__;

#[expect(clippy::disallowed_methods, reason = "canary of a ban path")]
fn _napi_create_reference() {
    let _ = napi::sys::napi_create_reference;
}

#[expect(clippy::disallowed_methods, reason = "canary of a ban path")]
fn _object_create_ref() {
    let _ = bp::Object::create_ref::<true>;
}

#[expect(clippy::disallowed_methods, reason = "canary of a ban path")]
fn _function_create_ref() {
    let _ = bp::Function::<(), ()>::create_ref;
}

#[expect(clippy::disallowed_methods, reason = "canary of a ban path")]
fn _build_threadsafe_function() {
    let _ = bp::Function::<(), ()>::build_threadsafe_function::<()>;
}

#[expect(clippy::disallowed_methods, reason = "canary of a ban path")]
fn _unknown_create_ref() {
    let _ = napi::Unknown::create_ref;
}

#[expect(clippy::disallowed_methods, reason = "canary of a ban path")]
fn _symbol_create_ref() {
    let _ = napi::JsSymbol::create_ref::<true>;
}

#[expect(clippy::disallowed_methods, reason = "canary of a ban path")]
fn _external_create_ref() {
    let _ = napi::JsExternal::create_ref::<()>;
}

#[expect(clippy::disallowed_methods, reason = "canary of a ban path")]
fn _into_reference<T: bp::JavaScriptClassExt>() {
    let _ = T::into_reference;
}

#[expect(clippy::disallowed_methods, reason = "canary of a ban path")]
fn _create_deferred() {
    let _ = napi::Env::create_deferred::<(), _Resolve>;
}
