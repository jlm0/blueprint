# Testing Blueprint

A command certifies a change. An agent only explores. Anything that an agent finds becomes a failing test first. The input hash decides what runs again, not a person or an agent. Blueprint has no CI, so each gate runs on the local machine before a release.

## What a change needs

| The change touches | It needs |
| --- | --- |
| Pure logic in `src/core`: parsers, validators, lints, migrations, naming, the compiler | A unit test. A parser, a validator, a migration step, or a naming rule also gets a property test. `npm run mutate -- <file>` shows each mutant that the tests of the file do not kill. |
| A contract rule or a style rule | One must-fail case and one control case in `tests/guards/rule-fixtures.test.ts`, and an error text that ends with `Fix:` and the exact change |
| An MCP operation, the serve runtime, the validation worker, or a file watcher | An integration test |
| The canvas, capture, or another browser surface | A browser test in `tests/e2e`, and the smoke test stays green |
| The schema of a sidecar file | A migration step with a recorded `input` and `expected` folder under `tests/data/migrations/<from>-to-<to>`, and the sidecar check |
| An error text, a tool text, a skill, or a README claim | The guards |
| A fixture or the starter | `npm run check:fixtures` |

A bug fix gets its test at the lowest level where the test can fail for that bug. If no test can fail at that level, go up one level.

## Suites

| Folder | What belongs in it | Script | Time |
| --- | --- | --- | --- |
| `tests/unit` | Pure logic in one process | `npm run test:unit` | about 6 s |
| `tests/property` | Properties over generated input | `npm run test:property` | about 10 s |
| `tests/guards` | Checks that keep docs, tool texts, scripts, and config in step with the code | `npm run test:guards` | about 22 s |
| `tests/integration` | Workers, child processes, servers, file watchers, and MCP operations | `npm run test:integration` | about 110 s |
| `tests/e2e` | Browser tests (canvas, capture, rendered audit, and primitive stress), and the browser smoke in `tests/e2e/smoke.ts` | `npm run test:e2e`, `npm run smoke` | about 100 s and 23 s |

`tests/support` holds shared helpers. `tests/data` holds recorded inputs: migration steps, golden compiler output, and fixtures for the guards. Set `BLUEPRINT_UPDATE_GOLDEN=1` to write the golden output again, and review the diff.

The unit and property suites load `tests/support/no-external-work.ts`. That file throws when a test starts a worker thread, a child process, or a server. Put such a test in `tests/integration`.

Times are from one machine at a low load. The sidecar check takes about 30 s for 6 sidecars.

## Commands

`npm run verify` runs lint, typecheck, `check:fixtures`, the unit, property, guard, and integration suites, `extract:artifacts`, and `scan:scope` through Turborepo. The integration suite depends on `build`, so verify also builds. It runs one task at a time and continues after a failure. Turborepo caches each passed task on its input hash and replays the pass when the hash is the same. A failed task has no cache entry, so it runs again. The exit code is 0 only when each task passes. A cold run takes about 2 to 3.5 minutes. A fully cached run takes less than 1 s.

`npm run e2e` runs `build`, the browser tests, and the smoke test, in that order, with no cache. It stops at the first failure and exits with a code that is not 0.

`npm run check:sidecars` runs a dry migrate on frozen copies of local sidecars and fails on an error that the baseline does not hold. Only certify runs it as a gate. Add `-- --accept-sidecars` to take a new baseline from each live sidecar.

`npm run certify` runs each gate in `src/scripts/certify-gates.ts`, cheapest first: each task of verify, the sidecar check, `build`, the browser tests, the smoke test, and the mutation tests. A gate with a cache entry replays it. `build`, the sidecar check, the browser tests, the smoke test, and the mutation tests always run with no cache. certify stops at the first gate that does not pass. Add `-- --keep-going` to run each gate. Add `-- --accept-sidecars` to pass that flag to the sidecar check. certify ends in one of 2 states:

- `certified`, with exit code 0.
- `stopped`, with exit code 1, and a list of reasons. Each reason ends with `Fix:` and the next step.

An unknown argument gives exit code 2. certify stops for each of these reasons:

- A gate fails, or a gate is flaky.
- A test gate holds a known defect, or prints no `node:test` summary.
- A gate does not run.
- The git tree is not clean, or the commit changes during the run.
- One gate fails or is flaky in 3 runs in sequence. Then a person decides the next step.

After a certified run, certify takes a new baseline from each live sidecar in the list.

`npm run mutate` runs mutation tests with StrykerJS and an in-process `node:test` runner on files under `src/core`. With no argument, it compares the tree with the newer ancestor-ordered commit between the last certified commit in the record and `tests/support/mutation-baseline.json`, uncommitted changes included, and takes these files:

- Each changed file under `src/core`.
- Each file that a changed or deleted direct test file imports now or imported at that commit.
- Each file that a direct test file imports, when that test file imports a changed helper. A helper is a file under `tests/` that is not a test file.
- Each file under `src/core` that the accepted list names at that commit or now, when the list changed.

With neither commit, it takes each file. When comparing against `tests/support/mutation-baseline.json` (before certification advances the record past that baseline), unchanged files under `src/core` referenced only by changed tests or helpers are excluded; existing changed files under `src/core` also mutate only their added or modified lines (unless the accepted list changed for that file, the file only deleted lines, or the file is newly added). Add `-- --since <commit>` to compare with another commit, `-- --all` to take each file, or `-- <file>` to take one file. A file path can be relative to the repo root or absolute. A direct test file is a file in `tests/unit` or `tests/property` that imports the module. Only the direct test files run against the mutants of a file. A file with mutants and no direct test file fails the run. A survivor is a mutant with the status `Survived`, `NoCoverage`, or `Ignored`. `Ignored` counts, because a `// Stryker disable` comment can hide a survivor. The run fails on each survivor that `tests/support/mutation-accepted.json` does not name. It also fails on each entry of that list for a non-partial file of the run that matches no mutant. A guard checks that each entry has a reason of 3 words or more, and that its file and its line text exist. Add `-- --accepted <file>` to read another list. The run writes each survivor with its key to `.blueprint-artifacts/mutation/survivors.json`. The exit code is 0 only when each Stryker run ends with no survivor outside the list and no stale entry. A run with 0 target files passes and prints the total line with 0 files and 0 survivors. Stryker runs one file at a time, with half of the cores. Add `-- --concurrency <n>` to change that.

Each file keeps an incremental file under `.blueprint-artifacts/mutation`. Stryker reuses the result of a mutant when the file and the test files that ran are the same. Before each Stryker run, mutate computes a sha256 digest of the path and the content of each other input. The inputs are the files under `src`, `tests`, `fixtures`, and `starter` that git tracks or does not ignore, and `package-lock.json`. The digest does not hold test files or the target file. When the digest differs from the digest that mutate stored for the file, mutate removes the incremental file. Then Stryker runs each mutant of the file again.

mutate holds the lock `.blueprint-artifacts/mutation/mutate.lock` for the full run. A second run refuses to start while the lock exists, names the lock file, and exits with code 1. mutate removes the lock at the end of a run, after an error, and on SIGINT, SIGTERM, and SIGHUP. certify runs `mutate` with no argument as its last gate.

## Skips and repeats

The same input hash replays the earlier pass. A gate that fails and then passes on the same hash is flaky, and a flaky gate does not pass. certify keeps a record of its last 50 runs in `.blueprint-artifacts/certification/record.json`, and a log of each gate under `.blueprint-artifacts/certification/logs`.

## Known defects

A test for a known defect carries the `todo` option of `node:test`, and its name ends with `(known defect)`. The test runs and shows as failed, and it does not fail verify. certify counts these tests and does not certify while one stays. A property that skips a class of input with a known defect does it with a named predicate. The fix of the defect removes the predicate.

## Property tests

`tests/support/property.ts` runs each property on the real implementation and on a seeded defect. The property takes the implementation as an argument, and it must fail on the seeded defect. The seed and the run count are constants in that file. Set `BLUEPRINT_PROPERTY_SEED` and `BLUEPRINT_PROPERTY_RUNS` to explore with other values. A counterexample from an exploration run becomes a fixed example.

## Inner loop

Do this for each item or fix:

1. Find the levels in the table under "What a change needs".
2. Write the test, and see it fail.
3. Make the change, and see the test pass.
4. Run `npm run verify`.
5. Commit.

After 2 failed attempts, discard the change and plan again one time. After 2 more failed attempts, stop.

## Outer loop

Do this for each feature or batch of fixes:

1. Run the gates.
2. Do one read-only review. For a UI change, a second reviewer reads the screenshots that the smoke test saves under `.blueprint-artifacts/browser-smoke/screenshots`.
3. Triage the findings by reach.
4. Fix each finding through the inner loop.
5. Do at most 2 closure rounds for the whole certification. A defect that a fix makes counts in those rounds.
6. Run `npm run certify`.

The loop ends in one of 2 states: certified, or stopped with a report. A finding on a common path that stays open after round 2 also stops it, and a person decides.

## Limits

- The flake rule reads only the runs of certify. A failure in a verify run is not on record.
- A cached pass covers only the inputs in the hash: tracked files, untracked files that git does not ignore, and the `BLUEPRINT_*` variables. The hash does not hold the Node version, the browser that Playwright installed, or the machine load.
- Some tests assert on wall-clock time. verify runs one task at a time, but a high machine load can still fail them.
- The sidecar check needs the local list `certify.local.json`, in the shape of `certify.local.example.json`. With no list, the gate is skipped, and the record holds the reason. The gate compares frozen copies, so an edit in a live sidecar does not fail it.
- A certify run that a hard kill ends leaves its lock file `.blueprint-artifacts/certification/certify.lock`. The next run refuses to start and names the file to remove.
- The record is local. Git does not track it.
- `npm run mutate` runs only the direct test files of a file. A mutant that only another test file kills counts as a survivor.
- A changed helper takes only the direct test files that import it. A helper that only another helper imports takes no file.
- A change in any input of the digest runs each mutant of each target again. An edit of the accepted list does that too.
- A mutate run that a hard kill ends leaves its lock file `.blueprint-artifacts/mutation/mutate.lock`. The next run refuses to start and names the file to remove.
- The first mutation run of a file is slow. At concurrency 7, `src/core/markup.ts` with 889 mutants took about 130 s, and a second run with no change took about 3 s. `npm run mutate -- --all` took about 54 minutes for 69 files and 14106 mutants, with 26 files skipped because they have no direct test file.
