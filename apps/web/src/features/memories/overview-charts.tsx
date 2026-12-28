import type { ReactNode } from "react";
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

function useChartPalette() {
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";
  return {
    cursorFill: isDark ? "rgba(250, 250, 250, 0.06)" : "rgba(24, 24, 27, 0.05)",
    gridStroke: isDark ? "#27272a" : "#e4e4e7",
    primaryBar: isDark ? "#fafafa" : "#18181b",
    secondaryBar: isDark ? "#a1a1aa" : "#52525b",
    tick: { fill: isDark ? "#a1a1aa" : "#52525b", fontSize: 11 },
    tooltipStyle: {
      backgroundColor: isDark ? "#18181b" : "#ffffff",
      borderColor: isDark ? "#27272a" : "#e4e4e7",
      borderRadius: "8px",
      color: isDark ? "#fafafa" : "#09090b",
      fontSize: "12px",
    },
  };
}

const formatMemoryCount = (value: unknown) =>
  [value as ReactNode, "Memories"] as [ReactNode, string];

export function ActivityChart({ data }: Readonly<{ data: ActivityPoint[] }>) {
  const palette = useChartPalette();
  return (
    <ResponsiveContainer height={150} width="100%">
      <BarChart data={data} margin={{ left: 0, right: 6 }}>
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
          cursor={{ fill: palette.cursorFill }}
          formatter={formatMemoryCount}
        />
        <Bar dataKey="count" fill={palette.primaryBar} radius={[4, 4, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}

export function TypeDistributionChart({
  data,
}: Readonly<{ data: DistributionPoint[] }>) {
  const palette = useChartPalette();
  return (
    <ResponsiveContainer height={150} width="100%">
      <BarChart
        data={data}
        layout="vertical"
        margin={{ bottom: 0, left: 10, right: 12, top: 0 }}
      >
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
          cursor={{ fill: palette.cursorFill }}
          formatter={formatMemoryCount}
        />
        <Bar dataKey="count" radius={[0, 4, 4, 0]}>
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
}

function lifecycleFill(label: string, primaryBar: string) {
  if (label === "forgotten") {
    return "#71717a";
  }
  return label === "historical" ? "#d97706" : primaryBar;
}

export function LifecycleChart({
  data,
}: Readonly<{ data: DistributionPoint[] }>) {
  const palette = useChartPalette();
  return (
    <ResponsiveContainer height={150} width="100%">
      <BarChart data={data} margin={{ bottom: 0, left: 0, right: 12, top: 4 }}>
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
          cursor={{ fill: palette.cursorFill }}
          formatter={formatMemoryCount}
        />
        <Bar dataKey="count" radius={[4, 4, 0, 0]}>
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
}
