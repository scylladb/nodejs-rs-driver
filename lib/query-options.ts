import Long = require("long");
import rust = require("../index");
import type { ExecutionOptions } from "./execution-options";
import type { ExecutionProfile } from "./execution-profile";
import type { Host, policies as policiesModule } from "../";
import { validateRequestTimeout } from "./new-utils";

type RetryPolicy = policiesModule.retry.RetryPolicy;

/**
 * Query options
 */
export interface QueryOptions {
    /**
     * Determines if the driver must retrieve the following result pages automatically.
     *
     * This setting is only considered by the [Client#eachRow()]{@link Client#eachRow} method.
     *
     * Deprecated for [Client#stream()]{@link Client#stream}: the setting is ignored there, because the stream
     * applies its own backpressure when it fetches the next page.
     *
     * For more information,
     * check the
     * [paging results documentation]{@link https://docs.datastax.com/en/developer/nodejs-driver/latest/features/paging/}.
     */
    autoPage?: boolean;
    /**
     * Determines if the stack trace before the query execution should be
     * maintained.
     *
     * Useful for debugging purposes, it should be set to `false` under production environment as it adds an
     * unnecessary overhead to each execution.
     *
     * Default: false.
     * [TODO: Add support for this field]
     */
    captureStackTrace?: boolean;
    /**
     * [Consistency level]{@link module:types~consistencies}.
     *
     * Defaults to `localOne` for Apache Cassandra and ScyllaDB deployments.
     *
     * [TODO: Test this field]
     */
    consistency?: number;
    /**
     * Key-value payload to be passed to the server. On the Cassandra side,
     * implementations of QueryHandler can use this data.
     * [TODO: Add support for this field]
     */
    customPayload?: { [key: string]: any };
    /**
     * Name or instance of the [profile]{@link ExecutionProfile} to
     * be used for this execution. If not set, it will the use "default" execution profile.
     * [TODO: Add support for this field]
     */
    executionProfile?: string | ExecutionProfile;
    /** Amount of rows to retrieve per page. Only valid if query is paged. */
    fetchSize?: number;
    /**
     * Type hints for parameters given in the query, ordered as for the parameters.
     *
     * For batch queries, an array of such arrays, ordered as with the queries in the batch.
     */
    hints?: Array<any> | Array<Array<any>>;
    /**
     * The host that should handle the query.
     *
     * Use of this option is **heavily discouraged** and should only be used in the following cases:
     *
     * 1. Querying node-local tables, such as tables in the `system` and `system_views` keyspaces.
     * 2. Applying a series of schema changes, where it may be advantageous to execute schema changes in sequence on the
     *    same node.
     *
     * Configuring a specific host causes the configured
     * [LoadBalancingPolicy]{@link module:policies/loadBalancing~LoadBalancingPolicy} to be completely bypassed.
     * However, if the load balancing policy dictates that the host is at a
     * [distance of ignored]{@link module:types~distance} or there is no active connectivity to the host, the request will
     * fail with a [NoHostAvailableError]{@link module:errors~NoHostAvailableError}.
     */
    host?: Host;
    /**
     * Defines whether the query can be applied multiple times without changing the result
     * beyond the initial application.
     *
     * The query execution idempotence can be used at [RetryPolicy]{@link module:policies/retry~RetryPolicy} level to
     * determine if an statement can be retried in case of request error or write timeout.
     *
     * Default: `false`.
     *
     * [TODO: Add support for this field]
     */
    isIdempotent?: boolean;
    /**
     * Specifies the keyspace for the query. It is used for the following:
     *
     * 1. To indicate what keyspace the statement is applicable to (protocol V5+ only).  This is useful when the
     * query does not provide an explicit keyspace and you want to override the current {@link Client#keyspace}.
     * 2. For query routing when the query operates on a different keyspace than the current {@link Client#keyspace}.
     *
     * [TODO: Add support for this field]
     */
    keyspace?: string;
    /**
     * Determines if the batch should be written to the batchlog. Only valid for
     * [Client#batch()]{@link Client#batch}, it will be ignored by other methods. Default: true.
     */
    logged?: boolean;
    /**
     * Determines if its a counter batch. Only valid for
     * [Client#batch()]{@link Client#batch}, it will be ignored by other methods. Default: false.
     */
    counter?: boolean;
    /** Determines if the query should be paged. Default: true. */
    paged?: boolean;
    /**
     * Buffer or string token representing the paging state.
     *
     * Useful for manual paging, if provided, the query will be executed starting from a given paging state.
     * [TODO: Add support for this field]
     */
    pageState?: Buffer | string;
    /**
     * Determines if the query must be executed as a prepared statement.
     *
     * When `true`, the driver prepares the statement on all hosts once.
     * It caches the prepared statement and reuses it in later calls.
     *
     * When `false`, a statement with bound values is still prepared,
     * but only on the connection that executes it. The driver does not cache it.
     * This is lighter for a statement that you execute once.
     * For a statement that you execute many times, use `true`.
     */
    prepare?: boolean;
    /** Per-attempt read timeout is unsupported. Use `requestTimeout`. */
    readTimeout?: number;
    /**
     * Overrides the execution profile and client request deadline in milliseconds.
     * Retries and speculative attempts share the deadline; each page gets a fresh
     * deadline. Connection setup, preparation, and post-response work are outside
     * it. `0` disables the deadline. Range: `0` through `2147483647`.
     */
    requestTimeout?: number;
    /**
     * Retry policy for the query.
     *
     * This property can be used to specify a different [retry policy]{@link module:policies/retry} to the one specified
     * in the {@link ClientOptions}.policies.
     * [TODO: Add support for this field]
     */
    retry?: RetryPolicy;
    /**
     * Index of the parameters that are part of the partition key to determine
     * the routing.
     * [TODO: Add support for this field]
     */
    routingIndexes?: Array<any>;
    /**
     * Partition key(s) to determine which coordinator should be used for the query.
     * [TODO: Add support for this field]
     */
    routingKey?: Buffer | Array<any>;
    /**
     * Array of the parameters names that are part of the partition key to determine the
     * routing. Only valid for non-prepared requests, it's recommended that you use the prepare flag instead.
     * [TODO: Add support for this field]
     */
    routingNames?: Array<any>;
    /**
     * Serial consistency is the consistency level for the serial phase of
     * conditional updates.
     * This option will be ignored for anything else that a conditional update/insert.
     * [TODO: Add support for this field]
     */
    serialConsistency?: number;
    /**
     * The default timestamp for the query in microseconds from the unix epoch
     * (00:00:00, January 1st, 1970).
     *
     * If provided, this will replace the server side assigned timestamp as default timestamp.
     *
     * Use [generateTimestamp()]{@link module:types~generateTimestamp} utility method to generate a valid timestamp
     * based on a Date and microseconds parts.
     */
    timestamp?: number | Long;
    /**
     * Enable query tracing for the execution. Use query tracing to diagnose performance
     * problems related to query executions. Default: false.
     *
     * To retrieve trace, you can call [Metadata.getTrace()]{@link module:metadata~Metadata#getTrace} method.
     */
    traceQuery?: boolean;
}

/**
 * The query options in the form that the Rust execution calls take them:
 * as positional arguments, in this order.
 * @internal
 * @ignore
 */
export type RustQueryOptions = [
    consistency: number | undefined,
    fetchSize: number | undefined,
    isIdempotent: boolean | undefined,
    requestTimeout: number | undefined,
    serialConsistency: number | undefined,
    timestamp: bigint | undefined,
    traceQuery: boolean | undefined,
];

/**
 * Converts js query options into the arguments of the Rust execution calls.
 * @internal
 * @ignore
 */
export function queryOptionsIntoRustArgs(
    options: ExecutionOptions,
): RustQueryOptions {
    const requestTimeout = options.getRequestTimeout();
    validateRequestTimeout(requestTimeout, "requestTimeout");
    let timestamp: number | Long | bigint | undefined | null =
        options.getTimestamp();
    if (timestamp instanceof Long) timestamp = timestamp.toBigInt();
    else if (timestamp) timestamp = BigInt(timestamp);

    return [
        options.getConsistency(),
        options.getFetchSize(),
        options.isIdempotent(),
        requestTimeout,
        options.getSerialConsistency(),
        timestamp as bigint | undefined,
        options.isQueryTracing(),
    ];
}

/**
 * Converts the `counter` and `logged` batch options into the batch kind argument
 * of the Rust batch calls. `counter` takes precedence over `logged`.
 * @internal
 * @ignore
 */
export function batchKindIntoRustArg(
    options: ExecutionOptions,
): rust.BatchKind {
    if (options.isBatchCounter()) {
        return rust.BatchKind.Counter;
    }
    // Only an explicit `false` disables the batchlog, as in the mapper.
    return options.isBatchLogged() === false
        ? rust.BatchKind.Unlogged
        : rust.BatchKind.Logged;
}
