"use strict";

import rust = require("../../index");
import type { Strategy } from "./strategy";
import type { TableMetadata } from "./table-metadata";
import type { MaterializedView } from "./materialized-view";
import type { Udt } from "./user-defined-type";

type Handle = rust.ExternalObject<rust.ClusterStateHandle>;

/**
 * The schema objects of one kind (tables, views or user-defined types) of one keyspace, built
 * on first use and cached.
 *
 * A lookup by name and the record of all objects share the objects: whichever comes first,
 * the other returns the same objects. After the record is built, a miss is final.
 */
class SchemaObjects<T> {
    readonly #handle: Handle;
    readonly #keyspace: string;
    readonly #buildOne: (
        handle: Handle,
        keyspace: string,
        name: string,
    ) => T | null;
    readonly #buildAll: (handle: Handle, keyspace: string) => Record<string, T>;
    /** A `Map`, not a plain object: a name such as "constructor" must not hit the prototype. */
    readonly #byName = new Map<string, T>();
    #record: Readonly<Record<string, T>> | null = null;

    constructor(
        handle: Handle,
        keyspace: string,
        buildOne: (handle: Handle, keyspace: string, name: string) => T | null,
        buildAll: (handle: Handle, keyspace: string) => Record<string, T>,
    ) {
        this.#handle = handle;
        this.#keyspace = keyspace;
        this.#buildOne = buildOne;
        this.#buildAll = buildAll;
    }

    get(name: string): T | null {
        const cached = this.#byName.get(name);
        if (cached !== undefined) {
            return cached;
        }
        if (this.#record !== null) {
            return null;
        }
        const built = this.#buildOne(this.#handle, this.#keyspace, name);
        if (built !== null) {
            this.#byName.set(name, built);
        }
        return built;
    }

    record(): Readonly<Record<string, T>> {
        if (this.#record === null) {
            const record = this.#buildAll(this.#handle, this.#keyspace);
            for (const name of Object.keys(record)) {
                const cached = this.#byName.get(name);
                if (cached !== undefined) {
                    record[name] = cached;
                } else {
                    this.#byName.set(name, record[name]);
                }
            }
            this.#record = record;
        }
        return this.#record;
    }
}

/**
 * Describes a keyspace in the cluster. Tables, materialized views and user-defined types are
 * built on first use and cached.
 *
 * A keyspace object reads the cluster state that it was looked up in. It stays the same after
 * the driver refreshes its cluster state: re-read it from `client.metadata` for current
 * information.
 */
export class KeyspaceMetadata {
    readonly #handle: Handle;
    readonly #name: string;
    #durableWrites: boolean | undefined = undefined;
    #strategy: Strategy | undefined = undefined;
    readonly #tables: SchemaObjects<TableMetadata>;
    readonly #views: SchemaObjects<MaterializedView>;
    readonly #udts: SchemaObjects<Udt>;

    /**
     * @internal
     * @ignore
     */
    constructor(handle: Handle, name: string) {
        this.#handle = handle;
        this.#name = name;
        this.#tables = new SchemaObjects(
            handle,
            name,
            rust.clusterStateTable,
            rust.clusterStateTables,
        );
        this.#views = new SchemaObjects(
            handle,
            name,
            rust.clusterStateView,
            rust.clusterStateViews,
        );
        this.#udts = new SchemaObjects(
            handle,
            name,
            rust.clusterStateUdt,
            rust.clusterStateUdts,
        );
    }

    /** Replication strategy used by the keyspace. */
    get strategy(): Strategy {
        if (this.#strategy === undefined) {
            this.#strategy = rust.clusterStateStrategy(
                this.#handle,
                this.#name,
            );
        }
        return this.#strategy;
    }

    /** Whether the keyspace has durable writes enabled. */
    get durableWrites(): boolean {
        let durableWrites = this.#durableWrites;
        if (durableWrites === undefined) {
            durableWrites = rust.clusterStateDurableWrites(
                this.#handle,
                this.#name,
            );
            this.#durableWrites = durableWrites;
        }
        return durableWrites;
    }

    /** Gets a single table of the keyspace by name. */
    getTable(name: string): TableMetadata | null {
        return this.#tables.get(name);
    }

    /** Tables in the keyspace, keyed by table name. */
    get tables(): Readonly<Record<string, TableMetadata>> {
        return this.#tables.record();
    }

    /** Gets a single materialized view of the keyspace by name. */
    getMaterializedView(name: string): MaterializedView | null {
        return this.#views.get(name);
    }

    /** Materialized views in the keyspace, keyed by view name. */
    get views(): Readonly<Record<string, MaterializedView>> {
        return this.#views.record();
    }

    /** Gets a single user-defined type of the keyspace by name. */
    getUdt(name: string): Udt | null {
        return this.#udts.get(name);
    }

    /** User-defined types in the keyspace, keyed by type name. */
    get udts(): Readonly<Record<string, Udt>> {
        return this.#udts.record();
    }
}
