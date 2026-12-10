import type { ScanResult } from "../types.js";

const GRADE_COLOR: Record<ScanResult["exposure"]["overallGrade"], string> = {
  A: "#2da44e",
  B: "#6cc644",
  C: "#d4a72c",
  D: "#e16f24",
  F: "#cf222e",
};

export function renderUpgradeHealthBadgeSvg(result: ScanResult): string {
  const grade = result.exposure.overallGrade;
  const color = GRADE_COLOR[grade];
  const label = "upgrade health";
  const value = `${grade} (${String(result.exposure.vulnerableCount)} CVE)`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="20" role="img" aria-label="${label}: ${value}">
  <linearGradient id="s" x2="0" y2="100%">
    <stop offset="0" stop-color="#bbb" stop-opacity=".1"/>
    <stop offset="1" stop-opacity=".1"/>
  </linearGradient>
  <clipPath id="r">
    <rect width="180" height="20" rx="3" fill="#fff"/>
  </clipPath>
  <g clip-path="url(#r)">
    <rect width="98" height="20" fill="#555"/>
    <rect x="98" width="82" height="20" fill="${color}"/>
    <rect width="180" height="20" fill="url(#s)"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">
    <text x="49" y="14">${label}</text>
    <text x="139" y="14">${value}</text>
  </g>
</svg>
`;
}
