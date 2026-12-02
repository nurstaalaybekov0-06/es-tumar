import { useId, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "./Button";
import { ErrorState } from "./states";

/** Опасное действие с подтверждением на месте: «Отмена» в фокусе, Esc закрывает, фокус возвращается на кнопку. */
export function ConfirmAction({ text, action, open, onOpen, onConfirm, onCancel, busy, failed }: {
  text: string;
  action: string;
  open: boolean;
  onOpen: () => void;
  onConfirm: () => void;
  onCancel: () => void;
  busy: boolean;
  failed: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    if (!open && restoreFocus.current) {
      trigger.current?.focus();
      restoreFocus.current = false;
    }
  }, [open]);
  function cancel() {
    restoreFocus.current = true;
    onCancel();
  }
  return (
    <>
      <div hidden={open}>
        <Button ref={trigger} variant="neutral" size="compact" onClick={onOpen} disabled={busy}>
          {action}
        </Button>
      </div>
      {open && (
        <div
          role="group"
          aria-labelledby={id}
          className="flex flex-col gap-3 rounded-md border-2 border-danger bg-danger-soft p-3"
          onKeyDown={(event) => { if (event.key === "Escape" && !busy) cancel(); }}
        >
          <p id={id}>{text}</p>
          {failed && <ErrorState message={t("common.error")} />}
          <div className="flex flex-wrap gap-2">
            <Button variant="neutral" size="compact" onClick={cancel} disabled={busy} autoFocus>
              {t("family.settings.cancel")}
            </Button>
            <Button variant="danger" size="compact" onClick={onConfirm} disabled={busy}>
              {action}
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
