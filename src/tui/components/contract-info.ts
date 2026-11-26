/**
 * components/contract-info.ts — the contract currently being executed.
 */

import type { UiState } from '../state.js';
import { GUTTER, sectionHeading, truncateMiddleFor, type ViewContext } from '../layout.js';
import { padEndVisible, sanitizeUntrusted, visibleWidth } from '../text.js';

function endpointLine(context: ViewContext, method: string, endpoint: string): string {
  const { theme } = context;
  const labelWidth = context.width < 60 ? 12 : 16;
  const available = Math.max(8, context.width - GUTTER.length - labelWidth);
  const methodWidth = visibleWidth(method) + 1;
  const path = truncateMiddleFor(
    context,
    sanitizeUntrusted(endpoint),
    Math.max(4, available - methodWidth)
  );
  return (
    GUTTER +
    padEndVisible(theme.muted('Endpoint'), labelWidth) +
    theme.method(method, sanitizeUntrusted(method)) +
    ' ' +
    theme.info(path)
  );
}

export function renderContractInfo(state: UiState, context: ViewContext): string[] {
  const { theme } = context;
  const lines: string[] = [sectionHeading(context, 'Contract')];

  if (!state.contract) {
    const file = state.contractFile ?? 'waiting for contract';
    lines.push(
      GUTTER +
        padEndVisible(theme.muted('Contract'), 16) +
        theme.secondary(
          truncateMiddleFor(context, sanitizeUntrusted(file), Math.max(8, context.width - 18))
        )
    );
    return lines;
  }

  const contract = state.contract;
  const labelWidth = context.width < 60 ? 12 : 16;
  const valueWidth = Math.max(8, context.width - GUTTER.length - labelWidth);

  if (context.compact) {
    lines.push(endpointLine(context, contract.method, contract.endpoint));
    lines.push(
      GUTTER +
        padEndVisible(theme.muted('Spec'), labelWidth) +
        theme.schema(truncateMiddleFor(context, sanitizeUntrusted(contract.specFile), valueWidth))
    );
    return lines;
  }

  lines.push(
    GUTTER +
      padEndVisible(theme.muted('Specification'), labelWidth) +
      theme.schema(truncateMiddleFor(context, sanitizeUntrusted(contract.specFile), valueWidth))
  );
  lines.push(
    GUTTER +
      padEndVisible(theme.muted('Contract'), labelWidth) +
      theme.secondary(
        truncateMiddleFor(context, sanitizeUntrusted(contract.contractFile), valueWidth)
      )
  );
  lines.push(endpointLine(context, contract.method, contract.endpoint));

  const queryWord = contract.fixtureCount === 1 ? 'SOQL query' : 'SOQL queries';
  const fixtureText =
    contract.fixtureCount === 0 ? 'none' : `${contract.fixtureCount} ${queryWord}`;
  lines.push(
    GUTTER + padEndVisible(theme.muted('Fixtures'), labelWidth) + theme.secondary(fixtureText)
  );

  return lines;
}
