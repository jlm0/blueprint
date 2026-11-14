import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

describe('a suite with todo tests', () => {
  it('passes', () => {
    assert.equal(1 + 1, 2);
  });

  it('waits for the record parser', { todo: true }, () => {
    assert.equal(1 + 1, 2);
  });

  it('fails and stays a todo', { todo: 'the rule is not written' }, () => {
    assert.equal(1 + 1, 3);
  });
});

describe('a todo suite', { todo: 'the suite waits for a rule' }, () => {
  it('runs inside a todo suite', () => {
    assert.equal(1 + 1, 2);
  });
});
