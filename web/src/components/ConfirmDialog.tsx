import { useEffect, useId, useRef } from 'react';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  extraCheckboxLabel?: string;
  extraCheckboxChecked?: boolean;
  onExtraCheckboxChange?: (checked: boolean) => void;
  onConfirm: () => void;
  onClose: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = '确认',
  cancelLabel = '取消',
  destructive = false,
  extraCheckboxLabel,
  extraCheckboxChecked,
  onExtraCheckboxChange,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const checkboxId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Progressive fallback for browsers without closedby="any"
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) dialog.close('');
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className="app-dialog"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={(e) => {
        const dlg = e.currentTarget;
        const val = dlg.returnValue;
        dlg.returnValue = '';
        if (val === 'confirm') {
          onConfirm();
        }
        onClose();
      }}
    >
      <h1 id={titleId}>{title}</h1>
      <p className="muted" style={{ margin: '0 0 0.75rem' }}>
        {description}
      </p>
      {extraCheckboxLabel && onExtraCheckboxChange && (
        <div className="checkbox-row" style={{ marginBlock: '0.5rem' }}>
          <input
            id={checkboxId}
            type="checkbox"
            checked={Boolean(extraCheckboxChecked)}
            onChange={(e) => onExtraCheckboxChange(e.target.checked)}
          />
          <label htmlFor={checkboxId}>{extraCheckboxLabel}</label>
        </div>
      )}
      <form method="dialog" className="dialog-actions">
        <button type="submit" value="cancel" className="btn" autoFocus={destructive}>
          {cancelLabel}
        </button>
        <button
          type="submit"
          value="confirm"
          className={`btn ${destructive ? 'btn-danger' : 'btn-primary'}`}
          autoFocus={!destructive}
        >
          {confirmLabel}
        </button>
      </form>
    </dialog>
  );
}
