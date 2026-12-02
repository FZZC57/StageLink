export function FormFeedback({ message, error = false }: { message: string; error?: boolean }) {
  return message ? (
    <p className={error ? 'feedback error' : 'feedback'} role={error ? 'alert' : 'status'}>
      {message}
    </p>
  ) : null;
}
