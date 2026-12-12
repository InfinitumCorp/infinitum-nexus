/** Dense linear algebra for filters of at most 7 states. No third-party math library. */

export type Vector = number[];
export type Matrix = number[][];

export function zeros(rows: number, cols = rows): Matrix {
  return Array.from({ length: rows }, () => Array.from({ length: cols }, () => 0));
}

export function identity(n: number): Matrix {
  const out = zeros(n);
  for (let i = 0; i < n; i++) out[i]![i] = 1;
  return out;
}

export function cloneMatrix(a: Matrix): Matrix {
  return a.map((row) => row.slice());
}

export function matVec(a: Matrix, x: Vector): Vector {
  return a.map((row) => row.reduce((sum, value, k) => sum + value * x[k]!, 0));
}

export function matMul(a: Matrix, b: Matrix): Matrix {
  const cols = b[0]?.length ?? 0;
  return a.map((row) => {
    const out = Array.from({ length: cols }, () => 0);
    for (let j = 0; j < cols; j++) {
      let sum = 0;
      for (let k = 0; k < row.length; k++) sum += row[k]! * b[k]![j]!;
      out[j] = sum;
    }
    return out;
  });
}

export function transpose(a: Matrix): Matrix {
  const rows = a.length;
  const cols = a[0]?.length ?? 0;
  const out = zeros(cols, rows);
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) out[j]![i] = a[i]![j]!;
  return out;
}

export function add(a: Matrix, b: Matrix): Matrix {
  return a.map((row, i) => row.map((value, j) => value + b[i]![j]!));
}

export function scale(a: Matrix, factor: number): Matrix {
  return a.map((row) => row.map((value) => value * factor));
}

export function symmetrize(a: Matrix): Matrix {
  const out = cloneMatrix(a);
  for (let i = 0; i < out.length; i++) {
    for (let j = i + 1; j < out.length; j++) {
      const mean = (out[i]![j]! + out[j]![i]!) / 2;
      out[i]![j] = mean;
      out[j]![i] = mean;
    }
  }
  return out;
}

/** Solve A x = b by Gaussian elimination with partial pivoting. */
export function solve(a: Matrix, b: Vector): Vector {
  const n = a.length;
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) if (Math.abs(m[row]![col]!) > Math.abs(m[pivot]![col]!)) pivot = row;
    if (Math.abs(m[pivot]![col]!) < 1e-12) throw new Error("singular innovation covariance");
    if (pivot !== col) {
      const swap = m[col]!;
      m[col] = m[pivot]!;
      m[pivot] = swap;
    }
    const diag = m[col]![col]!;
    for (let row = col + 1; row < n; row++) {
      const factor = m[row]![col]! / diag;
      for (let k = col; k <= n; k++) m[row]![k] = m[row]![k]! - factor * m[col]![k]!;
    }
  }
  const x = Array.from({ length: n }, () => 0);
  for (let row = n - 1; row >= 0; row--) {
    let sum = m[row]![n]!;
    for (let k = row + 1; k < n; k++) sum -= m[row]![k]! * x[k]!;
    x[row] = sum / m[row]![row]!;
  }
  return x;
}

export function invert(a: Matrix): Matrix {
  const n = a.length;
  const columns = identity(n).map((row) => solve(a, row));
  return transpose(columns);
}

/** yᵀ S⁻¹ y. */
export function mahalanobis(y: Vector, s: Matrix): number {
  const solved = solve(s, y);
  return y.reduce((sum, value, i) => sum + value * solved[i]!, 0);
}

export interface Eigen {
  values: number[];
  /** Column i is the eigenvector for values[i]. */
  vectors: Matrix;
}

/** Jacobi eigen-decomposition of a symmetric matrix. */
export function eigenSymmetric(matrix: Matrix): Eigen {
  const n = matrix.length;
  const a = cloneMatrix(matrix);
  const v = identity(n);
  for (let iter = 0; iter < 48; iter++) {
    let p = 0;
    let q = 1;
    let max = 0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const value = Math.abs(a[i]![j]!);
        if (value > max) {
          max = value;
          p = i;
          q = j;
        }
      }
    }
    if (max < 1e-15) break;
    const app = a[p]![p]!;
    const aqq = a[q]![q]!;
    const apq = a[p]![q]!;
    const tau = (aqq - app) / (2 * apq);
    const t = Math.sign(tau || 1) / (Math.abs(tau) + Math.hypot(1, tau));
    const c = 1 / Math.hypot(1, t);
    const s = t * c;
    a[p]![p] = app - t * apq;
    a[q]![q] = aqq + t * apq;
    a[p]![q] = 0;
    a[q]![p] = 0;
    for (let k = 0; k < n; k++) {
      if (k === p || k === q) continue;
      const aik = a[k]![p]!;
      const aiq = a[k]![q]!;
      const nextP = c * aik - s * aiq;
      const nextQ = s * aik + c * aiq;
      a[k]![p] = nextP;
      a[p]![k] = nextP;
      a[k]![q] = nextQ;
      a[q]![k] = nextQ;
    }
    for (let k = 0; k < n; k++) {
      const vip = v[k]![p]!;
      const viq = v[k]![q]!;
      v[k]![p] = c * vip - s * viq;
      v[k]![q] = s * vip + c * viq;
    }
  }
  return { values: a.map((row, i) => row[i]!), vectors: v };
}
