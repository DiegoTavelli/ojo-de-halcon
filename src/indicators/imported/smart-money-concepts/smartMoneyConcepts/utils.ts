// Utility functions for Smart Money Concepts indicator

export function highest(values: number[], length: number): number {
  if (values.length < length) return Math.max(...values);
  return Math.max(...values.slice(-length));
}

export function lowest(values: number[], length: number): number {
  if (values.length < length) return Math.min(...values);
  return Math.min(...values.slice(-length));
}

export function average(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
} 