"use strict";

import rust = require("../index");
import type { RustQueryOptions } from "./query-options";
import type { HostMap, Replica } from "./host";
import type { Token } from "./token";
import type { QueryTrace } from "./metadata/query-trace";
import type { TableMetadata } from "./metadata/table-metadata";
import type { MaterializedView } from "./metadata/materialized-view";
import type { Udt } from "./metadata/user-defined-type";
import type { KeyspaceMetadata } from "./metadata/keyspace-metadata";
import type { CqlValue } from "../main";
import type Encoder = require("./encoder");
import type { ColumnInfo } from "./types/cql-utils";
import { FrameWriter } from "./frame-writer";
import { ClusterSnapshot } from "./metadata/cluster-snapshot";

/** A native prepared handle and its bind metadata: (expected type, variable name) pairs. */
type PreparedHandleWithBindMetadata = [
    rust.ExternalObject<rust.PreparedStatementWrapper>,
    Array<[rust.ComplexType, string]>,
];

/**
 * The native session of the driver.
 *
 * Rust gives the session to JS as an `External`, not as an instance of a native class.
 * A method call on an instance of a native class costs `napi_unwrap` and a borrow check
 * of napi-rs. JS uses the session in each execution, so this cost adds up.
 * This class gives the session the same methods that the native class had.
 * Each method calls one Rust function with the `External`.
 *
 * This class also owns the values frames of the session.
 * Its methods take the values, encode them into a frame, and pass the frame to Rust.
 * A frame is a view of one shared {@link FrameWriter} buffer, and the next frame overwrites it.
 * Thus, these rules keep concurrent requests from sending each other's values:
 * - A frame never leaves this class. Callers cannot keep one across an `await`.
 * - Each method that writes a frame is not `async`.
 *   Thus, `await` between writing the frame and the native call is a compile error.
 *   Do not make these methods `async`.
 * - Rust copies the frame before the native call returns.
 * @internal
 * @ignore
 */
export class RustSession {
    readonly #inner: rust.ExternalObject<rust.SessionWrapper>;
    readonly #encoder: Encoder;
    readonly #frameWriter: FrameWriter;
    /**
     * The JS objects of the last cluster state that a metadata call read.
     * See {@link ClusterSnapshot}: the caches live here, not in native code.
     */
    #snapshot: ClusterSnapshot | null = null;

    private constructor(
        inner: rust.ExternalObject<rust.SessionWrapper>,
        encoder: Encoder,
        frameWriter: FrameWriter,
    ) {
        this.#inner = inner;
        this.#encoder = encoder;
        this.#frameWriter = frameWriter;
    }

    /**
     * Creates a session based on the provided session options.
     * @param encoder Encodes the values of the requests of this session.
     * @param frameOptions Options of the values frames of this session:
     * - `maxRetainedParamsBufferSize`: the session keeps the buffer of its values frames
     *   up to this size. See the client option `encoding.maxRetainedParamsBufferSize`.
     * - `onOversizeParams`: the session calls it after each params frame of a request
     *   that is larger than that size, with the length of the frame.
     *   A token computation does not call it, because it sends no request.
     */
    static async create(
        options: rust.SessionOptions,
        encoder: Encoder,
        frameOptions: {
            maxRetainedParamsBufferSize?: number;
            onOversizeParams?: (frameLength: number) => void;
        } = {},
    ): Promise<RustSession> {
        return new RustSession(
            await rust.createSession(options),
            encoder,
            new FrameWriter(
                frameOptions.maxRetainedParamsBufferSize,
                frameOptions.onOversizeParams,
            ),
        );
    }

    /** The native session, for the Rust functions that take it as an argument. */
    get inner(): rust.ExternalObject<rust.SessionWrapper> {
        return this.#inner;
    }

    prepareStatement(
        statement: string,
    ): Promise<PreparedHandleWithBindMetadata> {
        return rust.sessionPrepareStatement(this.#inner, statement);
    }

    executePreparedSinglePage(
        handle: rust.ExternalObject<rust.PreparedStatementWrapper>,
        types: Array<ColumnInfo | null>,
        params: Array<CqlValue>,
        options: RustQueryOptions,
        pagingState?: Buffer,
    ): Promise<rust.ExternalObject<rust.QueryResultWrapper>> {
        return rust.sessionExecutePreparedSinglePage(
            this.#inner,
            handle,
            this.#frameWriter.params(types, params, this.#encoder),
            ...options,
            pagingState,
        );
    }

    executePreparedUnpaged(
        handle: rust.ExternalObject<rust.PreparedStatementWrapper>,
        types: Array<ColumnInfo | null>,
        params: Array<CqlValue>,
        options: RustQueryOptions,
    ): Promise<rust.ExternalObject<rust.QueryResultWrapper>> {
        return rust.sessionExecutePreparedUnpaged(
            this.#inner,
            handle,
            this.#frameWriter.params(types, params, this.#encoder),
            ...options,
        );
    }

    querySinglePage(
        query: string,
        types: Array<ColumnInfo | null>,
        params: Array<CqlValue>,
        options: RustQueryOptions,
        pagingState?: Buffer,
    ): Promise<rust.ExternalObject<rust.QueryResultWrapper>> {
        return rust.sessionQuerySinglePage(
            this.#inner,
            query,
            this.#frameWriter.params(types, params, this.#encoder),
            ...options,
            pagingState,
        );
    }

    queryUnpaged(
        query: string,
        types: Array<ColumnInfo | null>,
        params: Array<CqlValue>,
        options: RustQueryOptions,
    ): Promise<rust.ExternalObject<rust.QueryResultWrapper>> {
        return rust.sessionQueryUnpaged(
            this.#inner,
            query,
            this.#frameWriter.params(types, params, this.#encoder),
            ...options,
        );
    }

    /**
     * @param types The expected types, one list for each statement.
     * @param params The values, one array for each statement.
     */
    batch(
        statements: Array<string>,
        types: Array<Array<ColumnInfo | null>>,
        params: Array<Array<CqlValue>>,
        options: RustQueryOptions,
        batchKind: rust.BatchKind,
    ): Promise<rust.ExternalObject<rust.QueryResultWrapper>> {
        return rust.sessionBatch(
            this.#inner,
            statements,
            this.#frameWriter.batch(types, params, this.#encoder),
            ...options,
            batchKind,
        );
    }

    /**
     * @param types The expected types, one list for each statement.
     * @param params The values, one array for each statement.
     */
    batchPrepared(
        statements: Array<rust.ExternalObject<rust.PreparedStatementWrapper>>,
        types: Array<Array<ColumnInfo | null>>,
        params: Array<Array<CqlValue>>,
        options: RustQueryOptions,
        batchKind: rust.BatchKind,
    ): Promise<rust.ExternalObject<rust.QueryResultWrapper>> {
        return rust.sessionBatchPrepared(
            this.#inner,
            statements,
            this.#frameWriter.batch(types, params, this.#encoder),
            ...options,
            batchKind,
        );
    }

    getKeyspace(): string | null {
        return rust.sessionGetKeyspace(this.#inner);
    }

    checkSchemaAgreement(): Promise<boolean> {
        return rust.sessionCheckSchemaAgreement(this.#inner);
    }

    waitForSchemaAgreement(): Promise<void> {
        return rust.sessionWaitForSchemaAgreement(this.#inner);
    }

    getTracingInfo(tracingId: Buffer): Promise<QueryTrace> {
        return rust.sessionGetTracingInfo(this.#inner, tracingId);
    }

    /**
     * The snapshot of the current cluster state. It is the cached one, unless the Rust driver
     * published a new cluster state since the last call. One native call, which creates no JS
     * object when nothing changed. A new cluster state costs one more native call, which frees
     * the state of the old snapshot.
     */
    #currentSnapshot(): ClusterSnapshot {
        const fresh = rust.sessionClusterState(
            this.#inner,
            this.#snapshot?.handle,
        );
        if (fresh !== null) {
            if (this.#snapshot !== null) {
                // Nothing reads the old snapshot again, so its state can go now, and not at a GC.
                // Its keyspace objects hold a handle of their own.
                rust.clusterStateRelease(this.#snapshot.handle);
            }
            this.#snapshot = new ClusterSnapshot(fresh);
        }
        return this.#snapshot!;
    }

    getAllHosts(): HostMap {
        return this.#currentSnapshot().hostMap();
    }

    getReplicas(keyspace: string, table: string, token: bigint): Replica[] {
        return this.#currentSnapshot().replicas(keyspace, table, token);
    }

    /**
     * @param components The partition key values, already encoded.
     * `null` is null, and `undefined` is unset.
     */
    computeToken(
        components: Array<Uint8Array | null | undefined>,
        keyspace: string,
        table: string,
    ): Token {
        return rust.sessionComputeToken(
            this.#inner,
            this.#frameWriter.buffers(components),
            keyspace,
            table,
        );
    }

    getRingTokens(): Token[] {
        return rust.sessionGetRingTokens(this.#inner);
    }

    getKeyspaceMetadata(name: string): KeyspaceMetadata | null {
        return this.#currentSnapshot().keyspace(name);
    }

    getAllKeyspaces(): Readonly<Record<string, KeyspaceMetadata>> {
        return this.#currentSnapshot().keyspaces();
    }

    // The three lookups below go through the cached keyspace, so that they return the same
    // objects as the keyspace's own getters.

    getTable(keyspace: string, table: string): TableMetadata | null {
        return (
            this.#currentSnapshot().keyspace(keyspace)?.getTable(table) ?? null
        );
    }

    getMaterializedView(
        keyspace: string,
        view: string,
    ): MaterializedView | null {
        return (
            this.#currentSnapshot()
                .keyspace(keyspace)
                ?.getMaterializedView(view) ?? null
        );
    }

    getUdt(keyspace: string, name: string): Udt | null {
        return this.#currentSnapshot().keyspace(keyspace)?.getUdt(name) ?? null;
    }
}
