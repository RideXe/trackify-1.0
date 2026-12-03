import { CfnOutput, Stack, type StackProps } from 'aws-cdk-lib';
import { CfnWebACL } from 'aws-cdk-lib/aws-wafv2';
import type { Construct } from 'constructs';

/**
 * The firewall in front of the public student page (prod only). CloudFront web ACLs must live in
 * us-east-1, so this is its own stack there; the Api stack attaches it to StudentCdn through a
 * cross-region reference. Rules: a tight per-address limit on sign-in attempts, a generous one on
 * everything else (a college Wi-Fi puts hundreds of students behind one address), and AWS's
 * IP-reputation and known-bad-input lists. See docs/industry-modules-plan.md, section 12.2.
 */
export class StudentWafStack extends Stack {
  readonly webAclArn: string;

  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);
    const visibility = (name: string) => ({
      cloudWatchMetricsEnabled: true,
      metricName: name,
      sampledRequestsEnabled: true,
    });
    const acl = new CfnWebACL(this, 'StudentWebAcl', {
      scope: 'CLOUDFRONT',
      defaultAction: { allow: {} },
      visibilityConfig: visibility('trackify-student'),
      rules: [
        {
          name: 'SignInAttemptsPerAddress',
          priority: 0,
          action: { block: {} },
          visibilityConfig: visibility('student-sign-in-rate'),
          statement: {
            rateBasedStatement: {
              // Per 5 minutes per address. The app also locks a USN after 5 wrong tries.
              limit: 300,
              aggregateKeyType: 'IP',
              scopeDownStatement: {
                byteMatchStatement: {
                  fieldToMatch: { uriPath: {} },
                  positionalConstraint: 'ENDS_WITH',
                  searchString: '/verify',
                  textTransformations: [{ priority: 0, type: 'NONE' }],
                },
              },
            },
          },
        },
        {
          name: 'RequestsPerAddress',
          priority: 1,
          action: { block: {} },
          visibilityConfig: visibility('student-request-rate'),
          // 300 students behind one college address polling every 10 s is about 9,000 per 5 min.
          statement: { rateBasedStatement: { limit: 20_000, aggregateKeyType: 'IP' } },
        },
        {
          name: 'AwsIpReputation',
          priority: 2,
          overrideAction: { none: {} },
          visibilityConfig: visibility('student-ip-reputation'),
          statement: {
            managedRuleGroupStatement: {
              vendorName: 'AWS',
              name: 'AWSManagedRulesAmazonIpReputationList',
            },
          },
        },
        {
          name: 'AwsKnownBadInputs',
          priority: 3,
          overrideAction: { none: {} },
          visibilityConfig: visibility('student-bad-inputs'),
          statement: {
            managedRuleGroupStatement: {
              vendorName: 'AWS',
              name: 'AWSManagedRulesKnownBadInputsRuleSet',
            },
          },
        },
      ],
    });
    this.webAclArn = acl.attrArn;
    new CfnOutput(this, 'StudentWebAclArn', { value: acl.attrArn });
  }
}
