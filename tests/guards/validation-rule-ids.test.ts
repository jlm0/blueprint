import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import ts from 'typescript';
import { CONTRACT_RULES } from '../../src/core/contract-rules';
import { isValidationRuleId, VALIDATION_RULE_IDS } from '../../src/core/validation-rules';

const RULE_VALIDATOR_FILES = [
  'src/core/validate.ts',
  'src/core/reusable-validate.ts',
  'src/core/token-contract.ts',
  'src/core/screen-contract.ts',
  'src/core/inspo-contract.ts',
  'src/core/schema-version.ts',
  'src/core/font-rules.ts',
  'src/core/brand-lint.ts',
  'src/core/naming-rules.ts',
  'src/core/candidate-rules.ts',
  'src/core/contract-checks.ts',
  'src/core/foundation-lint.ts',
  'src/prototype/compiler.ts'
];

describe('validation rule identifiers guard', () => {
  it('contains every CONTRACT_RULES identifier in VALIDATION_RULE_IDS', () => {
    const idSet = new Set<string>(VALIDATION_RULE_IDS);
    for (const rule of CONTRACT_RULES) {
      assert.ok(idSet.has(rule), `CONTRACT_RULES contains ${rule}, which is missing from VALIDATION_RULE_IDS`);
    }
  });

  it('requires every string literal ruleId pushed in core validators or thrown in CompilerRuleError to exist in VALIDATION_RULE_IDS', () => {
    for (const file of RULE_VALIDATOR_FILES) {
      const text = readFileSync(file, 'utf8');
      const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node): void => {
        if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'ruleId') {
          if (ts.isStringLiteralLike(node.initializer)) {
            assert.ok(
              isValidationRuleId(node.initializer.text),
              `${file} uses unknown literal ruleId "${node.initializer.text}"`
            );
          }
        }
        if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'CompilerRuleError') {
          const second = node.arguments?.[1];
          assert.ok(
            second && ts.isStringLiteralLike(second) && isValidationRuleId(second.text),
            `${file} constructs CompilerRuleError without a valid string literal ValidationRuleId`
          );
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
  });
});
