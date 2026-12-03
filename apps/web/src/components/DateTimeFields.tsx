import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Calendar } from './Calendar';
import './date-time-fields.css';

export type DateTimeValue = { date: string; time: string };
type DateTimePart = keyof DateTimeValue;

const hours = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const minutes = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

function DateTimePicker({
  field,
  value,
  disabled,
  suggestedTime,
  onPick,
  onClose,
}: {
  field: DateTimePart;
  value: string;
  disabled: boolean;
  suggestedTime?: string;
  onPick: (value: string) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const [draft, setDraft] = useState(() => {
    const initial = field === 'time' ? value || suggestedTime : undefined;
    if (initial) return initial.split(':');
    const now = new Date();
    return [hours[now.getHours()], minutes[now.getMinutes()]];
  });
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    element.querySelector<HTMLButtonElement>('.calendar-day[tabindex="0"]')?.focus();
  }, []);
  useEffect(() => {
    if (disabled) dialog.current?.close();
  }, [disabled]);

  function pick(next: string) {
    onPick(next);
    dialog.current?.close();
  }

  return createPortal(
    <dialog ref={dialog} className="schedule-dialog" aria-labelledby={headingId} onClose={onClose}>
      <div className="schedule-sheet">
        <header>
          <h2 id={headingId}>{field === 'date' ? '选择日期' : '选择时间'}</h2>
        </header>
        {field === 'date' ? (
          <Calendar value={value} onSelect={pick} />
        ) : (
          <div className="schedule-time">
            <label>
              小时
              <select value={draft[0]} onChange={(event) => setDraft([event.target.value, draft[1]])}>
                {hours.map((hour) => (
                  <option key={hour}>{hour}</option>
                ))}
              </select>
            </label>
            <label>
              分钟
              <select value={draft[1]} onChange={(event) => setDraft([draft[0], event.target.value])}>
                {minutes.map((minute) => (
                  <option key={minute}>{minute}</option>
                ))}
              </select>
            </label>
          </div>
        )}
        <footer className="schedule-actions">
          {value && (
            <button type="button" className="text-button" onClick={() => pick('')}>
              清除
            </button>
          )}
          <button type="button" className="secondary" onClick={() => dialog.current?.close()}>
            取消
          </button>
          {field === 'time' && (
            <button type="button" className="primary" onClick={() => pick(draft.join(':'))}>
              确定
            </button>
          )}
        </footer>
      </div>
    </dialog>,
    document.body,
  );
}

export function DateTimeFields({
  value,
  onChange,
  fieldPrefix,
  labelPrefix,
  legend,
  disabled = false,
  suggestedTime,
}: {
  value: DateTimeValue;
  onChange: (next: DateTimeValue) => void;
  fieldPrefix: string;
  labelPrefix: string;
  legend: string;
  disabled?: boolean;
  suggestedTime?: string;
}) {
  const [field, setField] = useState<DateTimePart | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const [year, month, day] = value.date.split('-');
  const dateLabel = value.date ? `${year}年${Number(month)}月${Number(day)}日` : '选择日期';
  const timeLabel = value.time || '选择时间';
  return (
    <fieldset className="date-time-fields" disabled={disabled}>
      <legend>
        {legend} <small>可选</small>
      </legend>
      <div className="date-time-inputs">
        {(['date', 'time'] as const).map((part) => {
          const isDate = part === 'date';
          const label = isDate ? dateLabel : timeLabel;
          return (
            <button
              key={part}
              type="button"
              name={fieldPrefix + (isDate ? 'Date' : 'Time')}
              className={'schedule-trigger' + (value[part] ? '' : ' is-empty')}
              aria-label={labelPrefix + (isDate ? '日期，' : '时刻，') + label}
              aria-haspopup="dialog"
              onClick={(event) => {
                opener.current = event.currentTarget;
                setField(part);
              }}
            >
              {label}
              <span
                className={'schedule-icon ' + (isDate ? 'calendar-mark' : 'time')}
                aria-hidden="true"
              />
            </button>
          );
        })}
      </div>
      {field && (
        <DateTimePicker
          field={field}
          value={value[field]}
          disabled={disabled}
          suggestedTime={suggestedTime}
          onPick={(next) => onChange({ ...value, [field]: next })}
          onClose={() => {
            setField(null);
            opener.current?.focus();
          }}
        />
      )}
    </fieldset>
  );
}
