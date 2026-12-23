/** The hydrated half of the visual tests (T-719 section 10): client components driven by keyboard. */
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ActionForm,
  Button,
  ConfirmDialog,
  Dialog,
  Field,
  Input,
  Tabs,
  ToastRegion,
  useToast,
} from '../index.js';

function App() {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const toast = useToast();
  return (
    <main id="main">
      <h1>Interactive</h1>
      <Button
        id="open-dialog"
        onClick={() => {
          setOpen(true);
        }}
      >
        Open dialog
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Edit title"
        footer={
          <Button
            onClick={() => {
              setOpen(false);
            }}
          >
            Done
          </Button>
        }
      >
        <Field label="First name">
          <Input />
        </Field>
      </Dialog>
      <Button
        id="open-confirm"
        variant="secondary"
        onClick={() => {
          setConfirm(true);
        }}
      >
        Revoke
      </Button>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Revoke session"
        description="This signs that device out."
        confirmLabel="Revoke session"
        onConfirm={() => {
          setConfirm(false);
          toast({ tone: 'success', title: 'Session revoked' });
        }}
      />
      <Button
        id="toast-success"
        onClick={() => {
          toast({ tone: 'success', title: 'Saved' });
        }}
      >
        Success toast
      </Button>
      <Button
        id="toast-danger"
        onClick={() => {
          toast({ tone: 'danger', title: 'Could not save' });
        }}
      >
        Danger toast
      </Button>
      <Tabs
        label="Sections"
        tabs={[
          { id: 'one', label: 'One', panel: <p>Panel one</p> },
          { id: 'two', label: 'Two', panel: <p>Panel two</p> },
          { id: 'three', label: 'Three', panel: <p>Panel three</p> },
        ]}
      />
      <ActionForm
        submitLabel="Save"
        action={(_previous, data) => {
          const name = (
            typeof data.get('name') === 'string' ? (data.get('name') as string) : ''
          ).trim();
          return Promise.resolve(
            name === ''
              ? { ok: false, fieldErrors: { name: 'Enter a name.' }, summary: ['Try again.'] }
              : { ok: true, message: `Saved ${name}` },
          );
        }}
      >
        <Field name="name" label="Name">
          <Input />
        </Field>
      </ActionForm>
    </main>
  );
}

const root = document.getElementById('root');
if (root)
  createRoot(root).render(
    <ToastRegion durationMs={400}>
      <App />
    </ToastRegion>,
  );
