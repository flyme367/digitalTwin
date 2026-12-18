export function histogramBins(values: number[], method: string) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return [];
  const min = sorted[0]!, max = sorted.at(-1)!;
  const single = () => [{ name: min === max ? String(min) : `${min}–${max}`,
    value: sorted.length, min, max, histogramValues: sorted }];
  const span = max - min;
  if (span <= 0 || !Number.isFinite(span)) return single();
  const quantile = (fraction: number) => {
    const at = fraction * (sorted.length - 1), low = Math.floor(at);
    return sorted[low]! + (sorted[Math.ceil(at)]! - sorted[low]!) * (at - low);
  };
  let count = Math.ceil(Math.sqrt(sorted.length));
  if (method === "sturges") count = Math.ceil(Math.log2(sorted.length)) + 1;
  else if (method === "rice") count = Math.ceil(2 * Math.cbrt(sorted.length));
  else if (method === "scott" || method === "fd" || method === "freedmanDiaconis") {
    let width: number;
    if (method === "scott") {
      const mean = sorted.reduce((sum, value) => sum + (value - min) / span / sorted.length, 0);
      const variance = sorted.reduce((sum, value) => sum + ((value - min) / span - mean) ** 2, 0);
      width = 3.5 * Math.sqrt(variance / (sorted.length - 1)) / Math.cbrt(sorted.length);
    } else {
      width = 2 * ((quantile(0.75) - quantile(0.25)) / span) / Math.cbrt(sorted.length);
    }
    if (width > 0) count = Math.ceil(1 / width);
  }
  const approximateStep = span / Math.max(1, Math.min(50, count));
  const base = 10 ** Math.floor(Math.log10(approximateStep));
  const ratio = approximateStep / base;
  const step = base * (ratio >= Math.sqrt(50) ? 10 : ratio >= Math.sqrt(10) ? 5 : ratio >= Math.SQRT2 ? 2 : 1);
  if (!(step > 0) || !Number.isFinite(step)) return single();
  // A decimal cut such as 0.3 belongs to the upper bin even if 0.3 / 0.1 rounds down.
  const quotient = (value: number) => Number((value / step).toPrecision(15));
  const first = Math.floor(quotient(min));
  const last = Math.max(first + 1, Math.ceil(quotient(max)));
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) return single();
  const boundary = (index: number) => Number((index * step).toPrecision(15));
  if (!Number.isFinite(boundary(first)) || !Number.isFinite(boundary(last))) return single();
  count = last - first;
  const bins = Array.from({ length: count }, (_, index) => ({
    min: boundary(first + index), max: boundary(first + index + 1), samples: [] as number[],
  }));
  for (const value of sorted) {
    const index = Math.max(0, Math.min(count - 1, Math.floor(quotient(value)) - first));
    bins[index]!.samples.push(value);
  }
  return bins.map(bin => ({ name: `${bin.min}–${bin.max}`, value: bin.samples.length,
    min: bin.min, max: bin.max, histogramValues: bin.samples }));
}
