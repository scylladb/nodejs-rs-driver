use crate::errors::{ConvertedError, ConvertedResult, JsResult, make_js_error, with_custom_error};
use crate::metadata::host::cache_hosts;
use crate::session::SessionWrapper;
use crate::types::type_wrappers::ComplexType;
use crate::utils::cache::{NapiRefCache, ReferenceCache, SingleNapiRefCache};
use crate::utils::js_ctor::{
    build_column_metadata, build_local_strategy, build_materialized_view,
    build_network_topology_strategy, build_other_strategy, build_simple_strategy,
    build_table_metadata, build_udt, build_udt_field, js_constructible_class,
};
use crate::utils::js_instance::JsInstance;
use crate::utils::napi_ref::NapiRef;
use crate::utils::to_napi_obj::NamedMap;
use napi::Env;
use napi::bindgen_prelude::External;
use napi::bindgen_prelude::{
    FnArgs, JavaScriptClassExt, JsObjectValue, Object, Reference, ToNapiValue,
};
use napi::sys;
use scylla::cluster::ClusterState;
use scylla::cluster::metadata::{
    Column, ColumnKind, Keyspace, MaterializedView, Strategy, Table, UserDefinedType,
};
use scylla::routing::{Shard, Token};
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};
use uuid::Uuid;

/// Tags the `Record<string, KeyspaceMetadata>` handed to JS by `getAllKeyspaces`.
pub enum KeyspaceRecord {}

/// Tags the object handed to JS by `KeyspaceMetadata#strategy`.
pub enum StrategyValue {}

/// Tags the `Record<string, TableMetadata>` handed to JS by `KeyspaceMetadata#tables`.
pub enum TableRecord {}

/// Tags the `Record<string, MaterializedView>` handed to JS by `KeyspaceMetadata#views`.
pub enum ViewRecord {}

/// Tags the `Record<string, Udt>` handed to JS by `KeyspaceMetadata#udts`.
pub enum UdtRecord {}

/// Tags the `{ host, shard }` object handed to JS by `getReplicas`.
pub enum ReplicaValue {}

/// Builds the `{ host, shard }` object describing one replica of a partition.
fn build_replica<'env>(
    env: &'env Env,
    host: JsInstance<'env, js_constructible_class::Host>,
    shard: Shard,
) -> napi::Result<JsInstance<'env, ReplicaValue>> {
    let mut replica = Object::new(env)?;
    replica.set_named_property("host", host)?;
    replica.set_named_property("shard", shard)?;
    Ok(JsInstance::from_object(replica))
}

/// A snapshot of the cluster's topology and schema metadata, as known by the driver
/// at a given point in time.
///
/// Cluster metadata is refreshed periodically by the Rust driver in the background.
/// Rather than mutating the previous snapshot in place, the driver produces a brand
/// new `Arc<ClusterState>` on every refresh. This lets us cheaply detect whether the
/// snapshot backing a given `ClusterSnapshot` is stale, by comparing Arc pointers.
pub(crate) struct ClusterSnapshot {
    pub(crate) inner: Arc<scylla::cluster::ClusterState>,
    /// All nodes known by the Rust driver at the time this snapshot was created, as JS `Host`
    /// objects keyed by the hex-encoded bytes of their host id. Filled in full when the snapshot
    /// is created.
    hosts: NapiRefCache<js_constructible_class::Host>,
    /// The same nodes, collected into the single JS `HostMap` handed to JS as `client.hosts`.
    ///
    /// The `NapiRef`s release the JS objects they pin automatically when dropped (i.e. when this
    /// `ClusterSnapshot` itself is dropped, or replaced by a fresher one), so no custom finalizer
    /// is needed here to avoid leaking a `HostMap` and its hosts on every cluster state refresh.
    pub(crate) host_map: NapiRef<js_constructible_class::HostMap>,
    /// Cache of keyspaces of this snapshot, populated lazily.
    keyspace_cache: ReferenceCache<KeyspaceWrapper>,
    /// The record of every keyspace, as handed to JS, built on first use.
    keyspaces_record: SingleNapiRefCache<KeyspaceRecord>,
}

impl ClusterSnapshot {
    pub(crate) fn new(
        inner: Arc<scylla::cluster::ClusterState>,
        env: &Env,
    ) -> ConvertedResult<Self> {
        let hosts = NapiRefCache::new();
        let host_map = cache_hosts(&inner, env, &hosts)?;
        Ok(ClusterSnapshot {
            inner,
            hosts,
            host_map,
            keyspace_cache: ReferenceCache::new(),
            keyspaces_record: SingleNapiRefCache::new(),
        })
    }

    /// The replicas of `token` of the given table: each the shard of a node the partition lives
    /// on, paired with the very same JS `Host` object this snapshot's `HostMap` holds.
    ///
    /// If passed keyspace is unknown, this fails with
    /// [`scylla::errors::ClusterStateTokenError`].
    ///
    /// If keyspace exists and uses tablets, but the table doesn't exist, this uses keyspace's real
    /// replication strategy over the vnode ring (tablets aren't considered since they can't be
    /// looked up).
    pub(crate) fn replicas<'env>(
        &self,
        env: &'env Env,
        keyspace: &str,
        table: &str,
        token: Token,
    ) -> ConvertedResult<Vec<JsInstance<'env, ReplicaValue>>> {
        self.inner
            .try_get_token_endpoints(keyspace, table, token)?
            .into_iter()
            .map(|(node, shard)| {
                let host = self
                    .hosts
                    .get_or_init(env, &node.host_id.simple().to_string(), || {
                        ConvertedResult::Ok(None)
                    })?.ok_or_else(|| {
                        ConvertedError::from(make_js_error(format!(
                            "Node {} replicates {token:?} but is not part of the cluster state it was read from",
                            node.host_id
                        )))
                    })?;
                build_replica(env, host, shard).map_err(ConvertedError::from)
            })
            .collect::<ConvertedResult<Vec<_>>>()
    }

    /// Returns the cached `KeyspaceWrapper` reference for `name`, converting and caching it lazily
    /// if this is the first lookup for that name in this snapshot. Returns `None` if no such
    /// keyspace exists in the Rust driver's cluster state.
    fn keyspace_wrapper(
        &self,
        env: &Env,
        name: &str,
    ) -> ConvertedResult<Option<Reference<KeyspaceWrapper>>> {
        self.keyspace_cache
            .get_or_init(env, name, || match self.inner.get_keyspace(name) {
                Some(_) => {
                    let wrapper = KeyspaceWrapper::new(Arc::clone(&self.inner), name.to_owned());
                    ConvertedResult::Ok(Some(
                        wrapper.into_reference(*env).map_err(ConvertedError::from)?,
                    ))
                }
                None => ConvertedResult::Ok(None),
            })
    }

    /// Returns the record of every keyspace in this snapshot, keyed by name, building and pinning
    /// it on the first call.
    fn all_keyspaces_record<'env>(
        &self,
        env: &'env Env,
    ) -> ConvertedResult<JsInstance<'env, KeyspaceRecord>> {
        self.keyspaces_record.get_or_init(env, || {
            let wrappers = self.keyspace_cache.get_or_init_all(env, || {
                self.inner
                    .keyspaces_iter()
                    .map(|(name, _keyspace)| {
                        let wrapper =
                            KeyspaceWrapper::new(Arc::clone(&self.inner), name.to_owned());
                        let reference =
                            wrapper.into_reference(*env).map_err(ConvertedError::from)?;
                        ConvertedResult::Ok((name.to_owned(), reference))
                    })
                    .collect::<ConvertedResult<HashMap<_, _>>>()
            })?;
            let record: NamedMap<String, Reference<KeyspaceWrapper>> = NamedMap::new(wrappers);
            record.into_jsinstance(env).map_err(ConvertedError::from)
        })
    }
}

/// Describes a keyspace in the cluster. Tables and materialized views, and user defined types
/// are populated lazily and cached.
#[napi(js_name = "KeyspaceMetadata")]
pub struct KeyspaceWrapper {
    /// The cluster state this keyspace was looked up in.
    ///
    /// Holding the `Arc` rather than a cloned `Keyspace` avoids deep-copying every table, view and
    /// user defined type of the keyspace on each lookup, and pins the exact snapshot the wrapper
    /// was built from: the metadata it reports stays the one it was created with, even after the
    /// driver refreshes its cluster state.
    cluster_state: Arc<scylla::cluster::ClusterState>,
    /// Name of the keyspace within `cluster_state`.
    name: String,
    /// The keyspace's replication strategy, as handed to JS, built on first use.
    strategy_value: SingleNapiRefCache<StrategyValue>,
    /// Caches of three collections, populated lazily
    tables: NapiRefCache<js_constructible_class::TableMetadata>,
    views: NapiRefCache<js_constructible_class::MaterializedView>,
    udts: NapiRefCache<js_constructible_class::Udt>,
    /// The records of the three collections above, as handed to JS, each built on first use.
    tables_record: SingleNapiRefCache<TableRecord>,
    views_record: SingleNapiRefCache<ViewRecord>,
    udts_record: SingleNapiRefCache<UdtRecord>,
}

impl KeyspaceWrapper {
    pub(crate) fn new(cluster_state: Arc<scylla::cluster::ClusterState>, name: String) -> Self {
        KeyspaceWrapper {
            cluster_state,
            name,
            strategy_value: SingleNapiRefCache::new(),
            tables: NapiRefCache::new(),
            views: NapiRefCache::new(),
            udts: NapiRefCache::new(),
            tables_record: SingleNapiRefCache::new(),
            views_record: SingleNapiRefCache::new(),
            udts_record: SingleNapiRefCache::new(),
        }
    }

    /// The keyspace this wrapper describes.
    ///
    /// Infallible in practice: the keyspace was present when the wrapper was built, and the `Arc`
    /// keeps that cluster state alive unchanged for as long as the wrapper lives, so it cannot
    /// disappear from under us.
    fn keyspace(&self) -> &Keyspace {
        self.cluster_state
            .get_keyspace(&self.name)
            .expect("the keyspace was present when this wrapper was built, and the pinned cluster state cannot change")
    }
}

impl KeyspaceWrapper {
    /// Looks up one table by name, converting and caching it lazily.
    fn cached_table<'env>(
        &self,
        env: &'env Env,
        name: &str,
    ) -> ConvertedResult<Option<JsInstance<'env, js_constructible_class::TableMetadata>>> {
        self.tables.get_or_init(env, name, || {
            let table = self
                .keyspace()
                .tables
                .get(name)
                .map(|table| convert_rust_table(env, table))
                .transpose()?;
            ConvertedResult::Ok(table)
        })
    }

    /// Looks up one materialized view by name.
    fn cached_view<'env>(
        &self,
        env: &'env Env,
        name: &str,
    ) -> ConvertedResult<Option<JsInstance<'env, js_constructible_class::MaterializedView>>> {
        self.views.get_or_init(env, name, || {
            let view = self
                .keyspace()
                .views
                .get(name)
                .map(|view| convert_rust_materialized_view(env, view))
                .transpose()?;
            ConvertedResult::Ok(view)
        })
    }

    /// Looks up one user-defined type by name.
    fn cached_udt<'env>(
        &self,
        env: &'env Env,
        name: &str,
    ) -> ConvertedResult<Option<JsInstance<'env, js_constructible_class::Udt>>> {
        self.udts.get_or_init(env, name, || {
            let udt = self
                .keyspace()
                .user_defined_types
                .get(name)
                .map(|udt| convert_rust_udt(env, udt))
                .transpose()?;
            ConvertedResult::Ok(udt)
        })
    }
}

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

impl ClusterStateHandle {
    fn new(state: Arc<ClusterState>) -> Self {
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
    state.state.borrow_mut().take();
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

impl SessionWrapper {
    /// Gets the definition of a table.
    ///
    /// The table is converted lazily and cached against its keyspace: repeated lookups for the
    /// same table, whether through this method or through `KeyspaceWrapper::tables`, return the
    /// same JS object.
    pub fn get_table<'env>(
        &self,
        env: &'env Env,
        keyspace: String,
        table: String,
    ) -> JsResult<Option<JsInstance<'env, js_constructible_class::TableMetadata>>> {
        with_custom_error(|| {
            self.with_cluster_snapshot(env, |snapshot| {
                let Some(ks) = snapshot.keyspace_wrapper(env, &keyspace)? else {
                    return ConvertedResult::Ok(None);
                };
                ks.cached_table(env, &table)
            })
        })
    }

    /// Gets the definition of a CQL materialized view for a given name.
    ///
    /// The view is converted lazily and cached against its keyspace: repeated lookups for the
    /// same view, whether through this method or through `KeyspaceWrapper::views`, return the
    /// same JS object.
    pub fn get_materialized_view<'env>(
        &self,
        env: &'env Env,
        keyspace: String,
        view: String,
    ) -> JsResult<Option<JsInstance<'env, js_constructible_class::MaterializedView>>> {
        with_custom_error(|| {
            self.with_cluster_snapshot(env, |snapshot| {
                let Some(ks) = snapshot.keyspace_wrapper(env, &keyspace)? else {
                    return ConvertedResult::Ok(None);
                };
                ks.cached_view(env, &view)
            })
        })
    }

    /// Gets the definition of an user-defined type.
    ///
    /// The UDT is converted lazily and cached against its keyspace: repeated lookups for the
    /// same UDT, whether through this method or through `KeyspaceWrapper::udts`,
    /// return the same JS object.
    pub fn get_udt<'env>(
        &self,
        env: &'env Env,
        keyspace: String,
        name: String,
    ) -> JsResult<Option<JsInstance<'env, js_constructible_class::Udt>>> {
        with_custom_error(|| {
            self.with_cluster_snapshot(env, |snapshot| {
                let Some(ks) = snapshot.keyspace_wrapper(env, &keyspace)? else {
                    return ConvertedResult::Ok(None);
                };
                ks.cached_udt(env, &name)
            })
        })
    }

    /// Returns metadata about the keyspace with the given name, or `null` if it does not exist.
    ///
    /// The keyspace is converted lazily and cached: repeated lookups for the same name
    /// return the same JS object.
    pub fn get_keyspace_metadata(
        &self,
        env: &Env,
        name: String,
    ) -> JsResult<Option<Reference<KeyspaceWrapper>>> {
        with_custom_error(|| {
            self.with_cluster_snapshot(env, |snapshot: &ClusterSnapshot| {
                snapshot.keyspace_wrapper(env, &name)
            })
        })
    }

    /// Returns metadata about every keyspace in the cluster, keyed by name.
    ///
    /// Keyspaces are converted lazily and cached: repeated lookups for the same keyspace,
    /// whether through this method or through `get_keyspace_metadata`, return the same JS object.
    pub fn get_all_keyspaces<'env>(
        &self,
        env: &'env Env,
    ) -> JsResult<JsInstance<'env, KeyspaceRecord>> {
        with_custom_error(|| {
            self.with_cluster_snapshot(env, |snapshot: &ClusterSnapshot| {
                snapshot.all_keyspaces_record(env)
            })
        })
    }
}

// JS reads the session with these functions. See [`SessionWrapper`].

/// JS binding of [`SessionWrapper::get_table`].
#[napi(ts_return_type = "import('./lib/metadata/table-metadata').TableMetadata | null")]
pub fn session_get_table<'env>(
    session: &External<SessionWrapper>,
    env: &'env Env,
    keyspace: String,
    table: String,
) -> JsResult<Option<JsInstance<'env, js_constructible_class::TableMetadata>>> {
    session.get_table(env, keyspace, table)
}

/// JS binding of [`SessionWrapper::get_materialized_view`].
#[napi(ts_return_type = "import('./lib/metadata/materialized-view').MaterializedView | null")]
pub fn session_get_materialized_view<'env>(
    session: &External<SessionWrapper>,
    env: &'env Env,
    keyspace: String,
    view: String,
) -> JsResult<Option<JsInstance<'env, js_constructible_class::MaterializedView>>> {
    session.get_materialized_view(env, keyspace, view)
}

/// JS binding of [`SessionWrapper::get_udt`].
#[napi(ts_return_type = "import('./lib/metadata/user-defined-type').Udt | null")]
pub fn session_get_udt<'env>(
    session: &External<SessionWrapper>,
    env: &'env Env,
    keyspace: String,
    name: String,
) -> JsResult<Option<JsInstance<'env, js_constructible_class::Udt>>> {
    session.get_udt(env, keyspace, name)
}

/// JS binding of [`SessionWrapper::get_keyspace_metadata`].
#[napi(ts_return_type = "KeyspaceWrapper | null")]
pub fn session_get_keyspace_metadata(
    session: &External<SessionWrapper>,
    env: &Env,
    name: String,
) -> JsResult<Option<Reference<KeyspaceWrapper>>> {
    session.get_keyspace_metadata(env, name)
}

/// JS binding of [`SessionWrapper::get_all_keyspaces`].
#[napi(ts_return_type = "Readonly<Record<string, KeyspaceWrapper>>")]
pub fn session_get_all_keyspaces<'env>(
    session: &External<SessionWrapper>,
    env: &'env Env,
) -> JsResult<JsInstance<'env, KeyspaceRecord>> {
    session.get_all_keyspaces(env)
}

/// **Public JS API**: this is the object users get from `Metadata#getKeyspace`, exposed as
/// `KeyspaceMetadata`, so every getter and method below is part of the driver's public surface.
#[napi]
impl KeyspaceWrapper {
    /// Replication strategy used by the keyspace.
    ///
    /// One of the four classes declared in `lib/metadata/strategy.ts`, constructed through that
    /// class's registered constructor; the union they form is declared there rather than derived
    /// from Rust, so it is named here explicitly.
    #[napi(getter, ts_return_type = "import('./lib/metadata/strategy').Strategy")]
    pub fn strategy<'env>(&self, env: &'env Env) -> JsResult<JsInstance<'env, StrategyValue>> {
        with_custom_error(|| {
            self.strategy_value.get_or_init(env, || {
                convert_rust_strategy(env, &self.keyspace().strategy).map_err(ConvertedError::from)
            })
        })
    }

    /// Whether the keyspace has durable writes enabled.
    #[napi(getter)]
    pub fn durable_writes(&self) -> bool {
        self.keyspace().durable_writes
    }

    /// Gets a single table of the keyspace by name.
    #[napi(ts_return_type = "import('./lib/metadata/table-metadata').TableMetadata | null")]
    pub fn get_table<'env>(
        &self,
        env: &'env Env,
        name: String,
    ) -> JsResult<Option<JsInstance<'env, js_constructible_class::TableMetadata>>> {
        with_custom_error(|| {
            let table = self.cached_table(env, name.as_str())?;
            ConvertedResult::Ok(table)
        })
    }

    /// Tables in the keyspace, keyed by table name.
    #[napi(
        getter,
        ts_return_type = "Readonly<Record<string, import('./lib/metadata/table-metadata').TableMetadata>>"
    )]
    pub fn tables<'env>(&self, env: &'env Env) -> JsResult<JsInstance<'env, TableRecord>> {
        with_custom_error(|| {
            self.tables_record.get_or_init(env, || {
                let tables = self.tables.get_or_init_all(env, || {
                    self.keyspace()
                        .tables
                        .iter()
                        .map(|(name, table)| Ok((name.clone(), convert_rust_table(env, table)?)))
                        .collect::<ConvertedResult<
                            HashMap<
                                String,
                                JsInstance<'env, js_constructible_class::TableMetadata>,
                            >,
                        >>()
                })?;
                let record: NamedMap<
                    String,
                    JsInstance<'env, js_constructible_class::TableMetadata>,
                > = NamedMap::new(tables);
                record.into_jsinstance(env).map_err(ConvertedError::from)
            })
        })
    }

    /// Gets a single materialized view of the keyspace by name.
    #[napi(ts_return_type = "import('./lib/metadata/materialized-view').MaterializedView | null")]
    pub fn get_materialized_view<'env>(
        &self,
        env: &'env Env,
        name: String,
    ) -> JsResult<Option<JsInstance<'env, js_constructible_class::MaterializedView>>> {
        with_custom_error(|| {
            let view = self.cached_view(env, name.as_str())?;
            ConvertedResult::Ok(view)
        })
    }

    /// Materialized views in the keyspace, keyed by view name.
    #[napi(
        getter,
        ts_return_type = "Readonly<Record<string, import('./lib/metadata/materialized-view').MaterializedView>>"
    )]
    pub fn views<'env>(&self, env: &'env Env) -> JsResult<JsInstance<'env, ViewRecord>> {
        with_custom_error(|| {
            self.views_record.get_or_init(env, || {
                let views = self.views.get_or_init_all(env, || {
                    self.keyspace()
                        .views
                        .iter()
                        .map(|(name, view)| {
                            Ok((name.clone(), convert_rust_materialized_view(env, view)?))
                        })
                        .collect::<ConvertedResult<
                            HashMap<
                                String,
                                JsInstance<'env, js_constructible_class::MaterializedView>,
                            >,
                        >>()
                })?;
                let record: NamedMap<
                    String,
                    JsInstance<'env, js_constructible_class::MaterializedView>,
                > = NamedMap::new(views);
                record.into_jsinstance(env).map_err(ConvertedError::from)
            })
        })
    }

    /// Gets a single user-defined type of the keyspace by name.
    #[napi(ts_return_type = "import('./lib/metadata/user-defined-type').Udt | null")]
    pub fn get_udt<'env>(
        &self,
        env: &'env Env,
        name: String,
    ) -> JsResult<Option<JsInstance<'env, js_constructible_class::Udt>>> {
        with_custom_error(|| {
            let udt = self.cached_udt(env, name.as_str())?;
            ConvertedResult::Ok(udt)
        })
    }

    /// User-defined types in the keyspace, keyed by type name.
    #[napi(
        getter,
        ts_return_type = "Readonly<Record<string, import('./lib/metadata/user-defined-type').Udt>>"
    )]
    pub fn udts<'env>(&self, env: &'env Env) -> JsResult<JsInstance<'env, UdtRecord>> {
        with_custom_error(|| {
            self.udts_record.get_or_init(env, || {
                let udts = self.udts.get_or_init_all(env, || {
                    self.keyspace()
                        .user_defined_types
                        .iter()
                        .map(|(name, udt)| Ok((name.clone(), convert_rust_udt(env, udt)?)))
                        .collect::<ConvertedResult<
                            HashMap<String, JsInstance<'env, js_constructible_class::Udt>>,
                        >>()
                })?;
                let record: NamedMap<String, JsInstance<'env, js_constructible_class::Udt>> =
                    NamedMap::new(udts);
                record.into_jsinstance(env).map_err(ConvertedError::from)
            })
        })
    }
}
