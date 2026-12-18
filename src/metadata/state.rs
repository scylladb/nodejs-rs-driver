use crate::errors::{ConvertedError, ConvertedResult, JsResult, make_js_error, with_custom_error};
use crate::session::SessionWrapper;
use crate::types::type_wrappers::ComplexType;
use crate::utils::js_ctor::{
    build_column_metadata, build_local_strategy, build_materialized_view,
    build_network_topology_strategy, build_other_strategy, build_simple_strategy,
    build_table_metadata, build_udt, build_udt_field, js_constructible_class,
};
use crate::utils::js_instance::JsInstance;
use crate::utils::to_napi_obj::NamedMap;
use napi::Env;
use napi::bindgen_prelude::External;
use napi::bindgen_prelude::{FnArgs, ToNapiValue};
use napi::sys;
use scylla::cluster::ClusterState;
use scylla::cluster::metadata::{
    Column, ColumnKind, Keyspace, MaterializedView, Strategy, Table, UserDefinedType,
};
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};
use uuid::Uuid;

/// Tags the object handed to JS by `clusterStateStrategy`.
pub enum StrategyValue {}

/// One cluster state of the Rust driver, given to JS as an `External`.
///
/// JS builds the JS objects of one cluster state (the hosts, the keyspaces and their schema
/// objects) and caches them next to this handle, in `lib/metadata/cluster-snapshot.ts`. Native
/// code keeps no JS object. A native reference to a JS object is a GC root, so a user object that
/// hangs on a cached object would keep a dropped `Client` alive.
///
/// The Rust driver never changes a `ClusterState` in place. Each time the cluster state changes,
/// it publishes a new `Arc`. So JS asks [`session_cluster_state`] if the state changed, and native
/// code compares the `Arc` of this handle with the current one. The handle keeps its `Arc` alive,
/// so a newer state cannot get the same address (no ABA problem).
///
/// When JS replaces the snapshot of a handle, it releases the handle with
/// [`cluster_state_release`]. So the state is freed at once, and not when V8 collects the handle.
pub struct ClusterStateHandle {
    /// The cluster state, or `None` after [`cluster_state_release`]. Only the JS thread uses a
    /// handle, so a `RefCell` is enough.
    ///
    /// Rule: no borrow of this field is alive while JS can run. JS can release the handle while a
    /// native call reads it (see [`ClusterStateHandle::state`]), and the `borrow_mut` of the
    /// release panics if a borrow is alive. So each borrow ends inside a method that runs no JS:
    /// [`ClusterStateHandle::state`] and [`ClusterStateHandle::holds`]. The field is private, so
    /// no other module can borrow it.
    state: std::cell::RefCell<Option<Arc<ClusterState>>>,
    /// The position of each node in `state.get_nodes_info()`, by host id. `getReplicas` names a
    /// node by this position, and JS maps the position to its cached `Host`. Built on first use.
    node_positions: OnceLock<HashMap<Uuid, u32>>,
}

/// The number of handles that hold a cluster state: made, and not yet released or dropped.
/// The tests read it with `tests_live_cluster_states`.
#[cfg(feature = "tests")]
pub(crate) static LIVE_STATES: std::sync::atomic::AtomicUsize =
    std::sync::atomic::AtomicUsize::new(0);

/// Counts a handle that starts or stops holding a state, for the tests.
fn count_live_state(started: bool) {
    #[cfg(feature = "tests")]
    {
        use std::sync::atomic::Ordering;
        if started {
            LIVE_STATES.fetch_add(1, Ordering::Relaxed);
        } else {
            LIVE_STATES.fetch_sub(1, Ordering::Relaxed);
        }
    }
    #[cfg(not(feature = "tests"))]
    let _ = started;
}

impl Drop for ClusterStateHandle {
    fn drop(&mut self) {
        if self.state.get_mut().is_some() {
            count_live_state(false);
        }
    }
}

impl ClusterStateHandle {
    fn new(state: Arc<ClusterState>) -> Self {
        count_live_state(true);
        ClusterStateHandle {
            state: std::cell::RefCell::new(Some(state)),
            node_positions: OnceLock::new(),
        }
    }

    /// A clone of the cluster state of this handle.
    ///
    /// This returns a clone of the `Arc`, not a borrow, because native code runs JS while it reads
    /// the state:
    /// - For example, `cluster_state_hosts` calls the JS constructor of `Host` for each node. That
    ///   constructor calls `super()`, and the `EventEmitter` constructor calls the hook
    ///   `EventEmitter.init`, which user code can replace.
    /// - That JS can read `client.hosts` again. If the Rust driver published a new cluster state
    ///   in the meantime, `RustSession` then releases the old handle with
    ///   [`cluster_state_release`].
    /// - If a borrow of this handle were alive at that moment, `borrow_mut` would panic. A panic
    ///   cannot unwind out of an N-API call, so the process would abort.
    ///
    /// With the clone, no borrow outlives this method. The cost is one atomic increment and one
    /// decrement of the reference count for each native call that reads the state.
    ///
    /// JS reads no handle after it releases it, so the error is for a misuse of the binding only.
    pub(crate) fn state(&self) -> ConvertedResult<Arc<ClusterState>> {
        self.state.borrow().clone().ok_or_else(|| {
            ConvertedError::from(make_js_error(
                "The cluster state of this handle was released",
            ))
        })
    }

    /// Whether this handle holds this cluster state.
    fn holds(&self, state: &Arc<ClusterState>) -> bool {
        self.state
            .borrow()
            .as_ref()
            .is_some_and(|held| Arc::ptr_eq(held, state))
    }

    /// The position of the node with this host id in `get_nodes_info()` of `state`, the state of
    /// this handle, if the node is there.
    pub(crate) fn node_position(&self, state: &ClusterState, host_id: &Uuid) -> Option<u32> {
        self.node_positions
            .get_or_init(|| {
                state
                    .get_nodes_info()
                    .iter()
                    .zip(0u32..)
                    .map(|(node, position)| (node.host_id, position))
                    .collect()
            })
            .get(host_id)
            .copied()
    }
}

impl ToNapiValue for ClusterStateHandle {
    unsafe fn to_napi_value(env: sys::napi_env, val: Self) -> napi::Result<sys::napi_value> {
        unsafe { External::to_napi_value(env, External::new(val)) }
    }
}

/// Returns a handle of the current cluster state, or `null` if it is the state of `current`.
///
/// JS calls this before each metadata lookup, to know if its cached objects are still valid.
/// When nothing changed, this costs one atomic load of the driver's state and one comparison of
/// pointers, and it creates no JS object.
#[napi(ts_return_type = "ExternalObject<ClusterStateHandle> | null")]
pub fn session_cluster_state(
    session: &External<SessionWrapper>,
    current: Option<&External<ClusterStateHandle>>,
) -> Option<ClusterStateHandle> {
    let state = session.inner.get_cluster_state();
    match current {
        Some(current) if current.holds(&state) => None,
        _ => Some(ClusterStateHandle::new(state)),
    }
}

/// Frees the cluster state of the handle. A later read of the handle throws.
///
/// JS calls this when it replaces the snapshot of the handle. Only `RustSession` holds a snapshot,
/// so nothing reads the handle after that. The keyspace objects of the snapshot hold a handle of
/// their own (see [`cluster_state_for_keyspaces`]). A `Host` holds its node, and a replica holds
/// no state.
///
/// The `borrow_mut` below cannot panic. Each other borrow of the handle ends inside a method that
/// runs no JS (see the `state` field), and only JS calls this function. So no borrow is alive
/// when this runs.
///
/// This call can come from JS that a native call runs while it reads the same handle (see
/// [`ClusterStateHandle::state`]). That native call holds its own clone of the `Arc`, so the state
/// stays alive until that call ends.
#[napi]
pub fn cluster_state_release(state: &External<ClusterStateHandle>) {
    if state.state.borrow_mut().take().is_some() {
        count_live_state(false);
    }
}

/// The size that V8 counts for each handle of [`cluster_state_for_keyspaces`], in bytes.
///
/// `ClusterState` has no size API, and consecutive states share data. So this is a moderate
/// guess. In a measurement with tablets, at most about 17 old states waited for a GC with this
/// value (64 with 1 MiB), and the extra GCs took about 1% of the time of the inserts.
const KEYSPACE_HANDLE_SIZE_HINT: usize = 4 << 20;

/// Returns a new handle of the same cluster state, for the keyspace objects of one snapshot.
///
/// A keyspace object can keep its cluster state alive after the snapshot is replaced, until V8
/// collects the keyspace object. V8 does not see the size of a cluster state, so it could keep
/// many old states. This handle tells V8 that it holds [`KEYSPACE_HANDLE_SIZE_HINT`] bytes, so
/// that V8 collects such handles sooner. napi-rs removes the hint from the count when V8 collects
/// the handle.
#[napi(ts_return_type = "ExternalObject<ClusterStateHandle>")]
pub fn cluster_state_for_keyspaces(
    state: &External<ClusterStateHandle>,
) -> JsResult<External<ClusterStateHandle>> {
    with_custom_error(|| {
        ConvertedResult::Ok(External::new_with_size_hint(
            ClusterStateHandle::new(state.state()?),
            KEYSPACE_HANDLE_SIZE_HINT,
        ))
    })
}

/// The keyspace `name` of the cluster state.
///
/// JS calls the keyspace functions below only for a keyspace that [`cluster_state_has_keyspace`]
/// or [`cluster_state_keyspace_names`] found in the same state, and a state never changes. So the
/// error is for a misuse of the binding only.
fn keyspace<'a>(state: &'a ClusterState, name: &str) -> ConvertedResult<&'a Keyspace> {
    state.get_keyspace(name).ok_or_else(|| {
        ConvertedError::from(make_js_error(format!(
            "Keyspace {name} is not part of this cluster state"
        )))
    })
}

/// Whether the cluster state has a keyspace of this name.
#[napi(ts_return_type = "boolean")]
pub fn cluster_state_has_keyspace(
    state: &External<ClusterStateHandle>,
    name: String,
) -> JsResult<bool> {
    with_custom_error(|| ConvertedResult::Ok(state.state()?.get_keyspace(&name).is_some()))
}

/// The names of every keyspace of the cluster state.
#[napi(ts_return_type = "string[]")]
pub fn cluster_state_keyspace_names(state: &External<ClusterStateHandle>) -> JsResult<Vec<String>> {
    with_custom_error(|| {
        ConvertedResult::Ok(
            state
                .state()?
                .keyspaces_iter()
                .map(|(name, _keyspace)| name.to_owned())
                .collect(),
        )
    })
}

/// Whether the keyspace has durable writes enabled.
#[napi(ts_return_type = "boolean")]
pub fn cluster_state_durable_writes(
    state: &External<ClusterStateHandle>,
    keyspace_name: String,
) -> JsResult<bool> {
    with_custom_error(|| {
        let cluster_state = state.state()?;
        ConvertedResult::Ok(keyspace(&cluster_state, &keyspace_name)?.durable_writes)
    })
}

/// Builds the replication strategy of the keyspace.
///
/// One of the four classes declared in `lib/metadata/strategy.ts`, constructed through that
/// class's registered constructor; the union they form is declared there rather than derived
/// from Rust, so it is named here explicitly.
#[napi(ts_return_type = "import('./lib/metadata/strategy').Strategy")]
pub fn cluster_state_strategy<'env>(
    state: &External<ClusterStateHandle>,
    env: &'env Env,
    keyspace_name: String,
) -> JsResult<JsInstance<'env, StrategyValue>> {
    with_custom_error(|| {
        let cluster_state = state.state()?;
        convert_rust_strategy(env, &keyspace(&cluster_state, &keyspace_name)?.strategy)
            .map_err(ConvertedError::from)
    })
}

/// Builds one table of the keyspace, or returns `null` if the keyspace has no such table.
#[napi(ts_return_type = "import('./lib/metadata/table-metadata').TableMetadata | null")]
pub fn cluster_state_table<'env>(
    state: &External<ClusterStateHandle>,
    env: &'env Env,
    keyspace_name: String,
    name: String,
) -> JsResult<Option<JsInstance<'env, js_constructible_class::TableMetadata>>> {
    with_custom_error(|| {
        let cluster_state = state.state()?;
        keyspace(&cluster_state, &keyspace_name)?
            .tables
            .get(&name)
            .map(|table| convert_rust_table(env, table).map_err(ConvertedError::from))
            .transpose()
    })
}

/// Builds every table of the keyspace, keyed by table name.
#[napi(ts_return_type = "Record<string, import('./lib/metadata/table-metadata').TableMetadata>")]
pub fn cluster_state_tables<'env>(
    state: &External<ClusterStateHandle>,
    env: &'env Env,
    keyspace_name: String,
) -> JsResult<NamedMap<String, JsInstance<'env, js_constructible_class::TableMetadata>>> {
    with_custom_error(|| {
        let cluster_state = state.state()?;
        let tables = keyspace(&cluster_state, &keyspace_name)?
            .tables
            .iter()
            .map(|(name, table)| Ok((name.clone(), convert_rust_table(env, table)?)))
            .collect::<ConvertedResult<HashMap<_, _>>>()?;
        ConvertedResult::Ok(NamedMap::new(tables))
    })
}

/// Builds one materialized view of the keyspace, or returns `null` if there is no such view.
#[napi(ts_return_type = "import('./lib/metadata/materialized-view').MaterializedView | null")]
pub fn cluster_state_view<'env>(
    state: &External<ClusterStateHandle>,
    env: &'env Env,
    keyspace_name: String,
    name: String,
) -> JsResult<Option<JsInstance<'env, js_constructible_class::MaterializedView>>> {
    with_custom_error(|| {
        let cluster_state = state.state()?;
        keyspace(&cluster_state, &keyspace_name)?
            .views
            .get(&name)
            .map(|view| convert_rust_materialized_view(env, view).map_err(ConvertedError::from))
            .transpose()
    })
}

/// Builds every materialized view of the keyspace, keyed by view name.
#[napi(
    ts_return_type = "Record<string, import('./lib/metadata/materialized-view').MaterializedView>"
)]
pub fn cluster_state_views<'env>(
    state: &External<ClusterStateHandle>,
    env: &'env Env,
    keyspace_name: String,
) -> JsResult<NamedMap<String, JsInstance<'env, js_constructible_class::MaterializedView>>> {
    with_custom_error(|| {
        let cluster_state = state.state()?;
        let views = keyspace(&cluster_state, &keyspace_name)?
            .views
            .iter()
            .map(|(name, view)| Ok((name.clone(), convert_rust_materialized_view(env, view)?)))
            .collect::<ConvertedResult<HashMap<_, _>>>()?;
        ConvertedResult::Ok(NamedMap::new(views))
    })
}

/// Builds one user-defined type of the keyspace, or returns `null` if there is no such type.
#[napi(ts_return_type = "import('./lib/metadata/user-defined-type').Udt | null")]
pub fn cluster_state_udt<'env>(
    state: &External<ClusterStateHandle>,
    env: &'env Env,
    keyspace_name: String,
    name: String,
) -> JsResult<Option<JsInstance<'env, js_constructible_class::Udt>>> {
    with_custom_error(|| {
        let cluster_state = state.state()?;
        keyspace(&cluster_state, &keyspace_name)?
            .user_defined_types
            .get(&name)
            .map(|udt| convert_rust_udt(env, udt).map_err(ConvertedError::from))
            .transpose()
    })
}

/// Builds every user-defined type of the keyspace, keyed by type name.
#[napi(ts_return_type = "Record<string, import('./lib/metadata/user-defined-type').Udt>")]
pub fn cluster_state_udts<'env>(
    state: &External<ClusterStateHandle>,
    env: &'env Env,
    keyspace_name: String,
) -> JsResult<NamedMap<String, JsInstance<'env, js_constructible_class::Udt>>> {
    with_custom_error(|| {
        let cluster_state = state.state()?;
        let udts = keyspace(&cluster_state, &keyspace_name)?
            .user_defined_types
            .iter()
            .map(|(name, udt)| Ok((name.clone(), convert_rust_udt(env, udt)?)))
            .collect::<ConvertedResult<HashMap<_, _>>>()?;
        ConvertedResult::Ok(NamedMap::new(udts))
    })
}

/// Maps a `ColumnKind` to the numeric discriminant expected by the JS-side enum:
/// `Regular = 0`, `Static = 1`, `ClusteringKey = 2`, `PartitionKey = 3`.
#[deny(clippy::wildcard_enum_match_arm)]
fn column_kind_discriminant(kind: &ColumnKind) -> u32 {
    match kind {
        ColumnKind::Regular => 0,
        ColumnKind::Static => 1,
        ColumnKind::Clustering => 2,
        ColumnKind::PartitionKey => 3,
        _ => unreachable!(
            "If a new ColumnKind variant is added, update column_kind_discriminant to handle it"
        ),
    }
}

/// Converts a Rust driver's column map into an already-built `Record<string, ColumnMetadata>`,
/// by directly constructing a `ColumnMetadata` JS instance for each column.
fn columns_to_metadata<'a>(
    env: &'a Env,
    columns: &'a HashMap<String, Column>,
) -> napi::Result<NamedMap<&'a str, JsInstance<'a, js_constructible_class::ColumnMetadata>>> {
    columns
        .iter()
        .map(|(name, col)| {
            let typ = ComplexType::new_borrowed(&col.typ);
            let kind = column_kind_discriminant(&col.kind);
            let column_metadata = build_column_metadata(env, FnArgs::from((typ, kind)))?;
            Ok((name.as_str(), column_metadata))
        })
        .collect::<napi::Result<HashMap<_, _>>>()
        .map(NamedMap::new)
}

fn convert_rust_table<'env>(
    env: &'env Env,
    table: &Table,
) -> napi::Result<JsInstance<'env, js_constructible_class::TableMetadata>> {
    let columns = columns_to_metadata(env, &table.columns)?;
    build_table_metadata(
        env,
        FnArgs::from((
            columns,
            &table.partition_key,
            &table.clustering_key,
            table.partitioner.as_deref(),
        )),
    )
}

fn convert_rust_materialized_view<'env>(
    env: &'env Env,
    view: &MaterializedView,
) -> napi::Result<JsInstance<'env, js_constructible_class::MaterializedView>> {
    let columns = columns_to_metadata(env, &view.view_metadata.columns)?;
    build_materialized_view(
        env,
        FnArgs::from((
            columns,
            &view.view_metadata.partition_key,
            &view.view_metadata.clustering_key,
            view.view_metadata.partitioner.as_deref(),
            view.base_table_name.as_str(),
        )),
    )
}

fn convert_rust_udt<'env>(
    env: &'env Env,
    udt: &UserDefinedType<'static>,
) -> napi::Result<JsInstance<'env, js_constructible_class::Udt>> {
    let fields = udt
        .field_types
        .iter()
        .map(|(field_name, field_type)| {
            let typ = ComplexType::new_borrowed(field_type);
            build_udt_field(env, FnArgs::from((field_name.as_ref(), typ)))
        })
        .collect::<napi::Result<Vec<_>>>()?;
    build_udt(
        env,
        FnArgs::from((udt.name.as_ref(), udt.keyspace.as_ref(), fields)),
    )
}

/// Converts the Rust driver's `Strategy` into one of the four JS classes declared in
/// `lib/metadata/strategy.ts`, by calling that class's registered constructor. The declared
/// union is not derived from the Rust types, so the two are kept in step by the constructor
/// signatures alone: changing a field here without changing `strategy.ts` is a runtime mismatch,
/// not a compile error.
#[deny(clippy::wildcard_enum_match_arm)]
fn convert_rust_strategy<'env>(
    env: &'env Env,
    strategy: &Strategy,
) -> napi::Result<JsInstance<'env, StrategyValue>> {
    let instance = match strategy {
        Strategy::SimpleStrategy { replication_factor } => {
            build_simple_strategy(env, FnArgs::from(((*replication_factor as u32),)))?.into_object()
        }
        Strategy::NetworkTopologyStrategy {
            datacenter_repfactors,
        } => {
            let repfactors = datacenter_repfactors
                .iter()
                .map(|(datacenter, repfactor)| (datacenter.as_str(), *repfactor as u32))
                .collect();
            build_network_topology_strategy(env, FnArgs::from((NamedMap::new(repfactors),)))?
                .into_object()
        }
        Strategy::LocalStrategy => build_local_strategy(env, ())?.into_object(),
        Strategy::Other { name, data } => {
            let data = data
                .iter()
                .map(|(key, value)| (key.as_str(), value.as_str()))
                .collect();
            build_other_strategy(env, FnArgs::from((name.as_str(), NamedMap::new(data))))?
                .into_object()
        }
        _ => unreachable!(
            "If a new Strategy variant is added, update convert_rust_strategy to handle it."
        ),
    };
    Ok(JsInstance::from_object(instance))
}
