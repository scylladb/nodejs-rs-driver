use std::collections::HashMap;
use std::fmt::Debug;
use std::sync::Arc;
use std::time::Duration;

use napi::bindgen_prelude::{BigInt, Buffer, FromNapiValue};
use openssl::pkcs12::Pkcs12;
use openssl::pkey::PKey;
use openssl::ssl::{
    SslConnector, SslMethod, SslOptions as OpenSslOptions, SslVerifyMode, SslVersion,
};
use openssl::x509::X509;
use openssl::x509::store::X509StoreBuilder;
use scylla::client::client_routes::{
    ClientRoutesConfig as ScyllaClientRoutesConfig, ClientRoutesProxy,
};
use scylla::client::execution_profile::ExecutionProfileBuilder;
use scylla::client::session::{OpenSsl010Config, Session};
use scylla::client::session_builder::{
    ClientRoutesSessionBuilder, GenericSessionBuilder, SessionBuilder,
    SessionBuilderKindSupportsKnownNodes,
};
use scylla::client::{Compression, SelfIdentity};
use scylla::policies::host_filter::AllowListHostFilter;
use scylla::policies::load_balancing::{self, LoadBalancingPolicy};
use scylla::policies::retry::{DefaultRetryPolicy, FallthroughRetryPolicy, RetryPolicy};

use crate::errors::{ConvertedError, ConvertedResult, make_js_error};
use crate::options;
use crate::types::type_helpers::SocketAddrWrapper;
use crate::utils::from_napi_obj::define_js_to_rust_convertible_object;
#[derive(Debug, PartialEq, Eq)]
#[napi]
pub enum TlsVersion {
    Tlsv1,
    Tlsv1_1,
    Tlsv1_2,
    Tlsv1_3,
}

/// The raw bytes of a PFX file, copied out of a JS `Buffer`.
///
/// `napi`'s `Buffer` implements neither `PartialEq` nor `Eq`, which `SslOptions` derives.
/// It has no `Debug` impl, so the key material cannot reach a log by accident.
#[derive(PartialEq, Eq)]
pub struct PfxBytes(pub Vec<u8>);

impl FromNapiValue for PfxBytes {
    /// # Safety
    ///
    /// Valid pointer to napi env must be provided
    unsafe fn from_napi_value(
        env: napi::sys::napi_env,
        napi_val: napi::sys::napi_value,
    ) -> napi::Result<Self> {
        // Caller of this function ensures a valid pointer to napi env is provided
        let buffer = unsafe { Buffer::from_napi_value(env, napi_val) }?;
        Ok(PfxBytes(buffer.to_vec()))
    }
}

// We assume here, that for the fields that allow multiple types on the JS side,
// they will be converted to a type specified here, before passing to Rust side.
#[rustfmt::skip] // fmt splits each field definition into multiple lines
define_js_to_rust_convertible_object!(
// We manually implement Debug to avoid accidentally leaking private key and passphrase in logs
#[derive(PartialEq, Eq)]
pub struct SslOptions {
    ca, ca: Vec<String>,
    cert, cert: String,
    sigalgs, sigalgs: String,
    ciphers, ciphers: String,
    ecdh_curve, ecdhCurve: String,
    honor_cipher_order, honorCipherOrder: bool,
    key, key: String,
    max_version, maxVersion: TlsVersion,
    min_version, minVersion: TlsVersion,
    passphrase, passphrase: String,
    pfx, pfx: PfxBytes,
    secure_options, secureOptions: BigInt,
    reject_unauthorized, rejectUnauthorized: bool,
});

#[rustfmt::skip] // fmt splits each field definition into multiple lines
define_js_to_rust_convertible_object!(
pub struct LoadBalancingConfig {
    prefer_datacenter, preferDatacenter: String,
    prefer_rack, preferRack: String,
    token_aware, tokenAware: bool,
    permit_dc_failover, permitDcFailover: bool,
    enable_shuffling_replicas, enableShufflingReplicas: bool,
    allow_list, allowList: Vec<String>,

});

#[derive(Debug, PartialEq, Eq)]
#[napi]
/// Compression algorithm used for the frames exchanged with the nodes.
/// Mirrors `scylla::client::Compression`.
pub enum CompressionKind {
    /// LZ4 compression.
    Lz4,
    /// Snappy compression.
    Snappy,
}

#[derive(Debug, PartialEq, Eq)]
#[napi]
pub enum RetryPolicyKind {
    Default,
    Fallthrough,
}

// For now, we support only fixed address translator.
// Once we decide to support more, we can come up with more generic configuration.
define_js_to_rust_convertible_object!(
pub struct FixedAddressTranslatorConfig {
    // HashMap cannot be retrieved directly.
    address_mapping, addressMapping: Vec<(SocketAddrWrapper, SocketAddrWrapper)>,
});

// A single client routes proxy: a Scylla Cloud connection id, and optionally a
// hostname to use instead of the one read from system.client_routes for it -
// useful for testing and for some cloud architectures.
define_js_to_rust_convertible_object!(
pub struct ClientRoutesProxyConfig {
    connection_id, connectionId: String,
    hostname_override, hostnameOverride: String,
});

// Configuration for client routes, where each node is reached through its own
// port on a proxy rather than directly.
define_js_to_rust_convertible_object!(
pub struct ClientRoutesConfig {
    proxies, proxies: Vec<ClientRoutesProxyConfig>,
});

define_js_to_rust_convertible_object!(
pub struct SessionOptions {
    connect_points, connectPoints: Vec<String>,
    local_datacenter, localDataCenter: String,
    keyspace, keyspace: String,
    application_name, applicationName: String,
    application_version, applicationVersion: String,
    driver_config_reporting_enabled, driverConfigReportingEnabled: bool,
    client_id, clientId: String,
    credentials_username, credentialsUsername: String,
    credentials_password, credentialsPassword: String,
    schema_agreement_timeout_secs, schemaAgreementTimeoutSecs: u32,
    auto_await_schema_agreement, autoAwaitSchemaAgreement: bool,
    metadata_request_serverside_timeout_secs, metadataRequestServersideTimeoutSecs: u32,
    metadata_request_clientside_timeout_secs, metadataRequestClientsideTimeoutSecs: u32,
    ssl_options, sslOptions: SslOptions,
    load_balancing_config, loadBalancingConfig: LoadBalancingConfig,
    retry_policy, retryPolicy: RetryPolicyKind,
    compression, compression: CompressionKind,
    address_translator_config, addressTranslatorConfig: FixedAddressTranslatorConfig,
    client_routes_config, clientRoutesConfig: ClientRoutesConfig,
});

impl Debug for SslOptions {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SslOptions")
            .field("ca", &self.ca)
            .field("cert", &self.cert)
            .field("sigalgs", &self.sigalgs)
            .field("ciphers", &self.ciphers)
            .field("ecdh_curve", &self.ecdh_curve)
            .field("honor_cipher_order", &self.honor_cipher_order)
            .field("key", &"[key elided]")
            .field("max_version", &self.max_version)
            .field("min_version", &self.min_version)
            .field("passphrase", &"[passphrase elided]")
            .field("pfx", &"[pfx elided]")
            .field("secure_options", &self.secure_options)
            .field("reject_unauthorized", &self.reject_unauthorized)
            .finish()
    }
}

fn tls_version_to_ssl_version(version: &TlsVersion) -> SslVersion {
    match version {
        TlsVersion::Tlsv1 => SslVersion::TLS1,
        TlsVersion::Tlsv1_1 => SslVersion::TLS1_1,
        TlsVersion::Tlsv1_2 => SslVersion::TLS1_2,
        TlsVersion::Tlsv1_3 => SslVersion::TLS1_3,
    }
}

fn configure_ssl(options: &SslOptions) -> ConvertedResult<Option<OpenSsl010Config>> {
    let mut ssl_connector_builder = SslConnector::builder(SslMethod::tls())?;

    ssl_connector_builder.set_verify(match options.reject_unauthorized {
        Some(false) => SslVerifyMode::NONE,
        Some(true) | None => SslVerifyMode::PEER,
    });

    if let Some(ciphers) = &options.ciphers {
        // JS configuration has a single list for cipher list and ciphersuites,
        // while the rust api to openssl requires those to be set separately.
        // Therefore we need to split the provided list of ciphers into two parts.
        let mut cipher_list = vec![];
        let mut ciphersuites = vec![];

        for part in ciphers.split(':') {
            // While the option descriptions mentions that it has to be uppercase,
            // but the list of possible values comes from a function that returns lowercase.
            // Let's be liberal here, and allow both kinds of values: https://nodejs.org/docs/latest-v24.x/api/tls.html#tlsgetciphers
            let part = part.to_uppercase();
            // valid ciphersuite names start with "TLS_"
            // while none of cipher string names start with that prefix (see: https://docs.openssl.org/master/man3/SSL_CTX_set_cipher_list/#description)
            if part.starts_with("TLS_") {
                ciphersuites.push(part);
            } else {
                // Even if this consists of multiple cipher string separated by commas or spaces,
                // we still handle it as a single part, as OpenSSL will parse it correctly later
                // This is valid as those separators are not valid in cipher suite names
                cipher_list.push(part);
            }
        }
        if !cipher_list.is_empty() {
            let cipher_list_string = cipher_list.join(":");
            ssl_connector_builder.set_cipher_list(&cipher_list_string)?;
        }
        if !ciphersuites.is_empty() {
            let ciphersuites_string = ciphersuites.join(":");
            ssl_connector_builder.set_ciphersuites(&ciphersuites_string)?;
        }
    }

    if let Some(min_version) = &options.min_version {
        let ssl_version = tls_version_to_ssl_version(min_version);
        ssl_connector_builder.set_min_proto_version(Some(ssl_version))?;
    }

    if let Some(max_version) = &options.max_version {
        let ssl_version = tls_version_to_ssl_version(max_version);
        ssl_connector_builder.set_max_proto_version(Some(ssl_version))?;
    }

    if let Some(sigalgs) = &options.sigalgs {
        ssl_connector_builder.set_sigalgs_list(sigalgs)?;
    }

    if let Some(ecdh_curve) = &options.ecdh_curve {
        ssl_connector_builder.set_groups_list(ecdh_curve)?;
    }

    if let Some(secure_options) = &options.secure_options {
        let (negative, flags, overflow) = secure_options.get_u64();
        if negative || overflow {
            return Err(ConvertedError::from(make_js_error(format!(
                "secureOptions must be a non-negative integer within u64 range, got {:?}",
                secure_options
            ))));
        }
        ssl_connector_builder.set_options(OpenSslOptions::from_bits_truncate(flags));
    }

    if let Some(true) = options.honor_cipher_order {
        ssl_connector_builder.set_options(OpenSslOptions::CIPHER_SERVER_PREFERENCE);
    }

    if let Some(ca_list) = &options.ca {
        // Replaces the store, rather than adding to it, so a cluster with its own CA does
        // not keep trusting the system roots that `SslConnector` starts out with.
        let mut store_builder = X509StoreBuilder::new()?;
        for ca_pem in ca_list {
            let ca = X509::from_pem(ca_pem.as_bytes())?;
            store_builder.add_cert(ca)?;
        }
        ssl_connector_builder.set_cert_store(store_builder.build());
    }

    match (&options.pfx, &options.cert, &options.key) {
        (None, Some(cert_pem), Some(key_pem)) => {
            let certs = X509::stack_from_pem(cert_pem.as_bytes())?;
            let mut certs_iter = certs.into_iter();

            if let Some(main_cert) = certs_iter.next() {
                ssl_connector_builder.set_certificate(&main_cert)?;
            }
            for chain_cert in certs_iter {
                ssl_connector_builder.add_extra_chain_cert(chain_cert)?;
            }
            let pkey = match PKey::private_key_from_pem(key_pem.as_bytes()) {
                Ok(pkey) => pkey,
                Err(_) if options.passphrase.is_some() => {
                    // Key might be encrypted, try with passphrase
                    let passphrase = options.passphrase.as_ref().unwrap();
                    PKey::private_key_from_pem_passphrase(
                        key_pem.as_bytes(),
                        passphrase.as_bytes(),
                    )?
                }
                Err(e) => return Err(e.into()),
            };
            ssl_connector_builder.set_private_key(&pkey)?;
        }
        (Some(pfx_data), None, None) => {
            let pfx_bytes: &[u8] = &pfx_data.0;

            // If the user didn't provide a passphrase, this can mean one of two things:
            // 1. The PFX is not encrypted.
            // 2. The user forgot to provide the passphrase.
            // In the first case, we will successfully parse such PFX with "" passphrase.
            // In the second case appropriate error will be returned from parse2 method.
            let passphrase = options.passphrase.as_deref().unwrap_or("");
            // rust-openssl calls `CString::new(..).unwrap()` in many places, for example in
            // `Pkcs12::parse2`. It assumes a valid C string, so it panics on a NUL character,
            // and our `panic = "abort"` turns that panic into a process abort.
            if passphrase.contains('\0') {
                return Err(ConvertedError::from(make_js_error(
                    "The passphrase of a pfx must not contain a NUL character",
                )));
            }
            let pkcs12 = Pkcs12::from_der(pfx_bytes)?;
            let parsed = pkcs12.parse2(passphrase)?;

            if let Some(cert) = parsed.cert {
                ssl_connector_builder.set_certificate(&cert)?;
            }
            if let Some(pkey) = parsed.pkey {
                ssl_connector_builder.set_private_key(&pkey)?;
            }

            if let Some(ca_chain) = parsed.ca {
                for ca_cert in ca_chain {
                    ssl_connector_builder.add_extra_chain_cert(ca_cert)?;
                }
            }
        }
        // No configuration is valid configuration
        (None, None, None) => {}
        _ => {
            // JS validation prevents this. A panic would abort the whole process,
            // so we return an error instead.
            return Err(ConvertedError::from(make_js_error(
                "Invalid pfx / cert / key combination: provide either pfx, or both cert and key",
            )));
        }
    };

    Ok(Some(OpenSsl010Config::new(ssl_connector_builder)))
}

/// A session builder, in one of the two modes the driver supports.
///
/// The rust driver models client routes as a separate builder typestate, which
/// deliberately does not expose the options that would conflict with it (address
/// translation and TLS), so the two builders cannot be unified into one value.
pub(crate) enum ConfiguredSessionBuilder {
    Default(SessionBuilder),
    ClientRoutes(ClientRoutesSessionBuilder),
}

impl ConfiguredSessionBuilder {
    // Returns a ConvertedResult rather than propagating NewSessionError, which is
    // large enough to trip clippy::result_large_err.
    pub(crate) async fn build(&self) -> ConvertedResult<Session> {
        match self {
            ConfiguredSessionBuilder::Default(builder) => Ok(builder.build().await?),
            ConfiguredSessionBuilder::ClientRoutes(builder) => Ok(builder.build().await?),
        }
    }
}

/// Applies every option that is meaningful in both modes. TLS (for now)
/// and address translation are default mode only.
fn apply_common_options<K: SessionBuilderKindSupportsKnownNodes>(
    mut builder: GenericSessionBuilder<K>,
    options: &SessionOptions,
) -> ConvertedResult<GenericSessionBuilder<K>> {
    builder = builder.custom_identity(self_identity(options));
    if let Some(enabled) = options.driver_config_reporting_enabled {
        builder = builder.driver_config_reporting(enabled);
    }
    builder = builder.known_nodes(options.connect_points.as_deref().unwrap_or(&[]));
    if let Some(local_datacenter) = &options.local_datacenter {
        builder = builder.prefer_datacenter(local_datacenter.to_owned());
    }
    if let Some(keyspace) = &options.keyspace {
        builder = builder.use_keyspace(keyspace, false);
    }
    match (
        options.credentials_username.as_ref(),
        options.credentials_password.as_ref(),
    ) {
        (Some(username), Some(password)) => {
            builder = builder.user(username, password);
        }
        (None, None) => (),
        (Some(_), None) | (None, Some(_)) => {
            // JS validation prevents this. A panic would abort the whole process,
            // so we return an error instead.
            return Err(ConvertedError::from(make_js_error(
                "Both username and password must be provided",
            )));
        }
    }

    if let Some(compression) = &options.compression {
        builder = builder.compression(Some(match compression {
            CompressionKind::Lz4 => Compression::Lz4,
            CompressionKind::Snappy => Compression::Snappy,
        }));
    }

    if let Some(schema_agreement_timeout_secs) = options.schema_agreement_timeout_secs {
        builder = builder
            .schema_agreement_timeout(Duration::from_secs(schema_agreement_timeout_secs as u64));
    }
    if let Some(auto_await_schema_agreement) = options.auto_await_schema_agreement {
        builder = builder.auto_await_schema_agreement(auto_await_schema_agreement);
    }

    if let Some(secs) = options.metadata_request_serverside_timeout_secs {
        builder = builder.metadata_request_serverside_timeout(Duration::from_secs(secs as u64));
    }
    if let Some(secs) = options.metadata_request_clientside_timeout_secs {
        builder = builder.metadata_request_clientside_timeout(Duration::from_secs(secs as u64));
    }

    if let Some(allow_list) = options
        .load_balancing_config
        .as_ref()
        .and_then(|c| c.allow_list.as_ref())
    {
        let host_filter = Arc::new(AllowListHostFilter::new(allow_list)?);
        builder = builder.host_filter(host_filter);
    }

    let mut exec_profile_builder = ExecutionProfileBuilder::default();
    if let Some(load_balancing_policy) =
        create_load_balancing_policy(&options.load_balancing_config)?
    {
        exec_profile_builder = exec_profile_builder.load_balancing_policy(load_balancing_policy);
    }

    if let Some(retry_policy) = &options.retry_policy {
        let policy: Arc<dyn RetryPolicy> = match retry_policy {
            RetryPolicyKind::Default => Arc::new(DefaultRetryPolicy::new()),
            RetryPolicyKind::Fallthrough => Arc::new(FallthroughRetryPolicy::new()),
        };
        exec_profile_builder = exec_profile_builder.retry_policy(policy);
    }

    builder = builder.default_execution_profile_handle(exec_profile_builder.build().into_handle());
    Ok(builder)
}

pub(crate) fn configure_session_builder(
    mut options: SessionOptions,
) -> ConvertedResult<ConfiguredSessionBuilder> {
    // Taken out so that the remaining fields can still be moved out by the callees.
    match options.client_routes_config.take() {
        None => Ok(ConfiguredSessionBuilder::Default(
            configure_default_builder(options)?,
        )),
        Some(client_routes_config) => Ok(ConfiguredSessionBuilder::ClientRoutes(
            configure_client_routes_builder(client_routes_config, &options)?,
        )),
    }
}

/// Configures a builder for a session that connects to nodes directly.
fn configure_default_builder(options: SessionOptions) -> ConvertedResult<SessionBuilder> {
    let mut builder = apply_common_options(SessionBuilder::new(), &options)?;

    if let Some(ssl_options) = &options.ssl_options {
        builder = builder.tls_context(configure_ssl(ssl_options)?);
    }

    if let Some(address_translator_config) = options.address_translator_config
        && let Some(address_mapping) = address_translator_config.address_mapping
    {
        let address_mapping: HashMap<_, _> = address_mapping
            .into_iter()
            .map(|e| (e.0.into_inner(), e.1.into_inner()))
            .collect();

        builder = builder.address_translator(Arc::new(address_mapping));
    }

    Ok(builder)
}

/// Configures a builder for a session that reaches nodes through client routes
/// proxies, resolving their addresses by Host ID.
fn configure_client_routes_builder(
    client_routes_config: ClientRoutesConfig,
    options: &SessionOptions,
) -> ConvertedResult<ClientRoutesSessionBuilder> {
    // Both of these are already impossible to express on the client routes
    // builder, but we reject them explicitly rather than silently ignore them.
    if options.address_translator_config.is_some() {
        return Err(ConvertedError::from(make_js_error(
            "clientRoutes cannot be combined with an address resolution policy: \
             client routes performs its own Host ID based address translation",
        )));
    }
    if options.ssl_options.is_some() {
        return Err(ConvertedError::from(make_js_error(
            "clientRoutes cannot be combined with sslOptions: \
             TLS is not yet supported for client routes connections",
        )));
    }

    let config = convert_client_routes_config(client_routes_config)?;
    apply_common_options(ClientRoutesSessionBuilder::new(config), options)
}

/// Converts the JS side client routes configuration into the rust driver's one.
pub(crate) fn convert_client_routes_config(
    client_routes_config: ClientRoutesConfig,
) -> ConvertedResult<ScyllaClientRoutesConfig> {
    let proxies = client_routes_config
        .proxies
        .unwrap_or_default()
        .into_iter()
        .enumerate()
        .map(|(index, proxy_config)| {
            let connection_id = proxy_config
                .connection_id
                .filter(|id| !id.is_empty())
                .ok_or_else(|| {
                    ConvertedError::from(make_js_error(format!(
                        "clientRoutes proxy at index {index} must have a non-empty connectionId"
                    )))
                })?;

            let mut proxy = ClientRoutesProxy::new_with_connection_id(connection_id);
            if let Some(hostname) = proxy_config.hostname_override.filter(|h| !h.is_empty()) {
                proxy = proxy.with_overridden_hostname(hostname);
            }
            Ok(proxy)
        })
        .collect::<ConvertedResult<Vec<_>>>()?;

    // Rejects an empty proxy list.
    ScyllaClientRoutesConfig::new(proxies).map_err(|err| {
        ConvertedError::from(make_js_error(format!(
            "Invalid clientRoutes configuration: {err}"
        )))
    })
}

fn create_load_balancing_policy(
    config: &Option<LoadBalancingConfig>,
) -> napi::Result<Option<Arc<dyn LoadBalancingPolicy>>> {
    let Some(config) = config else {
        return Ok(None);
    };

    let mut builder = load_balancing::DefaultPolicyBuilder::new();

    match (&config.prefer_datacenter, &config.prefer_rack) {
        (Some(dc), None) => {
            builder = builder.prefer_datacenter(dc.to_owned());
        }
        (Some(dc), Some(rack)) => {
            builder = builder.prefer_datacenter_and_rack(dc.to_owned(), rack.to_owned());
        }
        (None, Some(_)) => {
            return Err(make_js_error(
                "Rack preference cannot be set without setting dc preference",
            ));
        }
        (None, None) => {}
    }

    if let Some(token_aware) = config.token_aware {
        builder = builder.token_aware(token_aware);
    }
    if let Some(permit_dc_failover) = config.permit_dc_failover {
        builder = builder.permit_dc_failover(permit_dc_failover);
    }
    if let Some(enable_shuffling_replicas) = config.enable_shuffling_replicas {
        builder = builder.enable_shuffling_replicas(enable_shuffling_replicas);
    }

    Ok(Some(builder.build()))
}

/// Provides driver self identity, filling information on application based on session options.
fn self_identity(options: &SessionOptions) -> SelfIdentity<'static> {
    let mut self_identity = SelfIdentity::new();
    self_identity.set_custom_driver_name(options::DEFAULT_DRIVER_NAME);
    self_identity.set_application_version(options::DEFAULT_DRIVER_VERSION);
    if let Some(app_name) = &options.application_name {
        self_identity.set_application_name(app_name.clone());
    }
    if let Some(app_version) = &options.application_version {
        self_identity.set_application_version(app_version.clone());
    }
    if let Some(client_id) = &options.client_id {
        self_identity.set_client_id(client_id.to_owned());
    }
    self_identity
}
