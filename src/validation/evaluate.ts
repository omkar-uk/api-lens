/**
 * validation/evaluate.ts
 *
 * Pure decision logic for "did the response satisfy the contract?".
 *
 * Combines two checks:
 *   1. the response body against the OpenAPI schema for its status code
 *   2. the status code itself against the contract's `expectedStatus`
 *      (any 2xx when the contract sets none)
 *
 * No I/O, no presenter, no mutation: easy to unit test.
 */

import type { ValidationError } from '../report/index.js';
import { validateResponse, type ResponseValidationResult } from '../validator/schema.js';

export type ResponseEvaluation =
  | { valid: true; warnings?: ValidationError[] }
  | {
      valid: false;
      contractFailure: boolean;
      errors: ValidationError[];
      warnings?: ValidationError[];
    };

export function checkStatus(
  expectedStatus: number | number[] | '2xx' | undefined,
  actualStatus: number
): ValidationError | undefined {
  if (expectedStatus !== undefined && expectedStatus !== '2xx') {
    if (
      Array.isArray(expectedStatus)
        ? expectedStatus.includes(actualStatus)
        : actualStatus === expectedStatus
    )
      return undefined;
    return {
      field: 'status',
      category: 'status',
      message: `Expected HTTP ${expectedStatus}, got ${actualStatus}`,
      rule: 'expectedStatus',
      expected: Array.isArray(expectedStatus) ? expectedStatus.join(', ') : String(expectedStatus),
      actual: String(actualStatus),
    };
  }

  // No expectedStatus: the happy-path default is any 2xx.
  if (actualStatus >= 200 && actualStatus < 300) return undefined;
  return {
    field: 'status',
    category: 'status',
    message: `Expected a 2xx status, got ${actualStatus}`,
    rule: 'expectedStatus',
    expected: '2xx',
    actual: String(actualStatus),
  };
}

export interface EvaluateInput {
  spec: Parameters<typeof validateResponse>[0];
  endpoint: string;
  method: string;
  statusCode: number;
  body: string;
  expectedStatus?: number | number[] | '2xx' | undefined;
  allowExtraFields?: boolean;
}

export function evaluateResponse(input: EvaluateInput): ResponseEvaluation {
  const schemaResult = validateResponse(
    input.spec,
    input.endpoint,
    input.method,
    input.statusCode,
    input.body,
    input.allowExtraFields ?? false
  );

  const statusError = checkStatus(input.expectedStatus, input.statusCode);
  if (statusError === undefined) return schemaResult;

  // A wrong status code is always a contract failure, even if the schema
  // check had already failed for another reason.
  const earlierErrors = schemaResult.valid ? [] : schemaResult.errors;
  return { valid: false, contractFailure: true, errors: [...earlierErrors, statusError] };
}
