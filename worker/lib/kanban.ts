// Pure helpers for card ordering.

/**
 * Computes a fractional position for inserting at `index` among `positions`
 * (ascending, excluding the card being moved). Returns `null` when the gap is too
 * small and the column should be renumbered first.
 */
export function positionForIndex(positions: number[], index: number | undefined): number | null {
	const n = positions.length;
	const i = index === undefined || !Number.isFinite(index) ? n : Math.max(0, Math.min(n, Math.floor(index)));
	if (n === 0) return 1024;
	if (i === 0) return positions[0] - 1024;
	if (i === n) return positions[n - 1] + 1024;
	const before = positions[i - 1];
	const after = positions[i];
	const mid = (before + after) / 2;
	if (!(after - before > 1e-6) || mid === before || mid === after) return null;
	return mid;
}

/** Evenly spaced positions for renumbering a column. */
export function renumber(count: number): number[] {
	return Array.from({ length: count }, (_, i) => (i + 1) * 1024);
}
