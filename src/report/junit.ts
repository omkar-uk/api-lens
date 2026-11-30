import type { RunOutcome } from '../validation/events.js';

function xml(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function renderJUnit(outcomes: readonly { name: string; outcome: RunOutcome }[]): string {
  const failures = outcomes.filter(({ outcome }) => outcome.exitCode === 1).length;
  const errors = outcomes.filter(({ outcome }) => outcome.exitCode === 2).length;
  const skipped = outcomes.filter(({ outcome }) => outcome.kind === 'skipped').length;
  const cases = outcomes
    .map(({ name, outcome }) => {
      const time = outcome.kind === 'report' ? outcome.report.response_time / 1000 : 0;
      let content = '';
      if (outcome.kind === 'error')
        content = `<error message="${xml(outcome.message)}">${xml(outcome.message)}</error>`;
      else if (outcome.kind === 'skipped') content = `<skipped message="${xml(outcome.reason)}"/>`;
      else if (outcome.exitCode === 2) {
        const message = outcome.report.errors[0]?.message ?? 'Validation tool error';
        content = `<error message="${xml(message)}">${xml(message)}</error>`;
      } else if (!outcome.report.isValid)
        content = outcome.report.errors
          .map(
            (error) =>
              `<failure message="${xml(error.message)}" type="${xml(error.category ?? 'schema')}">${xml(`${error.field}: ${error.message}`)}</failure>`
          )
          .join('');
      return `<testcase name="${xml(name)}" time="${time.toFixed(3)}">${content}</testcase>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites><testsuite tests="${outcomes.length}" failures="${failures}" errors="${errors}" skipped="${skipped}">${cases}</testsuite></testsuites>\n`;
}
