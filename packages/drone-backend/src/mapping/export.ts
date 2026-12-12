/** ASCII PCD and PLY export of occupied cell centres. No PCL dependency. */
import type { Vec3 } from "./math.ts";

function format(point: Vec3): string {
  return `${point.x.toFixed(6)} ${point.y.toFixed(6)} ${point.z.toFixed(6)}`;
}

export function toPcd(points: Vec3[]): string {
  const lines = [
    "# .PCD v0.7 - Point Cloud Data file format",
    "VERSION 0.7",
    "FIELDS x y z",
    "SIZE 4 4 4",
    "TYPE F F F",
    "COUNT 1 1 1",
    `WIDTH ${points.length}`,
    "HEIGHT 1",
    "VIEWPOINT 0 0 0 1 0 0 0",
    `POINTS ${points.length}`,
    "DATA ascii",
    ...points.map(format),
  ];
  return `${lines.join("\n")}\n`;
}

export function toPly(points: Vec3[]): string {
  const lines = [
    "ply",
    "format ascii 1.0",
    `element vertex ${points.length}`,
    "property float x",
    "property float y",
    "property float z",
    "end_header",
    ...points.map(format),
  ];
  return `${lines.join("\n")}\n`;
}
