export type GateMode = 'cached' | 'always';

export interface Gate {
  name: string;
  mode: GateMode;
  tests: boolean;
  skip?: string;
  kind?: 'sidecars' | 'mutation';
  certifyOnly?: boolean;
}

export const GATES: readonly Gate[] = [
  { name: 'lint', mode: 'cached', tests: false },
  { name: 'typecheck', mode: 'cached', tests: false },
  { name: 'check:fixtures', mode: 'cached', tests: false },
  { name: 'scan:scope', mode: 'cached', tests: false },
  { name: 'extract:artifacts', mode: 'cached', tests: false },
  { name: 'test:unit', mode: 'cached', tests: true },
  { name: 'test:property', mode: 'cached', tests: true },
  { name: 'test:guards', mode: 'cached', tests: true },
  { name: 'check:sidecars', mode: 'always', tests: false, kind: 'sidecars', certifyOnly: true },
  { name: 'test:integration', mode: 'cached', tests: true },
  { name: 'build', mode: 'always', tests: false },
  { name: 'test:e2e', mode: 'always', tests: true },
  { name: 'smoke', mode: 'always', tests: false },
  { name: 'mutate', mode: 'always', tests: false, kind: 'mutation', certifyOnly: true }
];
