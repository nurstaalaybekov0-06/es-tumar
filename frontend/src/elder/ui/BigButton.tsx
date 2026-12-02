import type { ComponentPropsWithRef, ReactNode } from "react";
import { Link, type LinkProps } from "react-router";

import { elderButtonClass, type ElderSize, type ElderVariant } from "./elderButtonClass";

export function BigButton({
  variant,
  size,
  className,
  type = "button",
  ...rest
}: ComponentPropsWithRef<"button"> & { variant?: ElderVariant; size?: ElderSize; children: ReactNode }) {
  return <button type={type} className={elderButtonClass(variant, className, size)} {...rest} />;
}

export function BigLink({ variant, className, size, ...rest }: LinkProps & { variant?: ElderVariant; size?: ElderSize }) {
  return <Link className={elderButtonClass(variant, className, size)} {...rest} />;
}

/** Внешняя ссылка того же вида: `tel:`, карта (ТЗ 5.2, 8.9.1). */
export function BigAnchor({ variant, className, size, ...rest }: ComponentPropsWithRef<"a"> & { variant?: ElderVariant; size?: ElderSize }) {
  return <a className={elderButtonClass(variant, className, size)} {...rest} />;
}
