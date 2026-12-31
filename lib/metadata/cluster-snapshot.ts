"use strict";

import rust = require("../../index");
import { Host, HostMap, Replica } from "../host";
import { KeyspaceMetadata } from "./keyspace-metadata";

/**
 * The JS objects of one cluster state of the Rust driver, built on first use and cached.
 *
 * Native code keeps no JS object. A native reference to a JS object is a GC root, so a user
 * object (a listener or a property) that hangs on a cached object would keep a dropped `Client`
 * alive. So the caches live here, in JS: a cycle through them and the `Client` is a plain JS
 * cycle, and the GC collects it.
 *
 * The native handle holds the Rust cluster state only. {@link RustSession} owns the current
 * snapshot, and replaces it when the Rust driver publishes a new cluster state. Objects of the
 * old snapshot stay valid for the user that holds them.
 * @internal
 */
export class ClusterSnapshot {
    /** The native cluster state that this snapshot reads. */
    readonly handle: rust.ExternalObject<rust.ClusterStateHandle>;
    /** The hosts, in the order of the native nodes. A replica names its host by this order. */
    #hosts: Host[] | null = null;
    #hostMap: HostMap | null = null;
    /** A `Map`, not a plain object: a name such as "constructor" must not hit the prototype. */
    readonly #keyspaces = new Map<string, KeyspaceMetadata>();
    /** Set when every keyspace is in `#keyspaces`. Then a miss is final. */
    #keyspacesRecord: Readonly<Record<string, KeyspaceMetadata>> | null = null;
    /**
     * The handle that the keyspace objects of this snapshot hold, made on first use. It reads the
     * same state as {@link handle}, and V8 counts it with a size hint. A keyspace object can
     * outlive the snapshot, so this handle can keep the state after `RustSession` released
     * {@link handle}.
     */
    #keyspaceHandle: rust.ExternalObject<rust.ClusterStateHandle> | null = null;

    constructor(handle: rust.ExternalObject<rust.ClusterStateHandle>) {
        this.handle = handle;
    }

    #handleForKeyspaces(): rust.ExternalObject<rust.ClusterStateHandle> {
        if (this.#keyspaceHandle === null) {
            this.#keyspaceHandle = rust.clusterStateForKeyspaces(this.handle);
        }
        return this.#keyspaceHandle;
    }

    #hostList(): Host[] {
        if (this.#hosts === null) {
            this.#hosts = rust.clusterStateHosts(this.handle);
        }
        return this.#hosts;
    }

    /** Every node of this cluster state, as one `HostMap`. */
    hostMap(): HostMap {
        if (this.#hostMap === null) {
            const record: Record<string, Host> = {};
            for (const host of this.#hostList()) {
                record[host.hostId.buffer.toString("hex")] = host;
            }
            this.#hostMap = new HostMap(record);
        }
        return this.#hostMap;
    }

    /**
     * The replicas of the token in the table. Each `host` is the `Host` of {@link hostMap}.
     * A new array and new replica objects for each call, as before.
     */
    replicas(keyspace: string, table: string, token: bigint): Replica[] {
        const flat = rust.clusterStateReplicas(
            this.handle,
            keyspace,
            table,
            token,
        );
        const hosts = this.#hostList();
        const replicas: Replica[] = new Array(flat.length / 2);
        for (let i = 0; i < replicas.length; i++) {
            replicas[i] = { host: hosts[flat[2 * i]], shard: flat[2 * i + 1] };
        }
        return replicas;
    }

    /** The keyspace of this name, or `null` if the cluster state has none. */
    keyspace(name: string): KeyspaceMetadata | null {
        const cached = this.#keyspaces.get(name);
        if (cached !== undefined) {
            return cached;
        }
        if (
            this.#keyspacesRecord !== null ||
            !rust.clusterStateHasKeyspace(this.handle, name)
        ) {
            return null;
        }
        const keyspace = new KeyspaceMetadata(this.#handleForKeyspaces(), name);
        this.#keyspaces.set(name, keyspace);
        return keyspace;
    }

    /** Every keyspace, keyed by name. The objects are the ones of {@link keyspace}. */
    keyspaces(): Readonly<Record<string, KeyspaceMetadata>> {
        if (this.#keyspacesRecord === null) {
            const entries: Array<[string, KeyspaceMetadata]> = [];
            for (const name of rust.clusterStateKeyspaceNames(this.handle)) {
                let keyspace = this.#keyspaces.get(name);
                if (keyspace === undefined) {
                    keyspace = new KeyspaceMetadata(
                        this.#handleForKeyspaces(),
                        name,
                    );
                    this.#keyspaces.set(name, keyspace);
                }
                entries.push([name, keyspace]);
            }
            this.#keyspacesRecord = Object.fromEntries(entries);
        }
        return this.#keyspacesRecord;
    }
}
