import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "#/components/ui/chart";
import type { ChartConfig } from "#/components/ui/chart";

export interface OutcomePoint {
  at: string;
  ok: number;
  unregistered: number;
  rate_limited: number;
  transient: number;
  rejected: number;
}

/**
 * Outcomes are states, not categories, so each keeps one meaning-bearing
 * color everywhere it appears: green delivered, gray gone (ordinary churn),
 * violet held back by policy, amber retryable, red refused. The legend and
 * the per-bar tooltip name every segment, so color is never the only cue.
 */
export const OUTCOME_CONFIG = {
  ok: { label: "Delivered", color: "#00c264" },
  unregistered: { label: "Unregistered", color: "#71717a" },
  rate_limited: { label: "Rate limited", color: "#8b8cf6" },
  transient: { label: "Transient", color: "#f59e0b" },
  rejected: { label: "Rejected", color: "#ef4444" },
} satisfies ChartConfig;

const OUTCOME_KEYS = Object.keys(OUTCOME_CONFIG) as Array<keyof typeof OUTCOME_CONFIG>;

function formatTick(at: string, bucket: "hour" | "day"): string {
  const date = new Date(at);
  return bucket === "hour"
    ? date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" })
    : date.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

/** Messages per hour or day, stacked by outcome. Times are UTC, like the quotas. */
export function OutcomeChart({
  data,
  bucket,
}: {
  data: Array<OutcomePoint>;
  bucket: "hour" | "day";
}) {
  return (
    <ChartContainer config={OUTCOME_CONFIG} className="aspect-auto h-64 w-full">
      <BarChart data={data} margin={{ left: 4, right: 4 }}>
        <CartesianGrid vertical={false} strokeOpacity={0.15} />
        <XAxis
          dataKey="at"
          tickLine={false}
          axisLine={false}
          minTickGap={24}
          tickFormatter={(value: string) => formatTick(value, bucket)}
        />
        <YAxis tickLine={false} axisLine={false} width={40} allowDecimals={false} />
        <ChartTooltip
          cursor={{ fillOpacity: 0.08 }}
          content={
            <ChartTooltipContent
              labelFormatter={(_, payload) => {
                const at = payload[0]?.payload?.at as string | undefined;
                return at ? `${formatTick(at, bucket)} UTC` : "";
              }}
            />
          }
        />
        <ChartLegend content={<ChartLegendContent />} />
        {OUTCOME_KEYS.map((key, index) => (
          <Bar
            key={key}
            dataKey={key}
            stackId="outcome"
            fill={`var(--color-${key})`}
            stroke="var(--card)"
            strokeWidth={1}
            radius={index === OUTCOME_KEYS.length - 1 ? [4, 4, 0, 0] : 0}
          />
        ))}
      </BarChart>
    </ChartContainer>
  );
}
