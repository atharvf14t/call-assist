'use client';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

const tip = {
  background: 'var(--popover)',
  border: '1px solid var(--border)',
  borderRadius: 12,
  fontSize: 12,
  boxShadow: '0 8px 24px rgb(0 0 0 / 0.12)',
} as const;

export function CallsChart({
  data,
}: {
  data: { label: string; calls: number; afterHours: number }[];
}) {
  return (
    <div className="h-64 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ left: -20, right: 8, top: 8 }}>
          <defs>
            <linearGradient id="gCalls" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#10b981" stopOpacity={0.35} />
              <stop offset="100%" stopColor="#10b981" stopOpacity={0} />
            </linearGradient>
            <linearGradient id="gAfter" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#0b2545" stopOpacity={0.35} />
              <stop offset="100%" stopColor="#0b2545" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
          <XAxis
            dataKey="label"
            tickLine={false}
            axisLine={false}
            tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
            interval="preserveStartEnd"
            minTickGap={28}
          />
          <YAxis
            allowDecimals={false}
            tickLine={false}
            axisLine={false}
            tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
          />
          <Tooltip contentStyle={tip} cursor={{ stroke: 'var(--border)' }} />
          <Area
            type="monotone"
            dataKey="calls"
            name="Calls"
            stroke="#10b981"
            strokeWidth={2.5}
            fill="url(#gCalls)"
          />
          <Area
            type="monotone"
            dataKey="afterHours"
            name="After hours"
            stroke="#5b7bb0"
            strokeWidth={2}
            fill="url(#gAfter)"
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

const FUNNEL_COLORS = ['#0b2545', '#1e4a7a', '#2f7d8c', '#18a678', '#10b981'];
export function FunnelChart({ data }: { data: { label: string; count: number }[] }) {
  return (
    <div className="h-64 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ left: 12, right: 24, top: 4, bottom: 4 }}>
          <XAxis type="number" hide />
          <YAxis
            type="category"
            dataKey="label"
            width={110}
            tickLine={false}
            axisLine={false}
            tick={{ fontSize: 12, fill: 'var(--foreground)' }}
          />
          <Tooltip contentStyle={tip} cursor={{ fill: 'var(--muted)' }} />
          <Bar
            dataKey="count"
            radius={[0, 8, 8, 0]}
            label={{ position: 'right', fontSize: 12, fill: 'var(--foreground)' }}
          >
            {data.map((_, i) => (
              <Cell key={i} fill={FUNNEL_COLORS[i % FUNNEL_COLORS.length]} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
