import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Link, type LinkProps } from "react-router";

import { elderButtonClass, type ElderSize, type ElderVariant } from "./elderButtonClass";

export function BigButton({
  variant,
  size,
  className,
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ElderVariant; size?: ElderSize; children: ReactNode }) {
  return <button type={type} className={elderButtonClass(variant, className, size)} {...rest} />;
}

export function BigLink({ variant, className, size, ...rest }: LinkProps & { variant?: ElderVariant; size?: ElderSize }) {
  return <Link className={elderButtonClass(variant, className, size)} {...rest} />;
}
