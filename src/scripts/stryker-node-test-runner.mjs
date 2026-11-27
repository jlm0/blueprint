import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { mock } from 'node:test';
import { pathToFileURL } from 'node:url';
import { INSTRUMENTER_CONSTANTS } from '@stryker-mutator/api/core';
import { PluginKind, commonTokens, declareClassPlugin, tokens } from '@stryker-mutator/api/plugin';
import {
  DryRunStatus,
  MutantRunStatus,
  TestStatus,
  determineHitLimitReached,
  toMutantRunResult
} from '@stryker-mutator/api/test-runner';

const THIS_URL = import.meta.url;
const SHIM_URL = 'stryker-node-test://shim';
const SHIM_KEY = Symbol.for('blueprint.strykerNodeTestShim');
const MOCK_KEY = Symbol.for('blueprint.strykerNodeTestMock');
const HOOKS_KEY = Symbol.for('blueprint.strykerNodeTestHooks');

globalThis[MOCK_KEY] = mock;

const SHIM_SOURCE = `
const api = () => globalThis[Symbol.for('blueprint.strykerNodeTestShim')];
export const mock = globalThis[Symbol.for('blueprint.strykerNodeTestMock')];
export const test = Object.assign((...args) => api().test(...args), {
  skip: (...args) => api().test.skip(...args),
  todo: (...args) => api().test.todo(...args),
  only: (...args) => api().test.only(...args)
});
export const it = Object.assign((...args) => api().it(...args), {
  skip: (...args) => api().it.skip(...args),
  todo: (...args) => api().it.todo(...args),
  only: (...args) => api().it.only(...args)
});
export const describe = Object.assign((...args) => api().describe(...args), {
  skip: (...args) => api().describe.skip(...args),
  todo: (...args) => api().describe.todo(...args),
  only: (...args) => api().describe.only(...args)
});
export const suite = Object.assign((...args) => api().suite(...args), {
  skip: (...args) => api().suite.skip(...args),
  todo: (...args) => api().suite.todo(...args),
  only: (...args) => api().suite.only(...args)
});
export const before = (...args) => api().before(...args);
export const after = (...args) => api().after(...args);
export const beforeEach = (...args) => api().beforeEach(...args);
export const afterEach = (...args) => api().afterEach(...args);
export default test;
`;

function ensureHooksRegistered() {
  if (globalThis[HOOKS_KEY]) return;
  globalThis[HOOKS_KEY] = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if ((specifier === 'node:test' || specifier === 'test') && context.parentURL !== THIS_URL) {
        return { url: SHIM_URL, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url === SHIM_URL) {
        return { format: 'module', shortCircuit: true, source: SHIM_SOURCE };
      }
      return nextLoad(url, context);
    }
  });
}

function parseRegistrationArgs(args) {
  let name = '';
  let opts = {};
  let fn;
  if (typeof args[0] === 'string') {
    name = args[0];
    if (typeof args[1] === 'function') {
      fn = args[1];
    } else if (args[1] && typeof args[1] === 'object') {
      opts = args[1];
      if (typeof args[2] === 'function') fn = args[2];
    }
  } else if (typeof args[0] === 'function') {
    fn = args[0];
    name = fn.name || 'anonymous';
  } else if (args[0] && typeof args[0] === 'object') {
    opts = args[0];
    if (typeof args[1] === 'function') fn = args[1];
  }
  return { name, opts, fn };
}

function parseHookFn(args) {
  return typeof args[0] === 'function' ? args[0] : args[1];
}

function formatError(error) {
  if (error instanceof Error) return error.stack || error.message;
  return String(error);
}

function suiteAncestors(suite) {
  const chain = [];
  let cursor = suite;
  while (cursor) {
    chain.push(cursor);
    cursor = cursor.parent;
  }
  return chain.reverse();
}

export const strykerValidationSchema = {
  $schema: 'http://json-schema.org/draft-07/schema',
  type: 'object',
  additionalProperties: false,
  title: 'StrykerNodeTestRunnerOptions',
  properties: {
    nodeTest: {
      description: 'Configuration for the in-process node:test runner',
      title: 'NodeTestRunnerOptions',
      type: 'object',
      additionalProperties: false,
      default: {},
      properties: {
        testFiles: {
          description: 'Test files to execute inside the worker',
          type: 'array',
          items: { type: 'string' },
          default: []
        }
      }
    }
  }
};

export class NodeTestRunner {
  static inject = tokens(commonTokens.options, commonTokens.logger);

  options;
  log;
  loaded = false;
  beforeRan = false;
  tests = [];
  suites = [];

  constructor(options, log) {
    this.options = options;
    this.log = log;
    ensureHooksRegistered();
  }

  capabilities() {
    return { reloadEnvironment: false };
  }

  namespace() {
    const existing = globalThis[INSTRUMENTER_CONSTANTS.NAMESPACE];
    if (existing && typeof existing === 'object') return existing;
    const created = {};
    globalThis[INSTRUMENTER_CONSTANTS.NAMESPACE] = created;
    return created;
  }

  async ensureLoaded(testFiles) {
    if (this.loaded) return;

    const suites = [];
    const tests = [];
    const rootSuite = {
      name: '',
      parent: null,
      skip: false,
      todo: false,
      only: false,
      before: [],
      after: [],
      beforeEach: [],
      afterEach: []
    };
    suites.push(rootSuite);

    let currentSuite = rootSuite;
    let currentFile = '';
    let currentFileName = '';
    let currentIndex = 0;

    const registerSuite = (extraOpts, args) => {
      const { name, opts, fn } = parseRegistrationArgs(args);
      const merged = { ...opts, ...extraOpts };
      const suiteNode = {
        name,
        parent: currentSuite,
        skip: Boolean(currentSuite.skip || merged.skip),
        todo: Boolean(currentSuite.todo || merged.todo || typeof fn !== 'function'),
        only: Boolean(currentSuite.only || merged.only),
        before: [],
        after: [],
        beforeEach: [],
        afterEach: []
      };
      suites.push(suiteNode);
      if (typeof fn === 'function' && !suiteNode.skip && !suiteNode.todo) {
        const previous = currentSuite;
        currentSuite = suiteNode;
        try {
          const maybePromise = fn();
          if (maybePromise && typeof maybePromise.then === 'function') {
            throw new Error(`Async describe/suite callback in "${name}" is not supported by the in-process runner.`);
          }
        } finally {
          currentSuite = previous;
        }
      }
    };

    const registerTest = (extraOpts, args) => {
      const { name, opts, fn } = parseRegistrationArgs(args);
      const merged = { ...opts, ...extraOpts };
      const chain = suiteAncestors(currentSuite);
      const suiteNames = chain.map(entry => entry.name).filter(Boolean);
      const fullName = [...suiteNames, name].filter(Boolean).join(' > ');
      const index = currentIndex;
      currentIndex += 1;
      tests.push({
        id: `${currentFile}#${index}:${fullName}`,
        shortName: name,
        name: fullName || name || currentFile,
        fileName: currentFileName,
        suiteChain: chain,
        fn,
        skip: Boolean(currentSuite.skip || merged.skip),
        todo: Boolean(currentSuite.todo || merged.todo || typeof fn !== 'function'),
        only: Boolean(currentSuite.only || merged.only)
      });
    };

    const describeFn = Object.assign((...args) => registerSuite({}, args), {
      skip: (...args) => registerSuite({ skip: true }, args),
      todo: (...args) => registerSuite({ todo: true }, args),
      only: (...args) => registerSuite({ only: true }, args)
    });

    const testFn = Object.assign((...args) => registerTest({}, args), {
      skip: (...args) => registerTest({ skip: true }, args),
      todo: (...args) => registerTest({ todo: true }, args),
      only: (...args) => registerTest({ only: true }, args)
    });

    globalThis[SHIM_KEY] = {
      test: testFn,
      it: testFn,
      describe: describeFn,
      suite: describeFn,
      mock,
      before: (...args) => {
        const fn = parseHookFn(args);
        if (typeof fn === 'function') currentSuite.before.push(fn);
      },
      after: (...args) => {
        const fn = parseHookFn(args);
        if (typeof fn === 'function') currentSuite.after.push(fn);
      },
      beforeEach: (...args) => {
        const fn = parseHookFn(args);
        if (typeof fn === 'function') currentSuite.beforeEach.push(fn);
      },
      afterEach: (...args) => {
        const fn = parseHookFn(args);
        if (typeof fn === 'function') currentSuite.afterEach.push(fn);
      }
    };

    const noExternalWork = path.resolve(process.cwd(), 'tests/support/no-external-work.ts');
    if (existsSync(noExternalWork)) {
      await import(pathToFileURL(noExternalWork).href);
    }

    for (const testFile of testFiles) {
      currentFile = testFile;
      currentFileName = path.resolve(process.cwd(), testFile);
      currentIndex = 0;
      await import(pathToFileURL(currentFileName).href);
    }

    const hasOnly = tests.some(entry => entry.only);
    this.suites = suites;
    this.tests = hasOnly
      ? tests.map(entry => (entry.only ? entry : { ...entry, skip: true }))
      : tests;
    this.loaded = true;
  }

  async runBeforeHooks() {
    if (this.beforeRan) return;
    this.beforeRan = true;
    try {
      for (const suite of this.suites) {
        if (suite.skip || suite.todo) continue;
        for (const fn of suite.before) {
          await fn();
        }
      }
    } catch (error) {
      this.beforeRan = false;
      throw error;
    }
  }

  async runAfterHooks() {
    if (!this.beforeRan) return;
    this.beforeRan = false;
    let firstError;
    for (let suiteIndex = this.suites.length - 1; suiteIndex >= 0; suiteIndex -= 1) {
      const suite = this.suites[suiteIndex];
      if (suite.skip || suite.todo) continue;
      for (let hookIndex = suite.after.length - 1; hookIndex >= 0; hookIndex -= 1) {
        try {
          await suite.after[hookIndex]();
        } catch (error) {
          firstError ??= error;
        }
      }
    }
    if (firstError !== undefined) throw firstError;
  }

  async executeTest(test) {
    const afterCallbacks = [];
    const ctx = {
      name: test.shortName,
      fullName: test.name,
      diagnostic() {},
      after(fn) {
        if (typeof fn === 'function') afterCallbacks.push(fn);
      },
      skip() {},
      todo() {},
      async test(...args) {
        const parsed = parseRegistrationArgs(args);
        if (parsed.opts.skip || parsed.opts.todo || typeof parsed.fn !== 'function') return;
        const subAfter = [];
        const subCtx = {
          name: parsed.name,
          fullName: test.name ? `${test.name} > ${parsed.name}` : parsed.name,
          diagnostic() {},
          after(fn) {
            if (typeof fn === 'function') subAfter.push(fn);
          },
          skip() {},
          todo() {},
          test: ctx.test
        };
        try {
          await parsed.fn(subCtx);
        } finally {
          for (let index = subAfter.length - 1; index >= 0; index -= 1) {
            await subAfter[index]();
          }
        }
      }
    };

    const started = performance.now();
    let failureError;
    try {
      for (const suite of test.suiteChain) {
        for (const fn of suite.beforeEach) {
          await fn(ctx);
        }
      }
      await test.fn(ctx);
    } catch (error) {
      failureError = error;
    } finally {
      for (let index = afterCallbacks.length - 1; index >= 0; index -= 1) {
        try {
          await afterCallbacks[index]();
        } catch (error) {
          failureError ??= error;
        }
      }
      for (let suiteIndex = test.suiteChain.length - 1; suiteIndex >= 0; suiteIndex -= 1) {
        const suite = test.suiteChain[suiteIndex];
        for (let hookIndex = suite.afterEach.length - 1; hookIndex >= 0; hookIndex -= 1) {
          try {
            await suite.afterEach[hookIndex](ctx);
          } catch (error) {
            failureError ??= error;
          }
        }
      }
    }
    const timeSpentMs = Math.max(0, Math.round(performance.now() - started));
    if (failureError !== undefined) {
      return {
        id: test.id,
        name: test.name,
        timeSpentMs,
        fileName: test.fileName,
        status: TestStatus.Failed,
        failureMessage: formatError(failureError)
      };
    }
    return {
      id: test.id,
      name: test.name,
      timeSpentMs,
      fileName: test.fileName,
      status: TestStatus.Success
    };
  }

  async dryRun(options) {
    const ns = this.namespace();
    ns[INSTRUMENTER_CONSTANTS.ACTIVE_MUTANT] = undefined;
    ns[INSTRUMENTER_CONSTANTS.HIT_COUNT] = undefined;
    ns[INSTRUMENTER_CONSTANTS.HIT_LIMIT] = undefined;
    ns[INSTRUMENTER_CONSTANTS.CURRENT_TEST_ID] = undefined;
    try {
      const files = options.testFiles?.length ? options.testFiles : (this.options.nodeTest?.testFiles ?? []);
      await this.ensureLoaded(files);
      await this.runBeforeHooks();
      const results = [];
      for (const test of this.tests) {
        if (test.skip || test.todo) {
          results.push({
            id: test.id,
            name: test.name,
            timeSpentMs: 0,
            fileName: test.fileName,
            status: TestStatus.Skipped
          });
          continue;
        }
        ns[INSTRUMENTER_CONSTANTS.CURRENT_TEST_ID] = test.id;
        const result = await this.executeTest(test);
        ns[INSTRUMENTER_CONSTANTS.CURRENT_TEST_ID] = undefined;
        results.push(result);
        if (result.status === TestStatus.Failed && !options.disableBail) break;
      }
      await this.runAfterHooks();
      return {
        status: DryRunStatus.Complete,
        tests: results,
        mutantCoverage: ns[INSTRUMENTER_CONSTANTS.MUTATION_COVERAGE_OBJECT]
      };
    } catch (error) {
      return {
        status: DryRunStatus.Error,
        errorMessage: formatError(error)
      };
    } finally {
      ns[INSTRUMENTER_CONSTANTS.CURRENT_TEST_ID] = undefined;
    }
  }

  async mutantRun(options) {
    const ns = this.namespace();
    const files = this.options.nodeTest?.testFiles ?? [];
    try {
      if (!this.loaded && options.mutantActivation !== 'static') {
        ns[INSTRUMENTER_CONSTANTS.ACTIVE_MUTANT] = undefined;
        ns[INSTRUMENTER_CONSTANTS.HIT_COUNT] = undefined;
        ns[INSTRUMENTER_CONSTANTS.HIT_LIMIT] = undefined;
        ns[INSTRUMENTER_CONSTANTS.CURRENT_TEST_ID] = undefined;
        await this.ensureLoaded(files);
      }

      ns[INSTRUMENTER_CONSTANTS.ACTIVE_MUTANT] = options.activeMutant.id;
      ns[INSTRUMENTER_CONSTANTS.HIT_COUNT] = 0;
      ns[INSTRUMENTER_CONSTANTS.HIT_LIMIT] = options.hitLimit;
      ns[INSTRUMENTER_CONSTANTS.CURRENT_TEST_ID] = undefined;

      if (!this.loaded) {
        try {
          await this.ensureLoaded(files);
        } catch (error) {
          const timeout = determineHitLimitReached(ns[INSTRUMENTER_CONSTANTS.HIT_COUNT], options.hitLimit);
          if (timeout) return toMutantRunResult(timeout);
          return {
            status: MutantRunStatus.Killed,
            killedBy: ['static-init'],
            failureMessage: formatError(error),
            nrOfTests: 1
          };
        }
      }

      try {
        await this.runBeforeHooks();
      } catch (error) {
        const timeout = determineHitLimitReached(ns[INSTRUMENTER_CONSTANTS.HIT_COUNT], options.hitLimit);
        if (timeout) return toMutantRunResult(timeout);
        return {
          status: MutantRunStatus.Killed,
          killedBy: ['before-hook'],
          failureMessage: formatError(error),
          nrOfTests: 1
        };
      }

      const filter = options.testFilter ? new Set(options.testFilter) : undefined;
      const selected = filter ? this.tests.filter(test => filter.has(test.id)) : this.tests;
      const results = [];
      for (const test of selected) {
        if (test.skip || test.todo) {
          results.push({
            id: test.id,
            name: test.name,
            timeSpentMs: 0,
            fileName: test.fileName,
            status: TestStatus.Skipped
          });
          continue;
        }
        const result = await this.executeTest(test);
        results.push(result);
        if (determineHitLimitReached(ns[INSTRUMENTER_CONSTANTS.HIT_COUNT], options.hitLimit)) break;
        if (result.status === TestStatus.Failed && !options.disableBail) break;
      }

      const hitLimitResult = determineHitLimitReached(ns[INSTRUMENTER_CONSTANTS.HIT_COUNT], options.hitLimit);
      if (hitLimitResult) return toMutantRunResult(hitLimitResult);
      return toMutantRunResult({ status: DryRunStatus.Complete, tests: results });
    } finally {
      ns[INSTRUMENTER_CONSTANTS.ACTIVE_MUTANT] = undefined;
      ns[INSTRUMENTER_CONSTANTS.HIT_COUNT] = undefined;
      ns[INSTRUMENTER_CONSTANTS.HIT_LIMIT] = undefined;
      ns[INSTRUMENTER_CONSTANTS.CURRENT_TEST_ID] = undefined;
    }
  }

  async dispose() {
    await this.runAfterHooks().catch(() => {});
  }
}

export const strykerPlugins = [declareClassPlugin(PluginKind.TestRunner, 'node-test', NodeTestRunner)];
