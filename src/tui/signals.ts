/**
 * tui/signals.ts
 *
 * Narrow type for the object that receives process signals. Tests inject a
 * fake emitter so they never send a real SIGINT to the test runner.
 */

export type SignalTarget = Pick<NodeJS.Process, 'on' | 'removeListener'>;
