"use strict";
import dns = require("dns");
import utils = require("../utils");
import _nodeNet = require("node:net");

/** @module policies/addressResolution */
/**
 * **WARNING**:
 * Currently only the {@link MappingAddressTranslator} is supported by our driver.
 * Using any other address translator, including custom implementations, will result in an error.
 *
 * Translates IP addresses received from Cassandra nodes into locally queryable
 * addresses.
 *
 * The driver auto-detects new Cassandra nodes added to the cluster through server
 * side pushed notifications and through checking the system tables. For each
 * node, the address received will correspond to the address set as
 * `rpc_address` in the node yaml file. In most case, this is the correct
 * address to use by the driver and that is what is used by default. However,
 * sometimes the addresses received through this mechanism will either not be
 * reachable directly by the driver or should not be the preferred address to use
 * to reach the node (for instance, the `rpc_address` set on Cassandra nodes
 * might be a private IP, but some clients  may have to use a public IP, or
 * pass by a router to reach that node). This interface allows to deal with
 * such cases, by allowing to translate an address as sent by a Cassandra node
 * to another address to be used by the driver for connection.
 *
 * Please note that the contact points addresses provided while creating the
 * {@link Client} instance are not "translated", only IP address retrieve from or sent
 * by Cassandra nodes to the driver are.
 */
class AddressTranslator {
    constructor() {}
    /**
     * Translates a Cassandra `rpc_address` to another address if necessary.
     * @param address the address of a node as returned by Cassandra.
     *
     * Note that if the `rpc_address` of a node has been configured to `0.0.0.0`
     * server side, then the provided address will be the node `listen_address`,
     * *not* `0.0.0.0`.
     * @param port The port number, as specified in the [protocolOptions]{@link ClientOptions} at Client instance creation (9042 by default).
     * @param callback Callback to invoke with endpoint as first parameter.
     * The endpoint is an string composed of the IP address and the port number in the format `ipAddress:port`.
     */
    translate(
        address: string,
        port: number,
        callback: (endpoint: string) => void,
    ): void {
        callback(address + ":" + port);
    }
}

/**
 * {@link AddressTranslator} implementation for multi-region EC2 deployments <strong>where clients are also deployed in EC2</strong>.
 *
 * Its distinctive feature is that it translates addresses according to the location of the Cassandra host:
 * - addresses in different EC2 regions (than the client) are unchanged
 * - addresses in the same EC2 region are <strong>translated to private IPs</strong>
 *
 * This optimizes network costs, because Amazon charges more for communication over public IPs.
 */
class EC2MultiRegionTranslator extends AddressTranslator {
    constructor() {
        super();
    }
    /**
     * Addresses in the same EC2 region are translated to private IPs and addresses in
     * different EC2 regions (than the client) are unchanged
     */
    translate(
        address: string,
        port: number,
        callback: (endpoint: string) => void,
    ): void {
        let newAddress = address;
        const self = this;
        let name: string | undefined;
        utils.series(
            [
                function resolve(next) {
                    dns.reverse(address, function (err, hostNames) {
                        if (err) {
                            return next(err);
                        }
                        if (!hostNames) {
                            return next();
                        }
                        name = hostNames[0];
                        next();
                    });
                },
                function lookup(next) {
                    if (!name) {
                        return next();
                    }
                    dns.lookup(name, function (err, lookupAddress) {
                        if (err) {
                            return next(err);
                        }
                        newAddress = lookupAddress;
                        next();
                    });
                },
            ],
            function (err) {
                if (err) {
                    // there was an issue while doing dns resolution
                    self.logError(address, err);
                }
                callback(newAddress + ":" + port);
            },
        );
    }
    /**
     * Log method called to log errors that occurred while performing dns resolution.
     * You can assign your own method to the class instance to do proper logging.
     */
    logError(address: string, err: Error): void {
        // Do nothing by default
    }
}

/**
 * Address translator that creates a fixed mapping between the addresses sent by the database
 * into locally queryable addresses.
 *
 * The driver translates the address of each node that it learns from the cluster
 * (from `system.peers` and from the node itself), and it opens a connection only to the translated address.
 * - An address with no entry in the map is not translated. The driver opens no connection to that node.
 *   It does not fall back to the original address. The node can still appear in `client.hosts`,
 *   but it gets no requests.
 * - So the map must list every node of the cluster. For a node that the client can reach
 *   directly, add an identity entry (the address mapped to itself).
 * - A node that joins the cluster later needs a new entry. The driver reads the map when the {@link Client} is created, so a later change to the map has no effect.
 * - Contact points are never translated.
 * - ScyllaDB nodes can also be reached on the shard-aware port that the node reports
 *   (19042 by default, 19142 by default with TLS).
 *   The driver looks up that address in the map too.
 *   Without an entry, it logs an error and uses the regular port.
 *
 * The driver reports each failed lookup in the `log` event of the {@link Client}
 * with the level `error`. The message is `Address translation failed for addr <address>: No rule for address <address>`.
 * Listen to this event to find a node that is missing in the map.
 */
class MappingAddressTranslator extends AddressTranslator {
    #mapping: Map<_nodeNet.SocketAddress, _nodeNet.SocketAddress>;

    /**
     * @param mapping Map of addresses to be translated.
     * If an address is present as a key in the map, it will be translated to the value present under that key in the map.
     * Otherwise, the address is not translated, and the driver opens no connection to that node.
     * Add an identity entry for each node that needs no translation.
     */
    constructor(mapping: Map<_nodeNet.SocketAddress, _nodeNet.SocketAddress>) {
        super();
        this.#mapping = mapping;
    }

    /**
     * @internal
     * @ignore
     * @returns Array of pairs of addresses
     */
    getRustConfiguration(): Array<Array<_nodeNet.SocketAddress>> {
        return Array.from(this.#mapping.entries());
    }
}

export {
    AddressTranslator,
    EC2MultiRegionTranslator,
    MappingAddressTranslator,
};
