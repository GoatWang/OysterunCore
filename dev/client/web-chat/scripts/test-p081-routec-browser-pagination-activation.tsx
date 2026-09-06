import assert from 'node:assert/strict';
import { isOysterunRouteCRemotePaginationTransactionEnabled } from '../src/oysterun/useOysterunIOSRemotePaginationTransaction';

assert.equal(
  isOysterunRouteCRemotePaginationTransactionEnabled(true),
  true,
  'the real Route C browser runtime must enable its remote pagination transaction',
);
assert.equal(
  isOysterunRouteCRemotePaginationTransactionEnabled(false),
  false,
  'non-Route C timelines must retain their existing paginator behavior',
);

console.log('PASS P081 Route C browser pagination runtime activation');
