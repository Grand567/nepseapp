// tests/casbaApplyPayload.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCasbaApplyPayload, validateCasbaApplicationPayload } from '../src/services/meroShareService.js';

test('buildCasbaApplyPayload sets 16-digit demat and 8-digit boid matching pre-flight validator', () => {
  const boid16 = '1301520000382911';
  const val = validateCasbaApplicationPayload({
    boid: boid16,
    dpId: '15200',
    appliedKitta: 10,
    crnNumber: 'CRN123456',
    accountNumber: '001234567890',
    bankId: 12,
    customerId: 98765,
    branchId: 34,
    transactionPin: '1234',
    issueType: 'IPO',
  });
  assert.equal(val.isValid, true);

  const payload = buildCasbaApplyPayload({
    companyShareId: 777,
    bankId: 12,
    customer: {
      id: 98765,
      accountNumber: '001234567890',
      accountBranchId: 34,
      accountTypeId: 1,
    },
    appliedKitta: 10,
    crnNumber: 'CRN123456',
    transactionPIN: '1234',
    boid16,
  });

  assert.equal(payload.demat, '1301520000382911');
  assert.equal(payload.boid, '00382911');
  assert.equal(payload.boid, val.sanitizedPayload.boid);
  assert.equal(payload.appliedKitta, '10');
  assert.equal(payload.companyShareId, 777);
  assert.equal(payload.bankId, 12);
  assert.equal(payload.accountBranchId, 34);
  assert.equal(payload.accountTypeId, 1);
  assert.equal(payload.customerId, 98765);
  assert.equal('shareCriteriaId' in payload, false);
});
