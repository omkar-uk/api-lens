/**
 * constants.ts
 *
 * Shared constants exported by the CLI and used across modules.
 * Kept in a separate file so tests can import ExitCode without
 * triggering Commander's parseAsync side-effect.
 */

export enum ExitCode {
  SUCCESS = 0,
  CONTRACT_FAILURE = 1,
  TOOL_ERROR = 2,
}
