/** Phases that more than one command runs. Their steps live in src/pipeline/steps/. */
export type SharedPhase =
  'contract' | 'contract-validation' | 'spec' | 'route' | 'authentication' | 'fixtures';

export type ValidationPhase =
  | SharedPhase
  | 'variables'
  | 'prepare-metrics'
  | 'request'
  | 'collect-metrics'
  | 'response-validation'
  | 'report';

/** Extend this union with phases only `generate` runs. */
export type GenerationPhase = SharedPhase;

export type Phase = ValidationPhase | GenerationPhase;
