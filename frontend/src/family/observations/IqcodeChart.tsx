import { useTranslation } from "react-i18next";
import { CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, XAxis, YAxis } from "recharts";

/** Средний балл IQCODE по датам; ответы другого родственника — отдельной линией (ТЗ 8.15.1). Грузится лениво. */
export default function IqcodeChart({ points, you, other }: { points: { day: string; mine: number | null; other: number | null }[]; you: string; other: string }) {
  const { i18n } = useTranslation();
  const format = new Intl.DateTimeFormat(i18n.language === "ky" ? "ky-KG" : "ru-RU", { day: "numeric", month: "short", year: "2-digit" });
  return (
    <div className="h-56 w-full" aria-hidden="true">
      <ResponsiveContainer>
        <LineChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: -16 }}>
          <CartesianGrid stroke="var(--color-line)" vertical={false} />
          <ReferenceLine y={3.31} stroke="var(--color-level-notable-fg)" strokeDasharray="4 4" />
          <XAxis dataKey="day" tickFormatter={(d: string) => format.format(new Date(d))} stroke="var(--color-ink-muted)" fontSize={14} />
          <YAxis domain={[1, 5]} ticks={[1, 2, 3, 4, 5]} stroke="var(--color-ink-muted)" fontSize={14} />
          <Legend />
          <Line name={you} dataKey="mine" stroke="var(--color-primary)" strokeWidth={2.5} connectNulls isAnimationActive={false} />
          <Line name={other} dataKey="other" stroke="var(--color-lake)" strokeWidth={2} strokeDasharray="6 4" connectNulls isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
