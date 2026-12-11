type Interval = { lower: number; upper: number };

function spending(total: number, alpha: number) {
  return Math.log(2 / alpha) + Math.log(total) + Math.log(total + 1);
}

function divergence(p: number, q: number) {
  return (
    (p === 0 ? 0 : p * Math.log(p / q)) + (p === 1 ? 0 : (1 - p) * Math.log((1 - p) / (1 - q)))
  );
}

export function rateInterval(bad: number, total: number, alpha: number): Interval {
  if (!total) return { lower: 0, upper: 1 };
  const p = bad / total;
  const limit = spending(total, alpha) / total;
  let lower = 0;
  let left = p;
  let right = p;
  let upper = 1;
  for (let i = 0; i < 40; i++) {
    const low = (lower + left) / 2;
    const high = (right + upper) / 2;
    if (divergence(p, low) > limit) lower = low;
    else left = low;
    if (divergence(p, high) > limit) upper = high;
    else right = high;
  }
  return { lower, upper };
}

export function quantileInterval(
  edges: readonly number[],
  counts: readonly number[],
  alpha: number,
): Interval {
  const total = counts.reduce((sum, count) => sum + count, 0);
  if (!total) return { lower: 0, upper: Infinity };
  const epsilon = Math.sqrt(spending(total, alpha) / (2 * total));
  let cumulative = 0;
  let lower = 0;
  let upper = Infinity;
  let foundLower = false;
  for (const [index, count] of counts.entries()) {
    cumulative += count;
    if (!foundLower && cumulative / total + epsilon >= 0.75) {
      lower = edges[index - 1] ?? 0;
      foundLower = true;
    }
    if (cumulative / total - epsilon >= 0.75) {
      upper = edges[index] ?? Infinity;
      break;
    }
  }
  return { lower, upper };
}

export function difference(candidate: Interval, stable: Interval): Interval {
  return { lower: candidate.lower - stable.upper, upper: candidate.upper - stable.lower };
}
