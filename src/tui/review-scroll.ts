import type { TuiAction, TuiState, TuiViewport } from "./types.js";

export type ReviewState = Extract<TuiState, { scrollOffset: number }>;

export type ReviewMetrics = {
  readonly pageRows: number;
  readonly maximumOffset: number;
};

/** Keep the last terminal row unused. An overflowing body also needs a range indicator. */
function bodyRowBudget(viewport: TuiViewport, footerRows: number) {
  return Math.max(0, viewport.rows - 1 - footerRows);
}

export function reviewBodyFits(viewport: TuiViewport, footerRows: number) {
  return bodyRowBudget(viewport, footerRows) > 1;
}

export function scrollMetricsFor(
  viewport: TuiViewport,
  bodyRows: number,
  footerRows: number,
): ReviewMetrics {
  const available = bodyRowBudget(viewport, footerRows);
  const pageRows =
    bodyRows > available ? Math.max(0, available - 1) : available;
  return { pageRows, maximumOffset: Math.max(0, bodyRows - pageRows) };
}

/** Movement starts at the visible line even if the previous viewport was narrower. */
export function reviewOffset(
  offset: number,
  metrics: ReviewMetrics,
  action?: Extract<TuiAction, { kind: "move" | "page" }>,
) {
  const clamp = (value: number) =>
    Math.min(metrics.maximumOffset, Math.max(0, value));
  const visible = clamp(offset);
  if (!action) return visible;
  return clamp(
    visible + action.delta * (action.kind === "page" ? metrics.pageRows : 1),
  );
}
