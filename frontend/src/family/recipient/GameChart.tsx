import { useTranslation } from "react-i18next";
import { CartesianGrid, Line, LineChart, ReferenceArea, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

/** График основной метрики игры с полосой личной нормы (ТЗ 6.1). Грузится лениво. */
export default function GameChart({
  points,
  band,
  integer = false,
}: {
  points: { day: string; value: number | null }[];
  band: { low: number; high: number } | null;
  integer?: boolean;
}) {
  const { i18n } = useTranslation();
  const format = new Intl.DateTimeFormat(i18n.language === "ky" ? "ky-KG" : "ru-RU", { day: "numeric", month: "short" });
  return (
    <div className="h-48 w-full" aria-hidden="true">
      <ResponsiveContainer>
        <LineChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: -16 }}>
          <CartesianGrid stroke="var(--color-line)" vertical={false} />
          {band && <ReferenceArea y1={band.low} y2={band.high} fill="var(--color-level-ok-bg)" fillOpacity={0.9} ifOverflow="extendDomain" />}
          <XAxis dataKey="day" tickFormatter={(d: string) => format.format(new Date(d))} minTickGap={32} stroke="var(--color-ink-muted)" fontSize={14} />
          <YAxis domain={["auto", "auto"]} allowDecimals={!integer} stroke="var(--color-ink-muted)" fontSize={14} />
          <Tooltip labelFormatter={(d) => format.format(new Date(String(d)))} />
          <Line type="monotone" dataKey="value" stroke="var(--color-primary)" strokeWidth={2} dot={{ r: 2 }} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
