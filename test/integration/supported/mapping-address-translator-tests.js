"use strict";

const { assert } = require("chai");
const net = require("node:net");

const helper = require("../../test-helper");
const Client = require("../../../lib/client");
const policies = require("../../../lib/policies");

describe("MappingAddressTranslator @SERVER_API", function () {
    this.timeout(120000);
    helper.setup(3, { initClient: false });

    function identityMap(addresses) {
        const map = new Map();
        for (const address of addresses) {
            const [host, port] = address.split(":");
            const socketAddress = new net.SocketAddress({
                address: host,
                port: Number(port),
            });
            map.set(socketAddress, socketAddress);
        }
        return map;
    }

    it("opens no connection to a peer with no entry and logs the failed lookup", async function () {
        // Only the contact point has an entry. Contact points are never
        // translated, so the entry matters only for the translated peers.
        const unmappedPeers = ["127.0.0.2:9042", "127.0.0.3:9042"];
        const translationErrors = new Map();
        // Resolved by the `log` listener once it has seen the failed lookup
        // of each unmapped peer. The events arrive from a background thread.
        let seenAllErrors;
        const allErrorsSeen = new Promise((resolve) => {
            seenAllErrors = resolve;
        });
        const client = new Client({
            ...helper.baseOptions,
            contactPoints: ["127.0.0.1:9042"],
            policies: {
                ...helper.baseOptions.policies,
                addressResolution:
                    new policies.addressResolution.MappingAddressTranslator(
                        identityMap(["127.0.0.1:9042", "127.0.0.1:19042"]),
                    ),
            },
        });
        client.on("log", (level, target, message) => {
            if (level !== "error") {
                return;
            }
            for (const address of unmappedPeers) {
                if (
                    message ===
                    `Address translation failed for addr ${address}: No rule for address ${address}`
                ) {
                    translationErrors.set(address, message);
                }
            }
            if (translationErrors.size === unmappedPeers.length) {
                seenAllErrors();
            }
        });

        try {
            await client.connect();

            // The failed lookups reach the `log` event.
            await allErrorsSeen;

            // The unmapped peers are known to the driver ...
            assert.sameMembers(
                client.hosts.values().map((host) => host.address.address),
                ["127.0.0.1", "127.0.0.2", "127.0.0.3"],
            );

            // ... but they get no requests.
            const coordinators = new Set();
            for (let i = 0; i < 30; i++) {
                const result = await client.execute(
                    "SELECT rpc_address FROM system.local",
                );
                // On ScyllaDB, the address can carry the shard-aware port
                // (19042) of node 1. Compare the host without the port.
                // (See https://github.com/scylladb/scylla-rust-driver/issues/1513)
                coordinators.add(result.info.queriedHost.replace(/:\d+$/, ""));
            }
            assert.deepEqual([...coordinators], ["127.0.0.1"]);
        } finally {
            await client.shutdown();
        }
    });
});
