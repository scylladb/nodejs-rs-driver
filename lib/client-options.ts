"use strict";

import util = require("util");
import policies = require("./policies");
import types = require("./types");
import utils = require("./utils");
import tracker = require("./tracker");
import metrics = require("./metrics");
import auth = require("./auth");
import {
    rejectUnsupportedReadTimeout,
    throwNotSupported,
    validateRequestTimeout,
} from "./new-utils";
import errors = require("./errors");
import rust = require("../index");
import {
    AddressTranslator,
    MappingAddressTranslator,
} from "./policies/address-resolution";
import { ExecutionProfile } from "./execution-profile";
import {
    DEFAULT_MAX_RETAINED_FRAME_SIZE,
    INITIAL_FRAME_SIZE,
} from "./growable-buffer";
import type { QueryOptions } from "./query-options";
import type { SecureVersion } from "tls";

/** A single client routes proxy the driver should read `system.client_routes` for. */
export interface ClientRoutesProxy {
    /**
     * The ScyllaDB Cloud connection id, used to filter the rows of
     * `system.client_routes` that apply to this proxy.
     */
    connectionId: string;
    /**
     * Overrides the hostname read from `system.client_routes` for this
     * connection id. Useful for testing and for some cloud architectures.
     */
    hostnameOverride?: string;
}

/**
 * Client options.
 *
 * While the driver provides lots of extensibility points and configurability, few client options are required.
 *
 * Default values for all settings are designed to be suitable for the majority of use cases, you should avoid
 * fine tuning it when not needed.
 *
 * See [Client constructor]{@link Client} documentation for recommended options.
 */
export interface ClientOptions {
    /**
     * Array of addresses or host names of the nodes to add as contact points.
     *
     * Contact points are addresses of Cassandra nodes that the driver uses to discover the cluster topology.
     *
     * Only one contact point is required (the driver will retrieve the address of the other nodes automatically),
     * but it is usually a good idea to provide more than one contact point, because if that single contact point is
     * unavailable, the driver will not be able to initialize correctly.
     *
     * A contact point may carry its own port, as `ipAddress:port` or `[ipv6Address]:port`. That port takes precedence
     * over `protocolOptions.port`.
     */
    contactPoints?: Array<string>;
    /**
     * Client routes configuration, for connecting through proxied setups
     * such as AWS PrivateLink or GCP Private Service Connect.
     *
     * Mutually exclusive with `policies.addressResolution` and, for now, with `sslOptions`.
     */
    clientRoutes?: {
        /**
         * The proxies to read routes for. At least one is required.
         */
        proxies: Array<ClientRoutesProxy>;
    };
    /**
     * The session-level data center preference for coordinator selection. It must be a non-empty string.
     * See the [load-balancing guide](https://github.com/scylladb/nodejs-rs-driver/blob/main/docs/source/policies/load-balancing.md)
     * for precedence, failover, and validation rules.
     */
    localDataCenter?: string;
    /**
     * The logged keyspace for all the connections created within the {@link Client} instance.
     */
    keyspace?: string;
    /**
     * An object containing the username and password for plain-text authentication.
     * It configures the authentication provider to be used against Apache Cassandra's PasswordAuthenticator or DSE's
     * DseAuthenticator, when default auth scheme is plain-text.
     *
     * Note that you should configure either `credentials` or `authProvider` to connect to an
     * auth-enabled cluster, but not both.
     */
    credentials?: {
        /**
         * The username to use for plain-text authentication.
         */
        username: string;
        /**
         * The password to use for plain-text authentication.
         */
        password: string;
    };
    /**
     * A unique identifier assigned to a {@link Client} object, that will be communicated to the
     * server to identify the client instance created with this options. When not defined, the driver will
     * generate a random identifier.
     */
    id?: types.Uuid | string;
    /**
     * An optional setting identifying the name of the application using
     * the {@link Client} instance.
     *
     * This value is passed to database and is useful as metadata for describing a client connection on the server side.
     */
    applicationName?: string;
    /**
     * An optional setting identifying the version of the application using
     * the {@link Client} instance.
     *
     * This value is passed to database and is useful as metadata for describing a client connection on the server side.
     */
    applicationVersion?: string;
    /**
     * Whether the control connection reports the configuration visible to the native Rust session in the
     * `DRIVER_CONFIG` startup option. The report's `query.defaults` entries contain native Rust defaults. They
     * may differ from the Node.js query defaults and execution-profile overrides applied to individual statements.
     * ScyllaDB servers with a `system.clients.client_options` column (available since ScyllaDB 2026.1) expose
     * the JSON report on the node hosting the control connection. Set this to `false` when the native session
     * configuration must not be disclosed to the cluster. This does not disable the opaque `SESSION_ID`
     * startup option. Default: `true`.
     */
    driverConfigReportingEnabled?: boolean;
    /**
     * The default window size in milliseconds used to debounce node list and schema
     * refresh metadata requests. Default: 1000.
     * [TODO: Add support for this field]
     */
    refreshSchemaDelay?: number;
    /**
     * Determines if the driver should prepare queries on all hosts in the cluster.
     * Default: `true`.
     * [TODO: Add support for this field]
     */
    prepareOnAllHosts?: boolean;
    /**
     * Determines if the driver should re-prepare all cached prepared queries on a
     * host when it marks it back up.
     * Default: `true`.
     * [TODO: Add support for this field]
     */
    rePrepareOnUp?: boolean;
    /**
     * Determines the maximum amount of different prepared queries before evicting items
     * from the internal cache. Reaching a high threshold hints that the queries are not being reused, like when
     * hard-coding parameter values inside the queries.
     * Default: `512`.
     */
    maxPrepared?: number | null;
    policies?: {
        /**
         * The load balancing policy instance to be used to determine
         * the coordinator per query.
         */
        loadBalancing?: policies.loadBalancing.LoadBalancingPolicy;
        /**
         * The retry policy.
         */
        retry?: policies.retry.RetryPolicy;
        /**
         * The reconnection policy to be used.
         * [TODO: Add support for this field]
         */
        reconnection?: policies.reconnection.ReconnectionPolicy;
        /**
         * The address resolution policy.
         * [TODO: Add support for this field]
         */
        addressResolution?: policies.addressResolution.AddressTranslator;
        /**
         * The `SpeculativeExecutionPolicy`
         * instance to be used to determine if the client should send speculative queries when the selected host takes more
         * time than expected.
         *
         * Default: `[NoSpeculativeExecutionPolicy]{@link
         * module:policies/speculativeExecution~NoSpeculativeExecutionPolicy}`
         *
         * [TODO: Add support for this field]
         */
        speculativeExecution?: policies.speculativeExecution.SpeculativeExecutionPolicy;
        /**
         * The client-side
         * [query timestamp generator]{@link module:policies/timestampGeneration~TimestampGenerator}.
         *
         * Default: `[MonotonicTimestampGenerator]{@link module:policies/timestampGeneration~MonotonicTimestampGenerator}`
         *
         * Use `null` to disable client-side timestamp generation.
         *
         * [TODO: Add support for this field]
         */
        timestampGeneration?: policies.timestampGeneration.TimestampGenerator | null;
    };
    /**
     * Default options for all queries.
     * [TODO: Add support for this field]
     */
    queryOptions?: QueryOptions;
    /**
     * Pooling options.
     * [TODO: Add support for this field]
     */
    pooling?: {
        /**
         * The amount of idle time in milliseconds that has to pass before the
         * driver issues a request on an active connection to avoid idle time disconnections. Default: 30000.
         * [TODO: Add support for this field]
         */
        heartBeatInterval?: number;
        /**
         * Associative array containing amount of connections per host
         * distance.
         * [TODO: Add support for this field]
         */
        coreConnectionsPerHost?: { [key: string]: any };
        /**
         * The maximum number of requests per connection. Default: 2048.
         * [TODO: Add support for this field]
         */
        maxRequestsPerConnection?: number;
        /**
         * Determines if all connections to hosts in the local datacenter must be opened on
         * connect. Default: true.
         * [TODO: Add support for this field]
         */
        warmup?: boolean;
    };
    protocolOptions?: {
        /**
         * The port to use to connect to the Cassandra host. It applies to every
         * contact point that does not carry its own `ipAddress:port` suffix. If not set through this method, the default port
         * (9042) will be used instead.
         */
        port?: number;
        /**
         * The maximum time in seconds to wait for schema
         * agreement between nodes before returning from a DDL query. Default: 10.
         */
        maxSchemaAgreementWaitSeconds?: number;
        /**
         * Compression algorithm used for the frames exchanged with the nodes.
         * Supported values are `"lz4"` and `"snappy"`. When omitted, no compression is used.
         * If a node does not support the selected algorithm, the driver logs a warning and
         * falls back to no compression for connections to that node.
         */
        compression?: "lz4" | "snappy";
        /**
         * Determines whether the driver automatically waits
         * for schema agreement after a DDL statement, retrying for up to `maxSchemaAgreementWaitSeconds`. When `false`, DDL
         * queries return as soon as the coordinator acknowledges them, without waiting for the rest of the cluster to
         * catch up. Default: true.
         */
        autoAwaitSchemaAgreement?: boolean;
        /**
         * Server-side timeout applied to schema
         * and topology metadata queries, appended to them as a ScyllaDB-only `USING TIMEOUT` clause so that a tight timeout
         * configured elsewhere cannot cause metadata fetches to fail on a large schema. Has no effect against a non-ScyllaDB
         * cluster. Default: 30.
         */
        metadataRequestServersideTimeoutSecs?: number;
        /**
         * Client-side timeout applied to each page
         * fetch of a metadata query, guarding against a node that stops responding without closing the connection. When not
         * set, it is derived as `metadataRequestServersideTimeoutSecs` + 1, or 30 if that is not set either. Setting it below
         * `metadataRequestServersideTimeoutSecs` is discouraged, as the driver would then abort the request before the
         * server can report its own, more informative timeout error.
         */
        metadataRequestClientsideTimeoutSecs?: number;
        /**
         * When set, it limits the maximum protocol version used to connect to
         * the nodes.
         * The driver supports only protocol v4. Thus, the only valid value is
         * `types.protocolVersion.v4`. Other values cause a `TypeError`.
         * [TODO: Add support for this field]
         */
        maxVersion?: number;
    };
    /**
     * [TODO: Add support for this field]
     */
    socketOptions?: {
        /**
         * Connection timeout in milliseconds. Default: 5000.
         * [TODO: Add support for this field]
         */
        connectTimeout?: number;
        /**
         * Determines the amount of requests that simultaneously
         * have to timeout before closing the connection. Default: 64.
         * [TODO: Add support for this field]
         */
        defunctReadTimeoutThreshold?: number;
        /**
         * Whether to enable TCP keep-alive on the socket. Default: true.
         * [TODO: Add support for this field]
         */
        keepAlive?: boolean;
        /**
         * TCP keep-alive delay in milliseconds. Default: 0.
         * [TODO: Add support for this field]
         */
        keepAliveDelay?: number;
        /**
         * Per-attempt read timeout is unsupported. The legacy default
         * value of `12000` is accepted but has no effect. Use `requestTimeout` instead.
         */
        readTimeout?: number;
        /**
         * When set to true, it disables the Nagle algorithm. Default: true.
         * [TODO: Add support for this field]
         */
        tcpNoDelay?: boolean;
        /**
         * Buffer length in bytes use by the write queue before flushing
         * the frames. Default: 8000.
         * [TODO: Add support for this field]
         */
        coalescingThreshold?: number;
    };
    /**
     * Client-side deadline in milliseconds for each native statement or batch request.
     * Retries and speculative attempts share this deadline. Each page gets a fresh
     * deadline. Connection setup, preparation, and post-response work are outside it.
     * `0` disables the deadline; when omitted, the Rust driver's default applies.
     */
    requestTimeout?: number;
    /**
     * Provider to be used to authenticate to an auth-enabled cluster.
     * [TODO: Add support for this field]
     */
    authProvider?: auth.AuthProvider | null;
    /**
     * The instance of RequestTracker used to monitor or log requests executed
     * with this instance.
     * [TODO: Add support for this field]
     */
    requestTracker?: tracker.RequestTracker | null;
    /**
     * Client-to-node ssl options. When set the driver will use the secure layer.
     * You can specify cert, ca, ... options named after the Node.js `tls.connect()` options.
     *
     * The Rust driver makes each TLS connection with OpenSSL, not with the Node.js `tls` module.
     * So some default values differ from Node.js `tls.connect()`: see {@link SslOptions}.
     * [TODO: For now, only limited subset of ssl options is supported]
     */
    sslOptions?: SslOptions;
    /**
     * Encoding options.
     */
    encoding?: {
        /**
         * Map constructor to use for Cassandra map<k,v> type encoding and decoding.
         * If not set, it will default to Javascript Object with map keys as property names.
         */
        map?: Function;
        /**
         * Set constructor to use for Cassandra set<k> type encoding and decoding.
         * If not set, it will default to Javascript Array.
         */
        set?: Function;
        /**
         * Determines if values of buffer-based types are copied out of the result page.
         * These types are: blob, uuid, timeuuid, inet, and custom types without a decoder.
         *
         * The Rust driver owns the result page and keeps the page until the page is fully
         * consumed. JavaScript must not write to memory that Rust can read. Yet, deserialized
         * JavaScript Buffers that are handed to the user remain writable.
         * Thus, one of the two sides always gets a copy:
         *
         * ```
         * copyBuffer: true (default)
         *
         *   Rust page (shared, read-only)   [ hdr | blob A | uuid B | ... ]
         *          | zero-copy view                 |        |
         *          v                                | copy   | copy
         *   decoder reads the page                  v        v
         *                                   row.a: Buffer  row.b: Uuid
         *                                   (owns a small copy of each value)
         *   The page view is freed after decoding. Rust frees the page later.
         *
         * copyBuffer: false
         *
         *   Rust page                       [ hdr | blob A | uuid B | ... ]
         *          | full page copy
         *          v
         *   JS page copy                    [ hdr | blob A | uuid B | ... ]
         *                                            ^        ^
         *                                            | slice  | slice
         *                                   row.a: Buffer  row.b: Uuid
         *   Each value refers to the JS page copy.
         *   The full page copy stays in memory while one value refers to it.
         * ```
         *
         * Setting it to `false` does not decrease the number of copied bytes.
         * It copies the full page, and not only the values of buffer-based types.
         * It can also keep a full page in memory for one small value.
         *
         * Default: true.
         *
         * @deprecated The value `false` does not decrease memory or copy overhead in this driver.
         * Do not set this option. The driver can remove it in a future major version.
         */
        copyBuffer?: boolean;
        /**
         * Valid for Cassandra 2.2 and above. Determines that, if a parameter
         * is set to `undefined` it should be encoded as `unset`.
         *
         * By default, ECMAScript `undefined` is encoded as `null` in the driver. Cassandra 2.2
         * introduced the concept of unset.
         * At driver level, you can set a parameter to unset using the field `types.unset`. Setting this flag to
         * true allows you to use ECMAScript undefined as Cassandra `unset`.
         *
         * Default: true.
         */
        useUndefinedAsUnset?: boolean;
        /**
         * Use [BigInt type](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/BigInt)
         * to represent CQL bigint and counter data types. Defaults to true.
         */
        useBigIntAsLong?: boolean;
        /**
         * Use [BigInt type](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/BigInt)
         * to represent CQL varint data type. Defaults to true.
         *
         * Note, that using Integer as Varint (`useBigIntAsVarint == false`) is deprecated.
         */
        useBigIntAsVarint?: boolean;
        /**
         * The largest buffer, in bytes, that the driver keeps to encode the params of requests.
         *
         * The driver encodes the params of each request into one buffer.
         * A batch puts the params of all its statements into one buffer.
         * The buffer grows when the params need more room, and the driver keeps it
         * for the next request, up to this size.
         *
         * When the params of a request need more than this size, the driver allocates
         * a larger buffer for this request only. After the request, it frees that buffer,
         * and starts again with a buffer of 4 KiB. So each such request allocates new memory.
         * If such requests are frequent, this costs time and garbage collection.
         * The driver logs a warning the first time this occurs for each {@link Client}.
         *
         * Set this option to at least the size of the params of your frequent large requests.
         * The size of the params is approximately:
         * - the size of each encoded value, for example 4 bytes for an `int`, or the length of a blob,
         * - plus 4 bytes for each value,
         * - plus 2 bytes for each statement.
         *
         * This option does not limit the size of the params: larger requests still work.
         * Each {@link Client} keeps one such buffer. The buffer grows when a request needs more room,
         * but it does not shrink after that. `client.metadata.newToken()` writes the partition key
         * into the same buffer, so a large key can also make it grow.
         * In other words, each {@link Client} can keep up to this many bytes.
         *
         * For example, for rows with a blob of up to 200 KiB:
         *
         * ```javascript
         * const client = new Client({
         *     contactPoints: ["127.0.0.1"],
         *     encoding: { maxRetainedParamsBufferSize: 256 * 1024 },
         * });
         * ```
         *
         * It must be an integer from 4096 to 2147483647. Default: 65536 (64 KiB).
         *
         * See [Large params](https://github.com/scylladb/nodejs-rs-driver/blob/main/docs/source/statements/parameterized-queries.md#large-params).
         */
        maxRetainedParamsBufferSize?: number;
    };
    /**
     * The minimum severity of log events emitted by the driver.
     *
     * **WARNING:** While you can configure different log levels for different clients, each client will receive
     * log messages from all clients at the specified severity.
     *
     * Valid values are defined in the {@link module:types~logLevels} enum.
     * We recommend using the enum values (e.g. `types.logLevels.info`) rather than raw strings.
     *
     * When set to a value other than `'off'`, additional driver log messages (connection events, query routing,
     * retries, etc.) will be emitted as `'log'` events on the {@link Client} instance.
     *
     * When not set, events at `warning` level and above are captured. Set to `'off'` to disable logging.
     */
    logLevel?: types.logLevels | `${types.logLevels}`;
    /**
     * The array of [execution profiles]{@link ExecutionProfile}.
     */
    profiles?: Array<ExecutionProfile>;
    /**
     * Function to be used to create a `Promise` from a
     * callback-style function.
     *
     * Promise libraries often provide different methods to create a promise. For example, you can use Bluebird's
     * `Promise.fromCallback()` method.
     *
     * By default, the driver will use the
     * [Promise constructor]{@link https://developer.mozilla.org/en/docs/Web/JavaScript/Reference/Global_Objects/Promise}.
     *
     * [TODO: Add support for this field]
     */
    promiseFactory?: Function;

    /**
     * The [ClientMetrics]{@link module:metrics~ClientMetrics} instance used to expose measurements of the driver's
     * internal behavior.
     */
    metrics?: metrics.ClientMetrics;

    /**
     * Internal hook the {@link Client} installs so that the driver can emit its `log` events.
     * @internal
     * @ignore
     */
    logEmitter?: Function;

    /**
     * @internal
     * @ignore
     */
    sni?: any;

    /**
     * Not supported by this driver; providing it raises an error.
     */
    cloud?: any;

    /**
     * Not supported by this driver; providing it raises an error.
     */
    monitorReporting?: any;
}

/**
 * SSL/TLS options for secure connections.
 * Based on Node.js tls.ConnectionOptions which extends SecureContextOptions and CommonConnectionOptions.
 * @hideconstructor
 */
class SslOptions {
    // All of the comments are copied from Node.js docs for tls version of this class
    // See: https://github.com/DefinitelyTyped/DefinitelyTyped/blob/master/types/node/tls.d.ts

    /**
     * Optionally override the trusted CA certificates. When not provided,
     * uses OpenSSL defaults (which in most cases means system trusted certificates).
     * Setting this option replaces the default CA certificates, rather than adding to them.
     *
     * Corresponds to [SSL_CTX_set_cert_store](https://docs.openssl.org/master/man3/SSL_CTX_set_cert_store/)
     *
     * **Warning:** Behavior when this option is unset differs from Node.js defaults.
     */
    ca?: string | Buffer | Array<string | Buffer>;

    /**
     * Cert chains in PEM format. One cert chain should be provided per private key.
     * Each cert chain should consist of the PEM formatted certificate for a provided
     * private key, followed by the PEM formatted intermediate certificates (if any),
     * in order, and not including the root CA (the root CA must be pre-known to the peer,
     * see ca). If the intermediate certificates are not provided, the peer will not be
     * able to validate the certificate, and the handshake will fail.
     *
     * Only a single cert chain is currently supported by the driver.
     *
     * Corresponds to [SSL_CTX_use_certificate](https://docs.openssl.org/master/man3/SSL_CTX_use_certificate/)
     * for the first certificate in the chain and
     * [SSL_CTX_add_extra_chain_cert](https://docs.openssl.org/master/man3/SSL_CTX_add_extra_chain_cert/)
     * for the subsequent certificates in the chain.
     */
    cert?: string | Buffer;

    /**
     * Colon-separated list of supported signature algorithms.
     * The list can contain digest algorithms (SHA256, MD5 etc.),
     * public key algorithms (RSA-PSS, ECDSA etc.), combination of both (e.g 'RSA+SHA384')
     * or TLS v1.3 scheme names (e.g. rsa_pss_pss_sha512).
     *
     * Corresponds to [SSL_CTX_set1_sigalgs](https://docs.openssl.org/master/man3/SSL_CTX_set1_sigalgs/)
     */
    sigalgs?: string;

    /**
     * Cipher suite specification, replacing the default.
     * For more information, see modifying the default cipher suite.
     * Permitted ciphers can be obtained via tls.getCiphers().
     * Cipher names must be uppercased in order for OpenSSL to accept them.
     *
     * Corresponds to [SSL_set_ciphersuites](https://docs.openssl.org/master/man3/SSL_CTX_set_cipher_list/) for ciphers with `TLS_` prefix [SSL_CTX_set_cipher_list](https://docs.openssl.org/master/man3/SSL_CTX_set_cipher_list/) for remaining ciphers.
     */
    ciphers?: string;

    /**
     * A string describing a named curve or a colon separated list of curve
     * NIDs or names, for example P-521:P-384:P-256, to use for ECDH key
     * agreement. Set to auto to select the curve automatically. Use
     * crypto.getCurves() to obtain a list of available curve names. On
     * recent releases, openssl ecparam -list_curves will also display the
     * name and description of each available elliptic curve.
     *
     * **Default:** the default group list of OpenSSL. A change of
     * `tls.DEFAULT_ECDH_CURVE` has no effect.
     *
     * corresponds to [SSL_CTX_set1_curves](https://docs.openssl.org/master/man3/SSL_CTX_set1_curves/)
     */
    ecdhCurve?: string;

    /**
     * Attempt to use the server's cipher suite preferences instead of the client's.
     * When true, causes SSL_OP_CIPHER_SERVER_PREFERENCE to be set in secureOptions.
     */
    honorCipherOrder?: boolean;

    /**
     * Private keys in PEM format. PEM allows the option of private keys being encrypted.
     * Encrypted keys will be decrypted with options.passphrase.
     *
     * Only a single cert chain, and as a result a single private key
     * is currently supported by the driver.
     *
     * Corresponds to [SSL_CTX_use_PrivateKey](https://docs.openssl.org/master/man3/SSL_CTX_use_PrivateKey/)
     */
    key?: string | Buffer;

    /**
     * Optionally set the maximum TLS version to allow. One
     * of `'TLSv1.3'`, `'TLSv1.2'`, `'TLSv1.1'`, or `'TLSv1'`.
     *
     * **Default:** none. The driver sets no maximum, so OpenSSL and its system
     * configuration decide.
     *
     * **Warning:** In Node.js it was possible to modify default values using CLI options.
     * This is not possible here.
     */
    maxVersion?: SecureVersion;

    /**
     * Optionally set the minimum TLS version to allow. One
     * of `'TLSv1.3'`, `'TLSv1.2'`, `'TLSv1.1'`, or `'TLSv1'`. It is not recommended to use
     * less than TLSv1.2, but it may be required for interoperability.
     *
     * **Default:** none. The driver sets no minimum, so OpenSSL and its system
     * configuration decide.
     *
     * **Warning:** In Node.js it was possible to modify default values using CLI options.
     */
    minVersion?: SecureVersion;

    /**
     * Shared passphrase used for a single private key and/or a PFX.
     */
    passphrase?: string;

    /**
     * PFX or PKCS12 encoded private key and certificate chain.
     * pfx is an alternative to providing key and cert individually.
     * PFX is usually encrypted, if it is, passphrase will be used to decrypt it.
     *
     * Must be a `Buffer` with the bytes of the file, for example `fs.readFileSync(path)`.
     * A string throws a `TypeError`.
     *
     * Only a single cert chain is currently supported by the driver.
     *
     * This is equivalent to setting both `cert` and `key` fields
     */
    pfx?: Buffer;

    /**
     * Optionally affect the OpenSSL protocol behavior, which is not usually necessary.
     *
     * **This should be used carefully if at all!**
     *
     * Value is a numeric bitmask of the SSL_OP_* options from OpenSSL Options.
     *
     * Corresponds to the options parameter in [SSL_CTX_set_options](https://docs.openssl.org/master/man3/SSL_CTX_set_options/)
     */
    secureOptions?: number;

    /**
     * If true, the driver verifies the certificate of each node against the trusted
     * CA certificates (see `ca`), and the connection fails when the check fails.
     * The certificate must also contain the IP address of the node in its subject
     * alternative names, because the driver connects to each node by its IP address.
     * This is the hostname verification of the driver: it compares the IP address,
     * not a DNS name.
     * If false, the driver does not verify the certificate.
     *
     * Corresponds to [SSL_CTX_set_verify](https://docs.openssl.org/master/man3/SSL_CTX_set_verify/)
     * @default true
     */
    rejectUnauthorized?: boolean;
}

/** Default core connections per host, for each host distance */
const defaultCoreConnectionsPerHost: { [distance: number]: number } = {
    [types.distance.local]: 1,
    [types.distance.remote]: 1,
    [types.distance.ignored]: 0,
};

/** Default maxRequestsPerConnection value */
const defaultMaxRequestsPerConnection = 2048;

const continuousPageUnitBytes = "bytes";
const continuousPageDefaultSize = 5000;
const continuousPageDefaultHighWaterMark = 10000;

function defaultOptions(): ClientOptions {
    return {
        policies: {
            addressResolution: policies.defaultAddressTranslator(),
            loadBalancing: policies.defaultLoadBalancingPolicy(),
            reconnection: policies.defaultReconnectionPolicy(),
            retry: policies.defaultRetryPolicy(),
            speculativeExecution: policies.defaultSpeculativeExecutionPolicy(),
            timestampGeneration: policies.defaultTimestampGenerator(),
        },
        queryOptions: {
            fetchSize: 5000,
            prepare: false,
            captureStackTrace: false,
            paged: true,
        },
        protocolOptions: {
            port: 9042,
            maxSchemaAgreementWaitSeconds: 10,
            autoAwaitSchemaAgreement: true,
            maxVersion: 0,
        },
        pooling: {
            heartBeatInterval: 30000,
            warmup: true,
        },
        socketOptions: {
            connectTimeout: 5000,
            defunctReadTimeoutThreshold: 64,
            keepAlive: true,
            keepAliveDelay: 0,
            readTimeout: 12000,
            tcpNoDelay: true,
            coalescingThreshold: 65536,
        },
        authProvider: null,
        driverConfigReportingEnabled: true,
        requestTracker: null,
        metrics: new metrics.DefaultMetrics(),
        maxPrepared: null, // Default is 512, defined in the client prepared cache
        refreshSchemaDelay: 1000,
        prepareOnAllHosts: true,
        rePrepareOnUp: true,
        encoding: {
            copyBuffer: true,
            useUndefinedAsUnset: true,
            useBigIntAsLong: true,
            useBigIntAsVarint: true,
            maxRetainedParamsBufferSize: DEFAULT_MAX_RETAINED_FRAME_SIZE,
        },
        logLevel: types.logLevels.warning,
    };
}

/**
 * Extends and validates the user options
 * @param baseOptions The source object instance that will be overridden
 */
function extend(baseOptions?: any, userOptions?: any): ClientOptions {
    if (arguments.length === 1) {
        userOptions = arguments[0];
        baseOptions = {};
    }
    const options = utils.deepExtend(
        baseOptions,
        defaultOptions(),
        userOptions,
    );

    if (
        !Array.isArray(options.contactPoints) ||
        options.contactPoints.length === 0
    ) {
        throw new TypeError("Contacts points are not defined.");
    }

    for (let i = 0; i < options.contactPoints.length; i++) {
        const hostName = options.contactPoints[i];
        if (!hostName) {
            throw new TypeError(
                util.format(
                    "Contact point %s (%s) is not a valid host name, " +
                        "the following values are valid contact points: ipAddress, hostName or ipAddress:port",
                    i,
                    hostName,
                ),
            );
        }
    }

    if (
        options.localDataCenter !== undefined &&
        (typeof options.localDataCenter !== "string" ||
            options.localDataCenter.length === 0)
    ) {
        throw new TypeError("localDataCenter must be a non-empty string");
    }

    options.sni = undefined;

    if (!options.logEmitter) {
        options.logEmitter = function () {};
    }
    if (!options.queryOptions) {
        throw new TypeError("queryOptions not defined in options");
    }
    rejectUnsupportedReadTimeout(
        options.queryOptions.readTimeout,
        "queryOptions.readTimeout",
        false,
    );
    validateRequestTimeout(options.requestTimeout, "requestTimeout");

    if (
        options.requestTracker !== null &&
        !(options.requestTracker instanceof (tracker as any).RequestTracker)
    ) {
        throw new TypeError(
            "requestTracker must be an instance of RequestTracker",
        );
    }

    if (!(options.metrics instanceof (metrics as any).ClientMetrics)) {
        throw new TypeError("metrics must be an instance of ClientMetrics");
    }

    validatePoliciesOptions(options.policies);

    validateProtocolOptions(options.protocolOptions);

    validateSocketOptions(options.socketOptions);

    validateAuthenticationOptions(options);

    options.encoding = options.encoding || {};

    validateEncodingOptions(options.encoding);

    validateLogLevel(options.logLevel);

    if (options.profiles && !Array.isArray(options.profiles)) {
        throw new TypeError(
            "profiles must be an Array of ExecutionProfile instances",
        );
    }

    validateApplicationInfo(options);

    if (
        options.maxPrepared !== null &&
        options.maxPrepared !== undefined &&
        (!Number.isInteger(options.maxPrepared) ||
            options.maxPrepared < 0 ||
            options.maxPrepared > 0xffffffff)
    ) {
        throw new TypeError(
            "maxPrepared must be an integer from 0 to 4294967295",
        );
    }

    if (options.driverConfigReportingEnabled === undefined) {
        options.driverConfigReportingEnabled = true;
    } else if (typeof options.driverConfigReportingEnabled !== "boolean") {
        throw new TypeError(
            "driverConfigReportingEnabled must be a boolean value",
        );
    }

    return options;
}

/**
 * Validates the policies from the client options.
 * @private
 */
function validatePoliciesOptions(
    policiesOptions: ClientOptions["policies"],
): void {
    if (!policiesOptions) {
        throw new TypeError("policies not defined in options");
    }
    if (
        !(
            policiesOptions.loadBalancing instanceof
            policies.loadBalancing.LoadBalancingPolicy
        )
    ) {
        throw new TypeError(
            "Load balancing policy must be an instance of LoadBalancingPolicy",
        );
    }
    if (
        !(
            policiesOptions.reconnection instanceof
            policies.reconnection.ReconnectionPolicy
        )
    ) {
        throw new TypeError(
            "Reconnection policy must be an instance of ReconnectionPolicy",
        );
    }
    if (!(policiesOptions.retry instanceof policies.retry.RetryPolicy)) {
        throw new TypeError("Retry policy must be an instance of RetryPolicy");
    }
    if (
        !(
            policiesOptions.addressResolution instanceof
            policies.addressResolution.AddressTranslator
        )
    ) {
        throw new TypeError(
            "Address resolution policy must be an instance of AddressTranslator",
        );
    }
    if (
        policiesOptions.timestampGeneration !== null &&
        !(
            policiesOptions.timestampGeneration instanceof
            policies.timestampGeneration.TimestampGenerator
        )
    ) {
        throw new TypeError(
            "Timestamp generation policy must be an instance of TimestampGenerator",
        );
    }
}

/**
 * Validates the protocol options.
 * @private
 */
function validateProtocolOptions(
    protocolOptions: ClientOptions["protocolOptions"],
): void {
    if (!protocolOptions) {
        throw new TypeError("protocolOptions not defined in options");
    }
    const port = protocolOptions.port;
    if (
        port !== undefined &&
        (!Number.isSafeInteger(port) || port < 1 || port > 65535)
    ) {
        throw new TypeError(
            "protocolOptions.port must be an integer between 1 and 65535",
        );
    }
    const version = protocolOptions.maxVersion;
    if (
        version &&
        (typeof version !== "number" ||
            !types.protocolVersion.isSupported(version))
    ) {
        throw new TypeError(
            util.format(
                "protocolOptions.maxVersion provided (%s) is invalid",
                version,
            ),
        );
    }
    const schemaAgreementWait = protocolOptions.maxSchemaAgreementWaitSeconds;
    if (
        schemaAgreementWait !== undefined &&
        (!Number.isSafeInteger(schemaAgreementWait) ||
            schemaAgreementWait < 0 ||
            schemaAgreementWait > 0xffffffff)
    ) {
        throw new TypeError(
            "protocolOptions.maxSchemaAgreementWaitSeconds must be an integer between 0 and 4294967295",
        );
    }
    const compression = protocolOptions.compression;
    if (
        compression !== undefined &&
        compression !== "lz4" &&
        compression !== "snappy"
    ) {
        throw new TypeError(
            'protocolOptions.compression must be either "lz4" or "snappy"',
        );
    }
    const autoAwaitSchema = protocolOptions.autoAwaitSchemaAgreement;
    if (autoAwaitSchema !== undefined && typeof autoAwaitSchema !== "boolean") {
        throw new TypeError(
            "protocolOptions.autoAwaitSchemaAgreement must be a boolean value",
        );
    }
    const metadataServersideTimeout =
        protocolOptions.metadataRequestServersideTimeoutSecs;
    if (
        metadataServersideTimeout !== undefined &&
        (!Number.isSafeInteger(metadataServersideTimeout) ||
            metadataServersideTimeout < 0 ||
            metadataServersideTimeout > 0xffffffff)
    ) {
        throw new TypeError(
            "protocolOptions.metadataRequestServersideTimeoutSecs must be an integer between 0 and 4294967295",
        );
    }
    const metadataClientsideTimeout =
        protocolOptions.metadataRequestClientsideTimeoutSecs;
    if (
        metadataClientsideTimeout !== undefined &&
        (!Number.isSafeInteger(metadataClientsideTimeout) ||
            metadataClientsideTimeout < 0 ||
            metadataClientsideTimeout > 0xffffffff)
    ) {
        throw new TypeError(
            "protocolOptions.metadataRequestClientsideTimeoutSecs must be an integer between 0 and 4294967295",
        );
    }
}

/**
 * Validates the socket options.
 * @private
 */
function validateSocketOptions(
    socketOptions: ClientOptions["socketOptions"],
): void {
    if (!socketOptions) {
        throw new TypeError("socketOptions not defined in options");
    }
    rejectUnsupportedReadTimeout(
        socketOptions.readTimeout,
        "socketOptions.readTimeout",
        true,
    );
    if (
        typeof socketOptions.coalescingThreshold !== "number" ||
        socketOptions.coalescingThreshold <= 0
    ) {
        throw new TypeError(
            "socketOptions.coalescingThreshold must be a positive Number",
        );
    }
}

/**
 * Validates authentication provider and credentials.
 * @private
 */
function validateAuthenticationOptions(options: ClientOptions): void {
    if (options.authProvider && options.credentials) {
        throw new TypeError(
            "options.credentials and options.authProvider cannot both be set",
        );
    }
    if (!options.authProvider) {
        const credentials = options.credentials;
        if (credentials) {
            if (
                typeof credentials.username !== "string" ||
                typeof credentials.password !== "string"
            ) {
                throw new TypeError(
                    "credentials username and password must be a string",
                );
            }
        } else {
            options.authProvider = new auth.NoAuthProvider();
        }
    } else if (!(options.authProvider instanceof auth.AuthProvider)) {
        throw new TypeError(
            "options.authProvider must be an instance of AuthProvider",
        );
    } else if (
        options.authProvider instanceof auth.PlainTextAuthProvider &&
        (typeof options.authProvider.username !== "string" ||
            typeof options.authProvider.password !== "string")
    ) {
        throw new TypeError(
            "PlainTextAuthProvider username and password must be a string",
        );
    }
}

/**
 * The largest value of the signed 4-byte body length in a CQL frame header.
 * The driver cannot send a larger frame, so a larger buffer cap has no use.
 */
const MAX_FRAME_LENGTH = 0x7fffffff;

/**
 * Validates the encoding options.
 * @private
 */
function validateEncodingOptions(
    encodingOptions: NonNullable<ClientOptions["encoding"]>,
): void {
    if (encodingOptions.map) {
        const mapConstructor = encodingOptions.map;
        if (
            typeof mapConstructor !== "function" ||
            typeof mapConstructor.prototype.forEach !== "function" ||
            typeof mapConstructor.prototype.set !== "function"
        ) {
            throw new TypeError("Map constructor not valid");
        }
    }

    if (encodingOptions.set) {
        const setConstructor = encodingOptions.set;
        if (
            typeof setConstructor !== "function" ||
            typeof setConstructor.prototype.forEach !== "function" ||
            typeof setConstructor.prototype.add !== "function"
        ) {
            throw new TypeError("Set constructor not valid");
        }
    }

    // The user can give `maxRetainedParamsBufferSize: undefined`, and `extend` keeps that value.
    // Set the default here, so the Client always has a number to pass on.
    const maxRetained = encodingOptions.maxRetainedParamsBufferSize;
    if (maxRetained === undefined) {
        encodingOptions.maxRetainedParamsBufferSize =
            DEFAULT_MAX_RETAINED_FRAME_SIZE;
    } else if (
        !Number.isSafeInteger(maxRetained) ||
        maxRetained < INITIAL_FRAME_SIZE ||
        maxRetained > MAX_FRAME_LENGTH
    ) {
        throw new TypeError(
            `encoding.maxRetainedParamsBufferSize must be an integer from ${INITIAL_FRAME_SIZE} to ${MAX_FRAME_LENGTH}`,
        );
    }
}

const validLogLevels: Array<string> = Object.values(types.logLevels);

/**
 * Validates the logLevel option.
 * @private
 */
function validateLogLevel(logLevel?: string): void {
    if (
        !(
            logLevel === undefined ||
            (typeof logLevel === "string" && validLogLevels.includes(logLevel))
        )
    ) {
        throw new TypeError(
            `logLevel must be one of ${validLogLevels.map((l) => `'${l}'`).join(", ")}`,
        );
    }
}

function validateApplicationInfo(options: ClientOptions): void {
    function validateString(key: "applicationName" | "applicationVersion") {
        const str = options[key];

        if (str !== null && str !== undefined && typeof str !== "string") {
            throw new TypeError(`${key} should be a String`);
        }
    }

    validateString("applicationName");
    validateString("applicationVersion");

    switch (true) {
        case options.id === null:
        case options.id === undefined:
        case options.id instanceof types.Uuid:
        case typeof options.id === "string":
            break;
        default:
            throw new TypeError("Client id must be either a Uuid or a string");
    }
}

/**
 * Normalizes a key that can be either a string or a buffer into a string.
 * @param name Name of the option being normalized, used for error messages
 */
function normalizeKey(value: string | Buffer, name: string): string {
    if (typeof value === "string") {
        return value;
    }
    if (Buffer.isBuffer(value)) {
        return value.toString("binary");
    }
    throw new TypeError(
        `Unexpected type for ${name}. Expected to be string or buffer, got ${typeof value}`,
    );
}

/**
 * According to the TS type definition, SecureVersion (the value we are handling here),
 * can be one of the following:
 * type SecureVersion = "TLSv1.3" | "TLSv1.2" | "TLSv1.1" | "TLSv1";
 */
function convertTlsVersion(value: SecureVersion): rust.TlsVersion {
    if (typeof value !== "string") {
        throw new TypeError("TLS version must be a string");
    }
    switch (value.toUpperCase()) {
        case "TLSV1":
            return rust.TlsVersion.Tlsv1;
        case "TLSV1.1":
            return rust.TlsVersion.Tlsv1_1;
        case "TLSV1.2":
            return rust.TlsVersion.Tlsv1_2;
        case "TLSV1.3":
            return rust.TlsVersion.Tlsv1_3;
        default:
            throw new TypeError(
                `Invalid TLS version: ${value}. Expected one of: TLSv1, TLSv1.1, TLSv1.2, TLSv1.3.`,
            );
    }
}

/**
 * A field is present when it is neither undefined nor null.
 * This is how the Rust layer decides that a field is set.
 */
function isPresent(value: unknown): boolean {
    return value !== undefined && value !== null;
}

/**
 * Normalizes SSL options to be passed to the Rust layer.
 * The SslOptions class can have values as multiple types,
 * while the Rust code expects a specific format.
 * We could do this at the napi layer by trying all accepted types
 * until we successfully convert it, but we can also convert it here.
 */
function normalizeSslOptions(
    sslOptions?: SslOptions,
): rust.SslOptions | undefined {
    if (!sslOptions) {
        return sslOptions;
    }

    // The object starts out holding what the user provided and is rewritten
    // field by field into what the Rust layer wants, so it holds both shapes
    // while the function runs.
    const normalized: any = { ...sslOptions };

    if (normalized.ca) {
        const caList = Array.isArray(normalized.ca)
            ? normalized.ca
            : [normalized.ca];
        normalized.ca = caList.map((entry: string | Buffer) =>
            normalizeKey(entry, "ca"),
        );
    }

    if (normalized.cert) {
        normalized.cert = normalizeKey(normalized.cert, "cert");
    }

    if (normalized.dhparam) {
        normalized.dhparam = normalizeKey(normalized.dhparam, "dhparam");
    }

    if (normalized.key) {
        normalized.key = normalizeKey(normalized.key, "key");
    }

    // A string cannot hold the bytes of a PFX: Node encodes it as UTF-8 before
    // parsing, so no string form of a DER file loads.
    // The Buffer goes to Rust unchanged. Turning it into a string would
    // re-encode every byte >= 0x80 as UTF-8.
    if (isPresent(normalized.pfx) && !Buffer.isBuffer(normalized.pfx)) {
        throw new TypeError(
            `Unexpected type for pfx. Expected to be a buffer, got ${typeof normalized.pfx}`,
        );
    }

    if (normalized.minVersion) {
        normalized.minVersion = convertTlsVersion(normalized.minVersion);
    }

    if (normalized.maxVersion) {
        normalized.maxVersion = convertTlsVersion(normalized.maxVersion);
    }

    if (normalized.secureOptions) {
        normalized.secureOptions = BigInt(normalized.secureOptions);
    }

    // "Present" means neither undefined nor null: this is how the Rust layer
    // decides that a field is set, so an empty value counts as set too.
    // The options require that the number of keys and certs match.
    // While we only support a single cert and key for now, we need check for situations
    // where only one of them is provided.
    const hasCert = isPresent(normalized.cert);
    const hasKey = isPresent(normalized.key);
    const hasPfx = isPresent(normalized.pfx);
    if (hasCert !== hasKey) {
        throw new errors.ArgumentError(
            "Both cert and key must be provided together in sslOptions.",
        );
    }

    // We can check only with cert, as we ensure cert is provided when and only when the key is provided.
    if (hasPfx && hasCert) {
        throw new errors.ArgumentError(
            "Only one of (pfx) or (cert with key) must be provided in sslOptions.",
        );
    }

    // An empty cert would leave the connection without a client certificate,
    // and an empty key would fail only at connect().
    if (hasCert && normalized.cert.length === 0) {
        throw new errors.ArgumentError("cert must not be empty in sslOptions.");
    }

    if (hasKey && normalized.key.length === 0) {
        throw new errors.ArgumentError("key must not be empty in sslOptions.");
    }

    if (hasPfx && normalized.pfx.length === 0) {
        throw new errors.ArgumentError("pfx must not be empty in sslOptions.");
    }

    return normalized;
}

/**
 * Sets the default options that depend on the metadata.
 */
function setMetadataDependent(client: any): void {
    if (client.options.queryOptions.consistency === undefined) {
        client.options.queryOptions.consistency = client.metadata.isDbaas()
            ? types.consistencies.localQuorum
            : types.consistencies.localOne;
    }

    client.options.pooling = utils.deepExtend(
        {},
        {
            coreConnectionsPerHost: defaultCoreConnectionsPerHost,
            maxRequestsPerConnection: defaultMaxRequestsPerConnection,
        },
        client.options.pooling,
    );
}

/**
 * Appends the port to a contact point that does not already specify one.
 * @param contactPoint ipAddress, hostName, ipAddress:port or [ipv6Address]:port
 * @private
 */
function withPort(contactPoint: string, port: number): string {
    if (contactPoint.startsWith("[")) {
        return /]:\d+$/.test(contactPoint)
            ? contactPoint
            : `${contactPoint}:${port}`;
    }
    if (/^[^:]+:\d+$/.test(contactPoint)) {
        return contactPoint;
    }
    // An unbracketed contact point holding a colon is a bare IPv6 address, which
    // needs brackets before a port can be appended to it.
    return contactPoint.includes(":")
        ? `[${contactPoint}]:${port}`
        : `${contactPoint}:${port}`;
}

/**
 * Create rust options using js Client options
 * @private
 */
function setRustOptions(options: ClientOptions): rust.SessionOptions {
    const rustOptions: rust.SessionOptions = Object();
    // `src/custom-types.d.ts` does not declare these five options, although
    // `src/session/config.rs` accepts them.
    const undeclared = rustOptions as any;
    const port = options.protocolOptions && options.protocolOptions.port;
    rustOptions.connectPoints =
        options.contactPoints && port
            ? options.contactPoints.map((contactPoint) =>
                  withPort(contactPoint, port),
              )
            : options.contactPoints;
    rustOptions.applicationName = options.applicationName;
    rustOptions.applicationVersion = options.applicationVersion;
    rustOptions.driverConfigReportingEnabled =
        options.driverConfigReportingEnabled;
    if (options.id instanceof types.Uuid) {
        options.id = options.id.toString();
    }
    rustOptions.clientId = options.id;
    rustOptions.keyspace = options.keyspace;
    rustOptions.localDataCenter = options.localDataCenter;
    // The validation guarantees that `credentials` and `authProvider` are not
    // both set. A `credentials` object or a `PlainTextAuthProvider` has a
    // username and a password. A `NoAuthProvider` has neither, and sends none.
    if (options.credentials) {
        rustOptions.credentialsUsername = options.credentials.username;
        rustOptions.credentialsPassword = options.credentials.password;
    } else if (options.authProvider) {
        if (options.authProvider instanceof auth.PlainTextAuthProvider) {
            rustOptions.credentialsUsername = options.authProvider.username;
            rustOptions.credentialsPassword = options.authProvider.password;
        } else if (!(options.authProvider instanceof auth.NoAuthProvider)) {
            throw new errors.ArgumentError(
                // TODO: Add support for other auth providers
                "Unsupported auth provider: " + options.authProvider,
            );
        }
    }

    if (options.policies) {
        if (options.policies.loadBalancing) {
            try {
                rustOptions.loadBalancingConfig =
                    options.policies.loadBalancing.getRustConfiguration();
            } catch (e) {
                // We will catch this error when:
                //  - The policy does not implement getRustConfiguration (someone provided policy that does not inherit from LoadBalancingPolicy)
                //  - The policy implements getRustConfiguration but throws "Currently this policy is not supported by the driver"
                //  - Some other obscure error, like node deciding it has a bad day and just wants to crash
                throw new Error(
                    `This load balancing policy (${options.policies.loadBalancing.constructor.name}) does not appear to be supported by the driver. Root cause: ${(e as Error).message}`,
                );
            }
        }
        if (options.policies.retry) {
            try {
                rustOptions.retryPolicy =
                    options.policies.retry.getRustConfiguration();
            } catch (e) {
                // Compared to load balancing policy, retry policies do not have "empty" base class. For this reason, we check there for derived classes,
                // to ensure that we do not accept custom policies, instead of treating them as a base class quietly causing unexpected behavior.
                throw new Error(
                    `This retry policy (${options.policies.retry.constructor.name}) does not appear to be supported by the driver. Root cause: ${(e as Error).message}`,
                );
            }
        }
        if (options.policies.addressResolution) {
            switch (options.policies.addressResolution.constructor) {
                case AddressTranslator:
                    // The default policy. This policy does not translate any address, so this is equivalent to not setting any address translator.
                    undeclared.addressTranslatorConfig = undefined;
                    break;
                case MappingAddressTranslator:
                    undeclared.addressTranslatorConfig = {
                        addressMapping: (
                            options.policies
                                .addressResolution as MappingAddressTranslator
                        ).getRustConfiguration(),
                    };
                    break;
                default:
                    throw new Error(
                        "Currently only MappingAddressTranslator is supported as address resolution policy",
                    );
            }
        }
    }

    if (options.clientRoutes) {
        rustOptions.clientRoutesConfig = {
            proxies: options.clientRoutes.proxies,
        };
    }

    if (options.sslOptions) {
        rustOptions.sslOptions = normalizeSslOptions(options.sslOptions);
    }

    if (options.protocolOptions) {
        if ((options.protocolOptions as any).noCompact !== undefined) {
            // This option was present in the DSx driver, but is no longer relevant.
            // We explicitly check for it to inform users using this options,
            // to avoid any confusion if the user code depends on this configuration.
            throwNotSupported("Protocol option noCompact");
        }
        if (
            options.protocolOptions.maxSchemaAgreementWaitSeconds !== undefined
        ) {
            undeclared.schemaAgreementTimeoutSecs =
                options.protocolOptions.maxSchemaAgreementWaitSeconds;
        }
        if (options.protocolOptions.compression !== undefined) {
            undeclared.compression =
                options.protocolOptions.compression === "lz4"
                    ? rust.CompressionKind.Lz4
                    : rust.CompressionKind.Snappy;
        }
        if (options.protocolOptions.autoAwaitSchemaAgreement !== undefined) {
            undeclared.autoAwaitSchemaAgreement =
                options.protocolOptions.autoAwaitSchemaAgreement;
        }
        if (
            options.protocolOptions.metadataRequestServersideTimeoutSecs !==
            undefined
        ) {
            undeclared.metadataRequestServersideTimeoutSecs =
                options.protocolOptions.metadataRequestServersideTimeoutSecs;
        }
        if (
            options.protocolOptions.metadataRequestClientsideTimeoutSecs !==
            undefined
        ) {
            undeclared.metadataRequestClientsideTimeoutSecs =
                options.protocolOptions.metadataRequestClientsideTimeoutSecs;
        }
    }

    // Same motivation as for protocol option noCompact.
    if (options.cloud !== undefined) {
        throwNotSupported("Cloud options");
    }
    if (options.monitorReporting !== undefined) {
        throwNotSupported("Monitor reporting options");
    }

    return rustOptions;
}

export {
    extend,
    setRustOptions,
    defaultOptions,
    defaultCoreConnectionsPerHost,
    defaultMaxRequestsPerConnection,
    setMetadataDependent,
    continuousPageUnitBytes,
    continuousPageDefaultSize,
    continuousPageDefaultHighWaterMark,
    SslOptions,
};
