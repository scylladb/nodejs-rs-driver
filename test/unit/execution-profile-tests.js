"use strict";

const assert = require("assert");

const clientOptions = require("../../lib/client-options");
const ExecutionProfile =
    require("../../lib/execution-profile").ExecutionProfile;
const ProfileManager = require("../../lib/execution-profile").ProfileManager;
const DefaultExecutionOptions =
    require("../../lib/execution-options").DefaultExecutionOptions;
const types = require("../../lib/types");

describe("ExecutionProfile", function () {
    it("should accept a zero request timeout", function () {
        const profile = new ExecutionProfile("no-timeout", {
            requestTimeout: 0,
        });
        assert.strictEqual(profile.requestTimeout, 0);
    });

    it("should reject invalid request timeouts", function () {
        [-1, 1.5, NaN, Infinity, 0x80000000, "100"].forEach(
            (requestTimeout) => {
                assert.throws(
                    () => new ExecutionProfile("invalid", { requestTimeout }),
                    /ExecutionProfile\.requestTimeout must be an integer between 0 and 2147483647/,
                );
            },
        );
    });

    it("rejects legacy readTimeout", function () {
        assert.throws(
            () => new ExecutionProfile("legacy", { readTimeout: 1000 }),
            /ExecutionProfile\.readTimeout is unsupported; use requestTimeout instead/,
        );
    });
});

describe("ProfileManager", function () {
    describe("constructor", function () {
        it("should set the default profile based on the client options", function () {
            const options = clientOptions.defaultOptions();
            const manager = new ProfileManager(options);
            const profile = manager.getDefault();
            assert.ok(profile);
            assert.strictEqual(
                profile.loadBalancing,
                options.policies.loadBalancing,
            );
            assert.strictEqual(profile.retry, options.policies.retry);
        });
        it("should set the default profile required options", function () {
            const options = clientOptions.defaultOptions();
            options.profiles = [new ExecutionProfile("default")];
            const manager = new ProfileManager(options);
            const profile = manager.getDefault();
            assert.ok(profile);
            assert.strictEqual(profile, options.profiles[0]);
            assert.strictEqual(
                profile.loadBalancing,
                options.policies.loadBalancing,
            );
            assert.strictEqual(profile.retry, options.policies.retry);
        });
    });
    describe("#getProfile()", function () {
        it("should get the profile by name", function () {
            const options = clientOptions.defaultOptions();
            options.profiles = [
                new ExecutionProfile("metrics", {
                    consistency: types.consistencies.localQuorum,
                }),
            ];
            const manager = new ProfileManager(options);
            const profile = manager.getProfile("metrics");
            assert.ok(profile);
            assert.strictEqual(profile, options.profiles[0]);
            assert.strictEqual(
                profile.consistency,
                types.consistencies.localQuorum,
            );
            assert.ok(manager.getDefault());
            assert.notStrictEqual(manager.getDefault(), profile);
            assert.strictEqual(manager.getProfile("metrics"), profile);
        });
        it("should get the default profile when name is undefined", function () {
            const options = clientOptions.defaultOptions();
            const manager = new ProfileManager(options);
            const profile = manager.getProfile(undefined);
            assert.ok(profile);
            assert.strictEqual(manager.getDefault(), profile);
        });
        it("should return same the execution profile if provided", function () {
            const options = clientOptions.defaultOptions();
            const manager = new ProfileManager(options);
            const metricsProfile = new ExecutionProfile("metrics");
            options.profiles = [metricsProfile];
            const profile = manager.getProfile(metricsProfile);
            assert.ok(profile);
            assert.strictEqual(profile, metricsProfile);
        });
    });
});

describe("Fallback of a named ExecutionProfile", function () {
    // A named profile does not inherit any option from the default profile.
    // The same rule applies to each option, as in the Rust Driver.
    function createClient() {
        const options = clientOptions.defaultOptions();
        options.queryOptions.consistency = types.consistencies.localOne;
        options.queryOptions.serialConsistency = types.consistencies.serial;
        options.requestTimeout = 7000;
        const defaultProfile = new ExecutionProfile("default", {
            consistency: types.consistencies.quorum,
            serialConsistency: types.consistencies.localSerial,
            requestTimeout: 1111,
            retry: {},
            loadBalancing: {},
        });
        const named = new ExecutionProfile("named");
        options.profiles = [defaultProfile, named];
        return {
            options,
            defaultProfile,
            profileManager: new ProfileManager(options),
        };
    }

    function execOptions(client, name) {
        return DefaultExecutionOptions.create(
            { executionProfile: name },
            client,
        );
    }

    it("uses the default profile when no profile is selected", function () {
        const client = createClient();
        const eo = execOptions(client, undefined);
        assert.strictEqual(eo.getConsistency(), types.consistencies.quorum);
        assert.strictEqual(
            eo.getSerialConsistency(),
            types.consistencies.localSerial,
        );
        assert.strictEqual(eo.getRequestTimeout(), 1111);
        assert.strictEqual(eo.getRetryPolicy(), client.defaultProfile.retry);
    });

    it("falls back to the client options, not to the default profile", function () {
        const client = createClient();
        const eo = execOptions(client, "named");
        assert.strictEqual(eo.getConsistency(), types.consistencies.localOne);
        assert.strictEqual(
            eo.getSerialConsistency(),
            types.consistencies.serial,
        );
        assert.strictEqual(eo.getRequestTimeout(), 7000);
        assert.strictEqual(eo.getRetryPolicy(), client.options.policies.retry);
    });

    it("falls back to the client load balancing policy, not to the default profile", function () {
        const client = createClient();
        const eo = execOptions(client, "named");
        assert.strictEqual(
            eo.getLoadBalancingPolicy(),
            client.options.policies.loadBalancing,
        );
        assert.strictEqual(
            client.profileManager.getProfile("named").loadBalancing,
            undefined,
        );
    });

    it("uses the policy of the default profile when no profile is selected", function () {
        const client = createClient();
        const eo = execOptions(client, undefined);
        assert.strictEqual(
            eo.getLoadBalancingPolicy(),
            client.defaultProfile.loadBalancing,
        );
    });
});
