use std::{collections::HashMap, marker::PhantomData};

use napi::{
    Env, JsValue,
    bindgen_prelude::{JsObjectValue, Object, ToNapiValue, check_status},
};

use crate::utils::js_instance::JsInstance;

/// This macro creates a struct with a defined list of field,
/// that can be used as an return value to JS exposed function.
///
/// This struct implements ToNapiValue,
/// by creating a JS Objects with fields named corresponding to rust struct fields
/// This is done to keep both the Rust and JS conventions for naming variables.
/// Each of the fields is passed by value.
///
/// It can be applied on both a struct and enum with named values at variants.
///
/// # Example
///
/// Calling this macro in a following way:
/// ```rust
/// define_rust_to_js_convertible_object!(
/// pub struct Example {
///     some_field, someField: bool,
///     other_field, otherField: i32,
/// }
/// );
/// ```
///
/// Will create the following struct:
/// ```rust
/// pub struct Example {
///     some_field: bool,
///     other_field: i32,
/// }
/// ```
///
/// Which will create the following JS Object:
/// ```js
/// {someField: false, otherField: 42}
/// ```
///
/// Similarly when creating an enum in a following way:
/// ```rust
/// define_rust_to_js_convertible_object!(
/// pub enum ExampleEnum
/// where VariantName: kind {
///     Case1 = 1,
///     Case2{some_data, someData: bool,} = 2,
/// });
/// ```
/// Will create the following type:
/// ```rust
/// pub enum ExampleEnum {
///     Case1,
///     Case2{some_data: bool}
/// }
/// ```
///
/// Which will create the following JS Object:
///
/// ```js
/// {kind: 1} // Case 1
/// {kind: 2, someData: false} // Case 2
/// ```
/// At the moment there is no use case for this macro, except for the test suite,
/// but it could be useful in the future.
#[cfg(feature = "tests")]
macro_rules! define_rust_to_js_convertible_object {
    (pub struct $struct_name: ident{
        $($field_name:ident, $js_name:ident: $field_type:ty),*,
    }) => {
        pub struct $struct_name {
            $(
                pub $field_name: $field_type,
            )*
        }

        impl ::napi::bindgen_prelude::ToNapiValue for $struct_name {
            /// # Safety
            ///
            /// Valid pointer to napi env must be provided
            unsafe fn to_napi_value(
                env: ::napi::sys::napi_env,
                val: Self,
            ) -> ::napi::Result<napi::sys::napi_value> {
                use ::napi::{JsValue, bindgen_prelude::JsObjectValue};
                let env = ::napi::Env::from_raw(env);
                let mut o = ::napi::bindgen_prelude::Object::new(&env)?;
                $(o.set_named_property(stringify!($js_name), val.$field_name)?;)*
                Ok(o.raw())
            }
        }

    };
    (pub enum $enum_name:ident
        where VariantName: $variant_val_name: ident$(,)?
        {
        $($variant_name:ident
            $( { $(
                $field_name:ident, $js_name:ident: $field_type:ty),*,
            } )?
        = $val: literal),*,}) => {
        pub enum $enum_name {
            $(
                $variant_name $( {
                    $(
                        $field_name: $field_type,
                    )*
                } )?,
            )*
        }

        impl ::napi::bindgen_prelude::ToNapiValue for $enum_name {
            /// # Safety
            ///
            /// Valid pointer to napi env must be provided
            unsafe fn to_napi_value(
                env: ::napi::sys::napi_env,
                val: Self,
            ) -> ::napi::Result<napi::sys::napi_value> {
                use ::napi::{JsValue, bindgen_prelude::JsObjectValue};
                let env = ::napi::Env::from_raw(env);
                let mut o = ::napi::bindgen_prelude::Object::new(&env)?;
                match val{
                    $(
                        $enum_name::$variant_name $( {
                            $( $field_name, )*
                        } )? => {
                            o.set_named_property(stringify!($variant_val_name), $val)?;
                            $(
                                $(o.set_named_property(stringify!($js_name), $field_name)?;)*
                            )?
                        },
                    )*
                }
                Ok(o.raw())
            }
        }
    }
}

/// Structure that converts a Rust Map into a JS object
/// You can provide it with values that already implement ToNapiValue,
/// or values that can be converted to wrappers using Into trait.
///
/// - K is the key type, must be convertible to string
/// - V is the type of value you provided at the construction
/// - W is the wrapper type, that has to implement From<V> trait (and ToNapiValue)
///
/// By default W = V
pub struct NamedMap<K, V, W = V>
where
    // Note, that JS allows objects keyed by something other than strings
    // For now we do not need such functionality
    K: AsRef<str>,
    W: ToNapiValue,
    V: Into<W>,
{
    pub(crate) map: HashMap<K, V>,
    _p: PhantomData<W>,
}

impl<K, V, W> NamedMap<K, V, W>
where
    K: AsRef<str>,
    W: ToNapiValue,
    V: Into<W>,
{
    pub(crate) fn new(v: HashMap<K, V>) -> Self {
        NamedMap {
            map: v,
            _p: PhantomData,
        }
    }

    /// Builds the JS object this map describes, tagged as the record `C`.
    ///
    /// Returning a `NamedMap` from a `#[napi]` function does not need this - napi converts it at
    /// the boundary. It is for the callers that have to keep hold of the object afterwards, such
    /// as the record caches, which cannot pin something they never had as a value.
    pub(crate) fn into_jsinstance<'env, C>(
        self,
        env: &'env Env,
    ) -> napi::Result<JsInstance<'env, C>> {
        let raw = unsafe { ToNapiValue::to_napi_value(env.raw(), self)? };
        let object = Object::from_raw(env.raw(), raw);
        Ok(JsInstance::from_object(object))
    }
}

impl<K, V, W> ToNapiValue for NamedMap<K, V, W>
where
    K: AsRef<str>,
    W: ToNapiValue,
    V: Into<W>,
{
    /// Defines each key as an own data property, as `Object.defineProperty` does.
    ///
    /// `set_named_property` would not do this, because it is an assignment: `obj[key] = value`.
    /// For the key `__proto__`, an assignment calls the setter `Object.prototype.__proto__`. If
    /// the value is an object or `null`, the value would become the prototype of the object. If
    /// not, the setter would ignore the value. In both cases, the object would get no own key
    /// `__proto__`. In JS, with an object as the value:
    ///
    /// ```js
    /// const table = { name: "__proto__" };
    /// const tables = {};
    /// tables["__proto__"] = table;
    /// Object.hasOwn(tables, "__proto__"); // false
    /// Object.getPrototypeOf(tables) === table; // true
    /// ```
    ///
    /// This function makes one `napi_define_properties` call for all keys. For each key, the
    /// result is the same as the result of this JS code:
    ///
    /// ```js
    /// const table = { name: "__proto__" };
    /// const tables = {};
    /// Object.defineProperty(tables, "__proto__", {
    ///     value: table,
    ///     writable: true,
    ///     enumerable: true,
    ///     configurable: true,
    /// });
    /// Object.hasOwn(tables, "__proto__"); // true
    /// Object.getPrototypeOf(tables) === Object.prototype; // true
    /// ```
    ///
    /// By default, `__proto__` is the only setter of `Object.prototype`, and all other properties
    /// of `Object.prototype` are writable. So for each other key, the 2 forms give the same
    /// property: an own data property that is writable, enumerable and configurable. A property
    /// from `napi_define_properties` has none of these 3 attributes by default, so this function
    /// sets all 3.
    ///
    /// # Safety
    ///
    /// Valid pointer to napi env must be provided
    unsafe fn to_napi_value(
        env: napi::sys::napi_env,
        val: Self,
    ) -> napi::Result<napi::sys::napi_value> {
        let env = Env::from_raw(env);
        let mut obj = Object::new(&env)?;
        // The attributes of a property that an assignment creates. The default of N-API is none
        // of them. The names stay UTF-8 names, as with `set_named_property`: in a release bench,
        // names made with `napi_create_string_utf8` made the first metadata calls slower.
        let attributes = napi::PropertyAttributes::Writable
            | napi::PropertyAttributes::Enumerable
            | napi::PropertyAttributes::Configurable;
        let properties = val
            .map
            .into_iter()
            .map(|(key, val)| {
                Ok(napi::Property::new()
                    .with_utf8_name(key.as_ref())?
                    .with_napi_value(&env, val.into())?
                    .with_property_attributes(attributes))
            })
            .collect::<napi::Result<Vec<_>>>()?;
        obj.define_properties(&properties)?;

        Ok(obj.raw())
    }
}

// At the moment there is no use case for this macro, except for the test suite,
// but it could be useful in the future.
#[cfg(feature = "tests")]
pub(crate) use define_rust_to_js_convertible_object;

/// A borrowed byte slice that, when converted to a napi value, is always copied
/// into a fresh, JS-owned `Buffer` via `napi_create_buffer_copy`. This helps avoid
/// overhead from `napi_create_external_buffer` used by napi-rs.
pub struct CopyableBuffer<'a> {
    data: &'a [u8],
}

impl<'a> CopyableBuffer<'a> {
    pub fn new(data: &'a [u8]) -> Self {
        CopyableBuffer { data }
    }
}

impl<'a> ToNapiValue for CopyableBuffer<'a> {
    /// # Safety
    ///
    /// Valid pointer to napi env must be provided.
    unsafe fn to_napi_value(
        env: napi::sys::napi_env,
        val: Self,
    ) -> napi::Result<napi::sys::napi_value> {
        let mut result = std::ptr::null_mut();
        check_status!(
            unsafe {
                napi::sys::napi_create_buffer_copy(
                    env,
                    val.data.len(),
                    val.data.as_ptr().cast(),
                    std::ptr::null_mut(),
                    &mut result,
                )
            },
            "Failed to create napi buffer via copy",
        )?;
        Ok(result)
    }
}
