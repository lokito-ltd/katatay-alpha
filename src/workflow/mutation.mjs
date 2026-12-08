/** What verify and the turn-end message share about mutation runs. */

/** Seconds reserved for reporting when verify runs under a hook deadline. */
export const MARGIN = 20;

/** Whether the run leaves part of the mutation measurement unproven.
 * Shared by the receipt's summary and the detailed checks report. */
export function mutationIncomplete(outcome, findings) {
  const { counts } = findings;
  return Boolean(findings.partial || outcome === 'nothing' || counts.unproven || counts.statuses.Pending
    || counts.statuses.NoCoverage || counts.statuses.RuntimeError || counts.statuses.CompileError);
}

/** Caught mutants are split into killed and timed out when any timed out, so
 * the parts add up to the caught count. */
export function caughtText({ caught, statuses }) {
  return statuses.Timeout ? `${caught} caught (${statuses.Killed} killed, ${statuses.Timeout} timed out)` : `${caught} caught`;
}

export function mutationReason(outcome, { counts }) {
  return `${outcome === 'nothing' ? 'inconclusive: ' : ''}${counts.total} mutant${counts.total === 1 ? '' : 's'}, ${caughtText(counts)}, ${counts.survived} survived`;
}
