import { useTranslation } from "react-i18next";
import { CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, XAxis, YAxis } from "recharts";

/** Средний балл IQCODE. Линия соединяет ответы одного родственника, остальные ответы — отдельные точки. */
export default function IqcodeChart({ points, you, other }: { points: { day: string; mine: number | null; other: number | null }[]; you: string; other: string }) {
  const { i18n } = useTranslation();
  const format = new Intl.DateTimeFormat(i18n.language === "ky" ? "ky-KG" : "ru-RU", { day: "numeric", month: "short", year: "2-digit" });
  return (
    <div className="h-56 w-full min-w-0" aria-hidden="true">
      <ResponsiveContainer>
        <LineChart data={points} accessibilityLayer={false} margin={{ top: 8, right: 8, bottom: 0, left: -16 }}>
          <CartesianGrid stroke="var(--color-line)" vertical={false} />
          <ReferenceLine y={3.31} stroke="var(--color-level-notable-fg)" strokeDasharray="4 4" />
          <XAxis dataKey="day" tickFormatter={(d: string) => format.format(new Date(d))} stroke="var(--color-ink-muted)" fontSize={16} padding={{ left: 16, right: 16 }} />
          <YAxis domain={[1, 5]} ticks={[1, 2, 3, 4, 5]} stroke="var(--color-ink-muted)" fontSize={16} />
          <Legend />
          {points.some((p) => p.mine != null) && <Line name={you} dataKey="mine" stroke="var(--color-primary)" strokeWidth={2.5} connectNulls isAnimationActive={false} />}
          {points.some((p) => p.other != null) && (
            <Line name={other} dataKey="other" stroke="var(--color-lake)" strokeWidth={0} legendType="circle"
              dot={{ r: 4, fill: "var(--color-lake)", stroke: "var(--color-paper)", strokeWidth: 1 }} isAnimationActive={false} />
          )}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
