/**
 * Problems a figure can live with. A `viz` call that can't do what it was
 * asked says so here and the figure carries on without that one thing:
 * nothing in `viz` throws into the figure's script, where one bad argument
 * would stop everything written after it. The frame's entry (index.ts) sends
 * each problem to the page, once, with the line of the figure it came from.
 */

type Sink = (message: string, stack: string | undefined) => void;
let sink: Sink = () => {};

export function onProblem(fn: Sink): void {
  sink = fn;
}

/** Says what was wrong with a call and how to write it, without stopping the figure. */
export function warn(call: string, problem: string, fix: string): void {
  sink(`${call}: ${problem}. ${fix}`, new Error().stack);
}

/** An error caught on its way out of a `viz` call, or of something `viz` ran. */
export function caught(error: unknown): void {
  if (error instanceof Error) sink(`${error.name && error.name !== "Error" ? `${error.name}: ` : ""}${error.message}`, error.stack);
  else sink(typeof error === "string" && error ? error : "Something in the figure’s script failed.", undefined);
}
