import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Link, type LinkProps } from "react-router";

import { elderButtonClass, type ElderVariant } from "./elderButtonClass";

export function BigButton({
  variant,
  className,
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ElderVariant; children: ReactNode }) {
  return <button type={type} className={elderButtonClass(variant, className)} {...rest} />;
}

export function BigLink({ variant, className, ...rest }: LinkProps & { variant?: ElderVariant }) {
  return <Link className={elderButtonClass(variant, className)} {...rest} />;
}
