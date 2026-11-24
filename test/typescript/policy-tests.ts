import { policies } from "@scylladb/driver";
import LoadBalancingPolicy = policies.loadBalancing.LoadBalancingPolicy;
import TokenAwarePolicy = policies.loadBalancing.TokenAwarePolicy;
import ReconnectionPolicy = policies.reconnection.ReconnectionPolicy;
import RetryPolicy = policies.retry.RetryPolicy;
import ConstantReconnectionPolicy = policies.reconnection.ConstantReconnectionPolicy;
import ExponentialReconnectionPolicy = policies.reconnection.ExponentialReconnectionPolicy;
import addressResolution = policies.addressResolution;

/*
 * TypeScript definitions compilation tests for policy module.
 */

function myTest(): void {
    let lbp: LoadBalancingPolicy;
    let rp: ReconnectionPolicy;
    let retryPolicy: RetryPolicy;

    lbp = new policies.loadBalancing.DCAwareRoundRobinPolicy("dc1");
    lbp = new policies.loadBalancing.AllowListPolicy(lbp, ["a", "b", "c"]);
    lbp = new TokenAwarePolicy(lbp);
    lbp.getOptions();

    // A null or empty localDc leaves the policy without an explicit preference.
    lbp = policies.defaultLoadBalancingPolicy("dc1");
    lbp = policies.defaultLoadBalancingPolicy();
    lbp = policies.defaultLoadBalancingPolicy(null);
    lbp = policies.defaultLoadBalancingPolicy("");

    rp = new ConstantReconnectionPolicy(10);
    rp = new ExponentialReconnectionPolicy(1000, 60 * 1000);
    rp.getOptions();

    retryPolicy = new RetryPolicy();

    let ar: addressResolution.AddressTranslator =
        new addressResolution.EC2MultiRegionTranslator();
}
