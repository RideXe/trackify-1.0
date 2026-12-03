import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { StudentWafStack } from '../lib/stacks/student-waf-stack';

describe('StudentWafStack', () => {
  it('protects CloudFront with sign-in and request limits per address plus AWS lists', () => {
    const stack = new StudentWafStack(new App(), 'Waf', {
      env: { account: '111111111111', region: 'us-east-1' },
    });
    const template = Template.fromStack(stack);
    const acls = template.findResources('AWS::WAFv2::WebACL');
    const acl = Object.values(acls)[0] as {
      Properties: {
        Scope: string;
        Rules: Array<{ Name: string; Statement: Record<string, unknown> }>;
      };
    };
    expect(acl.Properties.Scope).toBe('CLOUDFRONT');
    expect(acl.Properties.Rules.map((rule) => rule.Name)).toEqual([
      'SignInAttemptsPerAddress',
      'RequestsPerAddress',
      'AwsIpReputation',
      'AwsKnownBadInputs',
    ]);
  });
});
