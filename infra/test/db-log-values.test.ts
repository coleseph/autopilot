/**
 * The database's slow-statement and error logs go to CloudWatch for three months. Postgres writes a
 * statement's bound values into them unless told not to, and the default error detail names the
 * clashing value (an email behind a unique rule). So the parameter group pins all three settings:
 * no parameter values in statement logs, none in error logs, and terse errors.
 */
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { build } from './helpers.js';

const built = build();

describe('database logs carry no values', { timeout: 60_000 }, () => {
  it('pins log_parameter_max_length, log_parameter_max_length_on_error and log_error_verbosity', () => {
    for (const env of ['dev', 'prod'] as const) {
      const groups = Object.values(
        Template.fromStack(built.stacks[env].platform).findResources('AWS::RDS::DBParameterGroup'),
      ).map((r) => (r as { Properties: { Parameters: Record<string, string> } }).Properties);
      expect(groups.length, env).toBeGreaterThan(0);
      for (const g of groups) {
        expect(g.Parameters['log_parameter_max_length'], env).toBe('0');
        expect(g.Parameters['log_parameter_max_length_on_error'], env).toBe('0');
        expect(g.Parameters['log_error_verbosity'], env).toBe('terse');
        // The slow-statement log stays on: only its values go.
        expect(g.Parameters['log_min_duration_statement'], env).toBe('1000');
      }
    }
  });
});
