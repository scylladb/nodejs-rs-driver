/// The number of cluster-state handles that hold a state now, in this process.
#[napi]
pub fn tests_live_cluster_states() -> u32 {
    crate::metadata::state::LIVE_STATES.load(std::sync::atomic::Ordering::Relaxed) as u32
}
