use napi::bindgen_prelude::External;
use std::net::SocketAddr;
use std::sync::Arc;

use napi::Env;
use napi::bindgen_prelude::{BigInt, FnArgs};
use scylla::cluster::Node;
use scylla::routing::Token;

use crate::errors::{ConvertedError, ConvertedResult, JsResult, make_js_error, with_custom_error};
use crate::metadata::state::ClusterStateHandle;
use crate::types::type_helpers::SocketAddrWrapper;
use crate::utils::bigint_to_i64;
use crate::utils::js_ctor::{
    HostCtorArgs, build_host, build_socket_address, js_constructible_class,
};
use crate::utils::js_instance::JsInstance;
use crate::utils::to_napi_obj::CopyableBuffer;

pub use node_handle::NodeHandle;

/// `#[napi]` generates `JavaScriptClassExt::into_reference` for each class, and that method names
/// the banned `Reference`. The `#[expect]` must be on a module, because the generated impl is not
/// inside the struct. The module holds the struct only: the `impl` block of the methods is outside,
/// so the `#[expect]` does not allow a method that takes or keeps a `Reference`.
#[expect(
    clippy::disallowed_types,
    reason = "napi generates into_reference for the class, and nothing calls it"
)]
mod node_handle {
    use scylla::cluster::Node;
    use std::sync::Arc;

    /// A live handle to a node of the Rust driver's cluster state.
    ///
    /// Everything else a `Host` exposes is a snapshot: the address, datacenter, rack and host id
    /// are copied out of the `Node` when the `Host` is built. Liveness cannot be snapshotted the
    /// same way. Holding the `Arc<Node>` lets the value be read afresh on every call.
    #[napi]
    pub struct NodeHandle {
        pub(super) inner: Arc<Node>,
    }
}

#[napi]
impl NodeHandle {
    /// Whether the driver currently holds at least one working connection to this node.
    #[napi]
    pub fn is_connected(&self) -> bool {
        self.inner.is_connected()
    }
}

/// Builds the arguments passed to the JS Host constructor for the given node.
fn host_ctor_args<'a>(node: &'a Arc<Node>, env: &'a Env) -> napi::Result<HostCtorArgs<'a>> {
    let address = SocketAddr::new(node.address.ip(), node.address.port());
    let address = build_socket_address(env, FnArgs::from((SocketAddrWrapper::from(address),)))?;

    Ok(FnArgs::from((
        address,
        node.datacenter.as_deref(),
        node.rack.as_deref(),
        CopyableBuffer::new(node.host_id.as_bytes().as_slice()),
        NodeHandle {
            inner: Arc::clone(node),
        },
    )))
}

/// Builds a new JS `Host` for each node of the cluster state, in the order of
/// `get_nodes_info()`. A replica of [`cluster_state_replicas`] names its node by its position in
/// this array.
///
/// Each call builds new objects. JS calls this once for each cluster state and caches the result.
#[napi(ts_return_type = "import('../lib/host').Host[]")]
pub fn cluster_state_hosts<'env>(
    state: &External<ClusterStateHandle>,
    env: &'env Env,
) -> JsResult<Vec<JsInstance<'env, js_constructible_class::Host>>> {
    with_custom_error(|| {
        // `build_host` runs JS, and that JS can release this handle. `state()` returns a clone,
        // so no borrow of the handle is alive then, and the clone keeps the state alive.
        let cluster_state = state.state()?;
        cluster_state
            .get_nodes_info()
            .iter()
            .map(|node| ConvertedResult::Ok(build_host(env, host_ctor_args(node, env)?)?))
            .collect::<ConvertedResult<Vec<_>>>()
    })
}

/// Returns the replicas of the given token of the given table, as a flat array of number pairs:
/// the position of the node in [`cluster_state_hosts`], then the shard of that node. Throws if
/// the keyspace is not found.
///
/// The result has no JS object of a node. JS maps each position to its cached `Host`, so a
/// replica's host is the same object as the one in `client.hosts`.
///
/// If the keyspace exists and uses tablets, but the table does not exist, this uses the
/// keyspace's replication strategy over the vnode ring (tablets cannot be looked up then).
#[napi(ts_return_type = "number[]")]
pub fn cluster_state_replicas(
    state: &External<ClusterStateHandle>,
    keyspace: String,
    table: String,
    token: BigInt,
) -> JsResult<Vec<u32>> {
    with_custom_error(|| {
        let token = Token::new(bigint_to_i64(token, "Token value must fit in i64")?);
        let cluster_state = state.state()?;
        let replicas = cluster_state.try_get_token_endpoints(&keyspace, &table, token)?;
        let mut flat = Vec::with_capacity(2 * replicas.len());
        for (node, shard) in replicas {
            let position = state
                .node_position(&cluster_state, &node.host_id)
                .ok_or_else(|| {
                ConvertedError::from(make_js_error(format!(
                    "Node {} replicates {token:?} but is not part of the cluster state it was read from",
                    node.host_id
                )))
            })?;
            flat.push(position);
            flat.push(shard);
        }
        ConvertedResult::Ok(flat)
    })
}
