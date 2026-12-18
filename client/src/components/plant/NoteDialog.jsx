import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Loader2 } from 'lucide-react';
import { Field } from './PlantBits';

/**
 * A confirmation that asks for a line of explanation: sending an order back,
 * cancelling a receipt, closing an order short. `required` makes the note a
 * must; `onConfirm` gets the trimmed note.
 */
export default function NoteDialog({
  open, onOpenChange, title, description, label = 'Reason', placeholder, required = false,
  confirmLabel = 'Confirm', variant = 'default', loading = false, onConfirm,
}) {
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) { setNote(''); setError(''); }
  }, [open]);

  const submit = (e) => {
    e.preventDefault();
    if (required && !note.trim()) {
      setError('Write a line so the next person knows why');
      document.getElementById('note-dialog-text')?.focus();
      return;
    }
    onConfirm(note.trim());
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !loading && onOpenChange(v)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4" noValidate>
          <Field label={label} htmlFor="note-dialog-text" required={required} error={error} hint={required ? undefined : 'Optional.'}>
            <Textarea
              id="note-dialog-text" rows={3} maxLength={300} value={note} placeholder={placeholder}
              onChange={(e) => { setNote(e.target.value); setError(''); }} aria-invalid={Boolean(error)}
            />
          </Field>
          <DialogFooter className="[&>button]:h-11 sm:[&>button]:h-10">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={loading}>Back</Button>
            <Button type="submit" variant={variant} disabled={loading}>
              {loading && <Loader2 className="h-4 w-4 animate-spin" />}
              {confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
