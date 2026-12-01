import { useTranslation } from "react-i18next";
import { CartesianGrid, Line, LineChart, ReferenceArea, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

/** График основной метрики игры с полосой личной нормы (ТЗ 6.1). Грузится лениво. */
export default function GameChart({
  points,
  band,
  integer = false,
  range,
  hasExcluded = false,
  name,
}: {
  points: { day: number; value: number | null; excluded?: number | null }[];
  band?: { low: number; high: number } | null;
  integer?: boolean;
  range?: [number, number];
  hasExcluded?: boolean;
  name: string;
}) {
  const { t, i18n } = useTranslation();
  const format = new Intl.DateTimeFormat(i18n.language === "ky" ? "ky-KG" : "ru-RU", { day: "numeric", month: "short", timeZone: "UTC" });
  return (
    <div className="h-48 w-full" aria-hidden="true">
      <ResponsiveContainer>
        <LineChart accessibilityLayer={false} data={points} margin={{ top: 8, right: 12, bottom: 0, left: -16 }}>
          <CartesianGrid stroke="var(--color-line)" vertical={false} />
          {band && <ReferenceArea y1={band.low} y2={band.high} fill="var(--color-level-ok-bg)" fillOpacity={0.9} ifOverflow="extendDomain" />}
          <XAxis dataKey="day" type="number" domain={["dataMin", "dataMax"]} scale="utc" tickFormatter={(d: number) => format.format(d)} minTickGap={32} stroke="var(--color-ink-muted)" fontSize={14} />
          <YAxis domain={range ?? ["auto", "auto"]} allowDecimals={!integer} stroke="var(--color-ink-muted)" fontSize={14} />
          <Tooltip labelFormatter={(d) => format.format(Number(d))} />
          <Line type="monotone" dataKey="value" name={name} stroke="var(--color-primary)" strokeWidth={2} dot={points.length <= 30 ? { r: 2 } : false} connectNulls isAnimationActive={false} />
          {hasExcluded && <Line dataKey="excluded" name={t("family.games.excluded")} stroke="none" dot={{ r: 3, fill: "var(--color-ink-muted)" }} isAnimationActive={false} />}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
