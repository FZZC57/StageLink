import { useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';

const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
const months = Array.from({ length: 12 }, (_, index) => index + 1);

function calendarDate(year: number, monthIndex: number, day: number) {
  const date = new Date(0);
  date.setUTCFullYear(year, monthIndex, day);
  return date;
}

function dayInMonth(year: number, monthIndex: number, day: number) {
  const last = calendarDate(year, monthIndex + 1, 0).getUTCDate();
  return calendarDate(year, monthIndex, Math.min(day, last));
}

export function Calendar({ value, onSelect }: { value: string; onSelect: (isoDay: string) => void }) {
  const now = new Date();
  const today = calendarDate(now.getFullYear(), now.getMonth(), now.getDate());
  const [cursor, setCursor] = useState(() => (value ? new Date(value + 'T00:00:00Z') : today));
  const monthIndex = cursor.getUTCMonth();
  const [draftYear, setDraftYear] = useState(String(cursor.getUTCFullYear()));
  const [yearError, setYearError] = useState(false);
  const parsedYear = Number(draftYear);
  const validYear = /^\d{1,4}$/.test(draftYear) && parsedYear >= 1;
  const year = validYear ? parsedYear : cursor.getUTCFullYear();
  const activeButton = useRef<HTMLButtonElement>(null);
  const focusDay = useRef(false);
  const offset = (calendarDate(year, monthIndex, 1).getUTCDay() + 6) % 7;
  const dayCount = calendarDate(year, monthIndex + 1, 0).getUTCDate();
  const day = Math.min(cursor.getUTCDate(), dayCount);

  useLayoutEffect(() => {
    if (focusDay.current) {
      focusDay.current = false;
      activeButton.current?.focus();
    }
  }, [cursor]);

  function move(next: Date) {
    setCursor(next);
    setDraftYear(String(next.getUTCFullYear()));
    setYearError(false);
  }
  function finishYear(enter = false) {
    if (!validYear) {
      setYearError(true);
      return;
    }
    if (enter || year !== cursor.getUTCFullYear()) {
      focusDay.current = enter;
      move(dayInMonth(parsedYear, monthIndex, day));
    }
  }
  function navigateDay(event: KeyboardEvent<HTMLButtonElement>) {
    const weekday = (calendarDate(year, monthIndex, day).getUTCDay() + 6) % 7;
    const offsets: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
      Home: -weekday,
      End: 6 - weekday,
    };
    let next: Date;
    if (event.key in offsets) {
      next = calendarDate(year, monthIndex, day + offsets[event.key]);
    } else if (event.key === 'PageUp' || event.key === 'PageDown') {
      next = dayInMonth(year, monthIndex + (event.key === 'PageUp' ? -1 : 1), day);
    } else return;
    event.preventDefault();
    if (next.getUTCFullYear() < 1 || next.getUTCFullYear() > 9999) return;
    focusDay.current = true;
    move(next);
  }
  return (
    <div className="calendar">
      <div className="calendar-toolbar">
        <button
          type="button"
          className="calendar-prev"
          aria-label="上个月"
          disabled={year === 1 && monthIndex === 0}
          onClick={() => move(dayInMonth(year, monthIndex - 1, day))}
        >
          ‹
        </button>
        <div className="calendar-month-fields">
          <label className="calendar-year">
            <input
              type="text"
              inputMode="numeric"
              aria-label="年份"
              maxLength={4}
              value={draftYear}
              aria-invalid={yearError || undefined}
              onChange={(event) => {
                setDraftYear(event.currentTarget.value);
                setYearError(false);
              }}
              onBlur={() => finishYear()}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  finishYear(true);
                }
              }}
            />
            <span aria-hidden="true">年</span>
          </label>
          <select
            aria-label="月份"
            value={monthIndex + 1}
            onChange={(event) => move(dayInMonth(year, Number(event.target.value) - 1, day))}
          >
            {months.map((month) => (
              <option key={month} value={month}>
                {month}月
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          className="calendar-next"
          aria-label="下个月"
          disabled={year === 9999 && monthIndex === 11}
          onClick={() => move(dayInMonth(year, monthIndex + 1, day))}
        >
          ›
        </button>
      </div>
      {yearError && (
        <p className="calendar-year-error" role="alert">
          请输入 1 至 9999 之间的年份。
        </p>
      )}
      <div className="calendar-weekdays" aria-hidden="true">
        {weekdays.map((label) => (
          <span key={label}>{label}</span>
        ))}
      </div>
      <div className="calendar-days" role="group" aria-label={year + '年' + (monthIndex + 1) + '月'}>
        {Array.from({ length: offset }, (_, i) => (
          <span key={'blank-' + i} aria-hidden="true" />
        ))}
        {Array.from({ length: dayCount }, (_, i) => {
          const n = i + 1;
          const date = calendarDate(year, monthIndex, n);
          const iso = date.toISOString().slice(0, 10);
          return (
            <button
              key={n}
              type="button"
              className="calendar-day"
              disabled={!validYear}
              ref={n === day ? activeButton : undefined}
              tabIndex={n === day ? 0 : -1}
              aria-label={year + '年' + (monthIndex + 1) + '月' + n + '日'}
              aria-pressed={value === iso}
              aria-current={date.valueOf() === today.valueOf() ? 'date' : undefined}
              onKeyDown={navigateDay}
              onClick={() => onSelect(iso)}
            >
              {n}
            </button>
          );
        })}
      </div>
    </div>
  );
}
