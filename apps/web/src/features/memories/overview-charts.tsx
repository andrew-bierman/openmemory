import { memo, type ReactNode } from "react";
// This module is already loaded exclusively via React.lazy in DashboardOverview;
// dynamic `import("recharts")` here defeats Rollup tree-shaking and bloats
// `charts-vendor` from 406 kB to 656 kB (exceeding the 500 kB bundle budget).
// oxlint-disable-next-line react-doctor/prefer-dynamic-import
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { ActivityPoint, DistributionPoint } from "../../dashboard-model";
import { useTheme } from "../../lib/theme";

const LIGHT_CHART_PALETTE = {
  cursor: { fill: "rgba(24, 24, 27, 0.05)" },
  gridStroke: "#e4e4e7",
  primaryBar: "#18181b",
  secondaryBar: "#52525b",
  tick: { fill: "#52525b", fontSize: 11 },
  tooltipStyle: {
    backgroundColor: "#ffffff",
    borderColor: "#e4e4e7",
    borderRadius: "8px",
    color: "#09090b",
    fontSize: "12px",
  },
};

const DARK_CHART_PALETTE = {
  cursor: { fill: "rgba(250, 250, 250, 0.06)" },
  gridStroke: "#27272a",
  primaryBar: "#fafafa",
  secondaryBar: "#a1a1aa",
  tick: { fill: "#a1a1aa", fontSize: 11 },
  tooltipStyle: {
    backgroundColor: "#18181b",
    borderColor: "#27272a",
    borderRadius: "8px",
    color: "#fafafa",
    fontSize: "12px",
  },
};

const ACTIVITY_CHART_MARGIN = { left: 0, right: 6 };
const TYPE_CHART_MARGIN = { bottom: 0, left: 10, right: 12, top: 0 };
const LIFECYCLE_CHART_MARGIN = { bottom: 0, left: 0, right: 12, top: 4 };
const VERTICAL_BAR_RADIUS: [number, number, number, number] = [4, 4, 0, 0];
const HORIZONTAL_BAR_RADIUS: [number, number, number, number] = [0, 4, 4, 0];

function useChartPalette() {
  const { resolvedTheme } = useTheme();
  return resolvedTheme === "dark" ? DARK_CHART_PALETTE : LIGHT_CHART_PALETTE;
}

const formatMemoryCount = (value: unknown) =>
  [value as ReactNode, "Memories"] as [ReactNode, string];

export const ActivityChart = memo(function ActivityChart({
  data,
}: Readonly<{ data: ActivityPoint[] }>) {
  const palette = useChartPalette();
  return (
    <ResponsiveContainer height={150} width="100%">
      <BarChart data={data} margin={ACTIVITY_CHART_MARGIN}>
        <CartesianGrid stroke={palette.gridStroke} vertical={false} />
        <XAxis
          axisLine={false}
          dataKey="label"
          tick={palette.tick}
          tickLine={false}
          tickMargin={8}
        />
        <YAxis
          allowDecimals={false}
          axisLine={false}
          tick={palette.tick}
          tickLine={false}
        />
        <Tooltip
          contentStyle={palette.tooltipStyle}
          cursor={palette.cursor}
          formatter={formatMemoryCount}
        />
        <Bar
          dataKey="count"
          fill={palette.primaryBar}
          radius={VERTICAL_BAR_RADIUS}
        />
      </BarChart>
    </ResponsiveContainer>
  );
});

export const TypeDistributionChart = memo(function TypeDistributionChart({
  data,
}: Readonly<{ data: DistributionPoint[] }>) {
  const palette = useChartPalette();
  return (
    <ResponsiveContainer height={150} width="100%">
      <BarChart data={data} layout="vertical" margin={TYPE_CHART_MARGIN}>
        <CartesianGrid horizontal={false} stroke={palette.gridStroke} />
        <XAxis
          allowDecimals={false}
          axisLine={false}
          tick={palette.tick}
          type="number"
        />
        <YAxis
          axisLine={false}
          dataKey="label"
          tick={palette.tick}
          tickLine={false}
          type="category"
          width={84}
        />
        <Tooltip
          contentStyle={palette.tooltipStyle}
          cursor={palette.cursor}
          formatter={formatMemoryCount}
        />
        <Bar dataKey="count" radius={HORIZONTAL_BAR_RADIUS}>
          {data.map((point, index) => (
            <Cell
              fill={index % 2 === 0 ? palette.primaryBar : palette.secondaryBar}
              key={point.label}
            />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
});

function lifecycleFill(label: string, primaryBar: string) {
  if (label === "forgotten") {
    return "#71717a";
  }
  return label === "historical" ? "#d97706" : primaryBar;
}

export const LifecycleChart = memo(function LifecycleChart({
  data,
}: Readonly<{ data: DistributionPoint[] }>) {
  const palette = useChartPalette();
  return (
    <ResponsiveContainer height={150} width="100%">
      <BarChart data={data} margin={LIFECYCLE_CHART_MARGIN}>
        <CartesianGrid stroke={palette.gridStroke} vertical={false} />
        <XAxis
          axisLine={false}
          dataKey="label"
          tick={palette.tick}
          tickLine={false}
          tickMargin={8}
        />
        <YAxis
          allowDecimals={false}
          axisLine={false}
          tick={palette.tick}
          tickLine={false}
        />
        <Tooltip
          contentStyle={palette.tooltipStyle}
          cursor={palette.cursor}
          formatter={formatMemoryCount}
        />
        <Bar dataKey="count" radius={VERTICAL_BAR_RADIUS}>
          {data.map((point) => (
            <Cell
              fill={lifecycleFill(point.label, palette.primaryBar)}
              key={point.label}
            />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
});
